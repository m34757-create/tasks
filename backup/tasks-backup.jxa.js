/* macOS-only runtime: /usr/bin/osascript -l JavaScript tasks-backup.jxa.js MODE CONFIG [args].
 * Uses built-in Foundation, curl, security and shasum. No Homebrew, Python or Node needed.
 * Credentials stay in the login Keychain and process memory; they never enter argv or files.
 */
ObjC.import('Foundation');
var fm = $.NSFileManager.defaultManager;
var core;
var LABEL = 'com.tasksapp.backup';
var SERVICE = 'com.tasksapp.backup.sync';
var SNAPSHOT_NAME = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;

function readText(path) {
  var data = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  if (!data) throw new Error('Could not read ' + path);
  return ObjC.unwrap(data);
}
function exists(path) { return Boolean(fm.fileExistsAtPath(path)); }
function readJSON(path) { return JSON.parse(readText(path)); }
function writeText(path, text) {
  if (!$(String(text)).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null)) throw new Error('Could not write ' + path + '. Check available disk space.');
}
function writeJSON(path, value) { writeText(path, JSON.stringify(value, null, 2) + '\n'); }
function mkdir(path) {
  if (!fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(path, true, $({ NSFilePosixPermissions: 448 }), null)) throw new Error('Could not create ' + path);
}
function remove(path) { if (exists(path) && !fm.removeItemAtPathError(path, null)) throw new Error('Could not remove temporary file ' + path); }
function parentPath(path) { return String(path).replace(/\/[^/]+\/?$/, ''); }
function standardPath(path) { return ObjC.unwrap($(path).stringByStandardizingPath.stringByResolvingSymlinksInPath); }
function uuid() { return ObjC.unwrap($.NSUUID.UUID.UUIDString).replace(/-/g, '').toLowerCase(); }
function utf8(data) { return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || ''; }
function command(executable, args, input, allowFailure) {
  var proc = $.NSTask.alloc.init;
  proc.launchPath = executable;
  proc.arguments = $(args || []);
  var output = $.NSPipe.pipe, errors = $.NSPipe.pipe, incoming = $.NSPipe.pipe;
  proc.standardOutput = output; proc.standardError = errors; proc.standardInput = incoming;
  proc.launch;
  if (input !== undefined && input !== null) incoming.fileHandleForWriting.writeData($(String(input)).dataUsingEncoding($.NSUTF8StringEncoding));
  incoming.fileHandleForWriting.closeFile;
  var out = utf8(output.fileHandleForReading.readDataToEndOfFile);
  var err = utf8(errors.fileHandleForReading.readDataToEndOfFile);
  proc.waitUntilExit;
  var code = Number(proc.terminationStatus);
  if (code && !allowFailure) throw new Error(executable.split('/').pop() + ' failed (' + code + '). ' + err.slice(0, 180));
  return { code: code, out: out, err: err };
}
function checksum(path) {
  var result = command('/usr/bin/shasum', ['-a', '256', path]);
  var hash = result.out.slice(0, 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Could not verify a backup checksum.');
  return hash;
}
function byteSize(path) {
  var attrs = fm.attributesOfItemAtPathError(path, null);
  if (!attrs) throw new Error('Could not inspect a backup file.');
  return Number(ObjC.unwrap(attrs.objectForKey($.NSFileSize)));
}
function safeConfig(configFile) {
  var config = readJSON(configFile);
  core.endpoint(config.endpoint);
  if (config.format !== 'tasks-mac-backup-config-v1' || typeof config.destination !== 'string' || config.destination[0] !== '/') throw new Error('Run Install-Tasks-Backup.command to configure this Mac.');
  config.destination = standardPath(config.destination);
  if (/(?:\/Library\/CloudStorage\/|\/Library\/Mobile Documents\/|\/Google Drive\/|\/My Drive\/)/i.test(config.destination + '/')) throw new Error('Choose a local backup folder outside Google Drive and iCloud Drive.');
  if (typeof config.account !== 'string' || !config.account || /[\r\n\u0000]/.test(config.account)) throw new Error('Invalid Keychain account in backup configuration.');
  return config;
}
function secretFor(config) {
  var result = command('/usr/bin/security', ['find-generic-password', '-a', config.account, '-s', SERVICE, '-w'], null, true);
  if (result.code) throw new Error('Cannot read the Tasks sync secret. Unlock the login Keychain or run the installer again.');
  var secret = result.out.replace(/[\r\n]+$/, '');
  if (!secret) throw new Error('The saved Tasks sync secret is empty. Run the installer again.');
  return secret;
}
function request(config, secret, action, payload) {
  var body = Object.assign({}, payload || {}, { action: action, secret: secret });
  for (var attempt = 0; attempt < 3; attempt++) {
    var result = command('/usr/bin/curl', ['-q', '--silent', '--show-error', '--fail', '--location', '--max-redirs', '3', '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '20', '--max-time', '180', '--header', 'Content-Type: text/plain;charset=utf-8', '--data-binary', '@-', config.endpoint], JSON.stringify(body), true);
    if (result.code) {
      if (attempt < 2) { $.NSThread.sleepForTimeInterval(attempt + 1); continue; }
      throw new Error('Could not reach the Tasks server. Check the internet connection; previous backups remain available.');
    }
    var response;
    try { response = JSON.parse(result.out); } catch (_) { throw new Error('The Tasks server returned a webpage instead of backup data. Check its deployment and URL.'); }
    if (!response || response.ok !== true) {
      var message = String(response && response.error || 'Server rejected the request.').split(secret).join('[redacted]');
      throw new Error(message.slice(0, 240));
    }
    return response;
  }
}
function readStatus(destination) {
  try { return readJSON(destination + '/status.json'); } catch (_) { return {}; }
}
function acquireLock(destination) {
  var lock = destination + '/.backup-lock';
  if (exists(lock)) {
    var old = {}, age = 0;
    try { old = readJSON(lock + '/owner.json'); age = Date.now() - Date.parse(old.startedAt); } catch (_) {
      var attrs = fm.attributesOfItemAtPathError(lock, null);
      age = attrs ? Date.now() - Number(attrs.objectForKey($.NSFileModificationDate).timeIntervalSince1970) * 1000 : 0;
    }
    if (Number.isSafeInteger(old.pid) && old.pid > 1) {
      var process = command('/bin/ps', ['-p', String(old.pid), '-o', 'command='], null, true);
      if (process.code === 0 && process.out.indexOf('tasks-backup.jxa.js') >= 0) return null;
    } else if (age < 5 * 60000) return null;
    remove(lock);
  }
  if (!fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(lock, false, $({ NSFilePosixPermissions: 448 }), null)) return null;
  writeJSON(lock + '/owner.json', { pid: Number($.NSProcessInfo.processInfo.processIdentifier), startedAt: new Date().toISOString() });
  return lock;
}
function completedSnapshots(destination) {
  var dir = destination + '/snapshots';
  if (!exists(dir)) return [];
  return ObjC.deepUnwrap(fm.contentsOfDirectoryAtPathError(dir, null)).filter(function (name) {
    return SNAPSHOT_NAME.test(name) && exists(dir + '/' + name + '/snapshot.json');
  }).sort().reverse();
}
function priorSnapshot(destination, names) {
  if (!names.length) return null;
  try { return core.snapshot(readJSON(destination + '/snapshots/' + names[0] + '/snapshot.json')); } catch (_) { return null; }
}
function backup(configFile) {
  var config = safeConfig(configFile), destination = config.destination;
  mkdir(destination); mkdir(destination + '/objects'); mkdir(destination + '/snapshots');
  var lock = acquireLock(destination);
  if (!lock) throw new Error('Another Tasks backup is already running. Wait for it to finish, then run this command again.');
  var priorStatus = readStatus(destination);
  var state = { state: 'running', lastAttempt: new Date().toISOString(), lastSuccess: priorStatus.lastSuccess || null, lastSnapshot: priorStatus.lastSnapshot || null };
  var partial = null;
  try {
    writeJSON(destination + '/status.json', state);
    var secret = secretFor(config);
    var first = core.manifest(request(config, secret, 'workspaceBackupManifest'));
    var tasks = core.taskExport(request(config, secret, 'sync', { since: 0, changes: [] }));
    var older = priorSnapshot(destination, completedSnapshots(destination));
    var oldById = Object.create(null);
    if (older && older.rootFolderId === first.rootFolderId) older.files.forEach(function (file) { oldById[file.id] = file; });
    var started = new Date();
    var name = started.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z') + '-' + uuid().slice(0, 8);
    partial = destination + '/snapshots/.partial-' + name;
    mkdir(partial);
    writeJSON(partial + '/tasks.json', tasks);
    var receipts = [];
    first.files.forEach(function (entry, index) {
      var old = oldById[entry.id];
      var receipt = null;
      if (old && old.modifiedTime === entry.modifiedTime && old.path === entry.path && old.mimeType === entry.mimeType) {
        var oldObject = destination + '/objects/' + old.sha256;
        if (exists(oldObject) && byteSize(oldObject) === old.size && checksum(oldObject) === old.sha256) receipt = Object.assign({}, old);
      }
      if (!receipt) {
        var result = core.fileResponse(entry, request(config, secret, 'workspaceBackupFile', { fileId: entry.id }));
        var hash = result.sha256.toLowerCase(), objectPath = destination + '/objects/' + hash;
        if (!exists(objectPath) || byteSize(objectPath) !== result.size || checksum(objectPath) !== hash) {
          var bytes = $.NSData.alloc.initWithBase64EncodedStringOptions(result.dataBase64, 0);
          if (!bytes || Number(bytes.length) !== result.size) throw new Error('Could not decode one of the Drive files.');
          if (!bytes.writeToFileAtomically(objectPath, true)) throw new Error('Could not save a Drive file. Check free disk space.');
          if (checksum(objectPath) !== hash) { remove(objectPath); throw new Error('A downloaded file failed checksum verification.'); }
          command('/bin/chmod', ['400', objectPath]);
        }
        receipt = { id: entry.id, path: entry.path, mimeType: entry.mimeType, exportedMimeType: result.mimeType, modifiedTime: entry.modifiedTime, size: result.size, sha256: hash };
      }
      receipts.push(receipt);
      state.completedFiles = index + 1; state.totalFiles = first.files.length;
      writeJSON(destination + '/status.json', state);
    });
    var last = core.manifest(request(config, secret, 'workspaceBackupManifest'));
    core.unchanged(first, last);
    var finalTasks = core.taskExport(request(config, secret, 'sync', { since: 0, changes: [] }));
    if (tasks.serverRevision !== finalTasks.serverRevision) throw new Error('Tasks changed during backup. Previous snapshots remain safe; a new attempt will run next hour.');
    var snapshot = {
      format: core.FORMAT, complete: true, createdAt: started.toISOString(), completedAt: new Date().toISOString(), rootFolderId: first.rootFolderId,
      files: receipts, taskCount: tasks.records.length, serverRevision: tasks.serverRevision, tasksSha256: checksum(partial + '/tasks.json')
    };
    writeJSON(partial + '/snapshot.json', snapshot);
    writeText(partial + '/README.txt', 'Completed Tasks backup. File contents are stored by SHA-256 in ../../objects. Keep the whole Tasks Backups folder together. Run Restore-Tasks-Backup.command to make a self-contained readable recovery copy.\n');
    var finalPath = destination + '/snapshots/' + name;
    if (!fm.moveItemAtPathToPathError(partial, finalPath, null)) throw new Error('Could not finalize this snapshot.');
    partial = null;
    state = { state: 'ok', lastAttempt: state.lastAttempt, lastSuccess: snapshot.completedAt, lastSnapshot: name, fileCount: receipts.length, taskCount: tasks.records.length };
    try {
      request(config, secret, 'workspaceBackupComplete', { completedAt: snapshot.completedAt, fileCount: receipts.length, taskCount: tasks.records.length, snapshotId: name, device: 'Mac backup' });
    } catch (_) {
      state.notice = 'Snapshot completed locally; the app could not be notified. Check this Mac for the current backup status.';
    }
    writeJSON(destination + '/status.json', state);
    secret = null;
    return 'Backup verified: ' + receipts.length + ' Drive files and ' + tasks.records.length + ' task records.\nSaved in ' + finalPath + (state.notice ? '\n' + state.notice : '');
  } catch (error) {
    state.state = 'error'; state.error = String(error.message || error).slice(0, 300); state.failedAt = new Date().toISOString();
    try { writeJSON(destination + '/status.json', state); } catch (_) {}
    throw new Error(state.error);
  } finally {
    if (partial) { try { remove(partial); } catch (_) {} }
    try { remove(lock); } catch (_) {}
  }
}
function restore(configFile, snapshotName, outputParent) {
  var config = safeConfig(configFile), destination = config.destination;
  if (!SNAPSHOT_NAME.test(snapshotName)) throw new Error('Invalid snapshot name.');
  var source = destination + '/snapshots/' + snapshotName;
  var snap = core.snapshot(readJSON(source + '/snapshot.json'));
  if (checksum(source + '/tasks.json') !== snap.tasksSha256) throw new Error('The task database in this snapshot failed verification. Choose another snapshot.');
  outputParent = standardPath(outputParent);
  if (!exists(outputParent) || outputParent[0] !== '/') throw new Error('Choose an existing recovery destination folder.');
  var output = outputParent + '/Tasks-Recovered-' + snapshotName;
  if (core.utf8Length(output.normalize('NFD')) > 700) throw new Error('Choose a recovery destination nearer the top of your home folder so file paths fit macOS limits.');
  if (exists(output)) throw new Error('That recovery folder already exists. Choose another destination; existing files were not changed.');
  mkdir(output);
  try {
    var recoveryMap = [];
    snap.files.forEach(function (file, index) {
      var objectPath = destination + '/objects/' + file.sha256;
      if (!exists(objectPath) || byteSize(objectPath) !== file.size || checksum(objectPath) !== file.sha256) throw new Error('A saved file failed verification. Choose another snapshot or a second copy of the backup.');
      var relative = 'Drive files/' + core.relativePath(file.path);
      if (core.utf8Length((output + '/' + relative).normalize('NFD')) > 1000) {
        relative = 'Long paths/' + String(index + 1).padStart(6, '0') + '-' + core.clipUtf8(file.path.split('/').pop(), 210);
      }
      var target = output + '/' + relative;
      mkdir(parentPath(target));
      if (!fm.copyItemAtPathToPathError(objectPath, target, null)) throw new Error('Could not recover ' + file.path);
      command('/bin/chmod', ['600', target]);
      recoveryMap.push({ id: file.id, originalPath: file.path, recoveredPath: relative, sha256: file.sha256 });
    });
    if (!fm.copyItemAtPathToPathError(source + '/tasks.json', output + '/tasks.json', null)) throw new Error('Could not recover the task database.');
    writeJSON(output + '/snapshot.json', snap);
    writeJSON(output + '/recovery-map.json', recoveryMap);
    writeText(output + '/RECOVERY.txt', 'All files in this folder passed SHA-256 verification.\n\nNothing was changed in Google Drive or the live Tasks app.\n\n1. Open Drive files for Markdown notes, attachments and spreadsheet exports.\n2. Prefer Restore in Google Drive Trash when possible: that keeps original file IDs and links.\n3. For permanently deleted files, upload the recovered copy to Tasks App in Drive, then reconnect it in Tasks. New uploads get new Drive IDs.\n4. tasks.json can be imported from Tasks Settings. Import merges by task ID and can replace current versions, so first export the current app and review which snapshot you want.\n5. Native Sheets are backed up as .spreadsheet.json with tab values and formulas. The complete raw task records are also in tasks.json. Native Docs/Slides may be PDF exports, not editable originals.\n\nThe original versioned backup remains intact.\n');
    return output;
  } catch (error) {
    writeText(output + '/INCOMPLETE-RECOVERY.txt', 'Recovery did not finish. Do not use this as a complete backup.\n' + String(error.message || error) + '\n');
    throw error;
  }
}
function restoreDialog(configFile) {
  var config = safeConfig(configFile), names = completedSnapshots(config.destination);
  if (!names.length) throw new Error('No completed backup snapshots are available yet.');
  var app = Application.currentApplication(); app.includeStandardAdditions = true;
  var chosen = app.chooseFromList(names, { withPrompt: 'Choose the snapshot to recover (newest first; timestamps are UTC).', defaultItems: [names[0]], okButtonName: 'Recover copy' });
  if (!chosen) return 'Recovery cancelled. No files changed.';
  var target = app.chooseFolder({ withPrompt: 'Choose where to put a new recovered copy. Your live Drive files will not be changed.' });
  var output = restore(configFile, String(chosen[0]), String(target));
  command('/usr/bin/open', [output]);
  return 'Verified recovery copy: ' + output;
}
function configure(configFile, endpoint, destination, account) {
  core.endpoint(endpoint); destination = standardPath(destination);
  var config = { format: 'tasks-mac-backup-config-v1', endpoint: endpoint, destination: destination, account: account, hourly: true };
  writeJSON(configFile, config); safeConfig(configFile); mkdir(destination);
  return 'Configuration saved. The sync secret is stored separately in Keychain.';
}
function launchAgent(configFile, plistPath) {
  var installDir = parentPath(configFile), config = safeConfig(configFile);
  mkdir(installDir + '/logs');
  var x = core.xml;
  var args = ['/usr/bin/osascript', '-l', 'JavaScript', installDir + '/tasks-backup.jxa.js', 'run', configFile];
  var plist = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n' +
    '<key>Label</key><string>' + LABEL + '</string>\n<key>ProgramArguments</key><array>' + args.map(function (arg) { return '<string>' + x(arg) + '</string>'; }).join('') + '</array>\n' +
    '<key>StartInterval</key><integer>3600</integer>\n<key>RunAtLoad</key><true/>\n<key>ProcessType</key><string>Background</string>\n<key>LowPriorityIO</key><true/>\n<key>Umask</key><integer>63</integer>\n' +
    '<key>StandardOutPath</key><string>' + x(installDir + '/logs/backup.log') + '</string>\n<key>StandardErrorPath</key><string>' + x(installDir + '/logs/errors.log') + '</string>\n</dict></plist>\n';
  writeText(plistPath, plist);
  return 'Hourly backup job prepared for ' + config.destination;
}
function status(configFile) {
  var config = safeConfig(configFile), value = readStatus(config.destination);
  var names = completedSnapshots(config.destination);
  return JSON.stringify({ state: value.state || 'not-run', lastSuccess: value.lastSuccess || null, error: value.error || null, notice: value.notice || null, completedSnapshots: names.length, destination: config.destination }, null, 2);
}
function run(argv) {
  if (argv.length < 2) throw new Error('Missing mode/configuration path. Use the supplied .command launcher.');
  var configFile = String(argv[1]);
  eval(readText(parentPath(configFile) + '/backup-core.js'));
  core = TasksBackupCore;
  switch (argv[0]) {
    case 'configure': return configure(configFile, argv[2], argv[3], argv[4]);
    case 'keychain-account': return safeConfig(configFile).account;
    case 'run': return backup(configFile);
    case 'status': return status(configFile);
    case 'launch-agent': return launchAgent(configFile, argv[2]);
    case 'restore-dialog': return restoreDialog(configFile);
    case 'restore': return restore(configFile, argv[2], argv[3]);
    default: throw new Error('Unknown backup command.');
  }
}
