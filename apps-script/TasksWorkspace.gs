/**
 * Private Drive workspace for Tasks. Install beside Code.gs.
 * Code.gs calls this dispatcher AFTER checking the shared secret.
 * IDs and credentials live in Script Properties; never in this source file.
 */
const TASKS_WORKSPACE_VERSION = 1;
const TASKS_FILE_LIMIT = 20 * 1024 * 1024;

// Run once in the Apps Script editor if Google asks for the new Drive permission.
// This does not create files, change credentials, or print account information.
function authorizeWorkspace() { DriveApp.getRootFolder().getId(); Logger.log('Drive access is ready for the Tasks workspace.'); }

function tasksWorkspaceAction_(action, req, authenticated) {
  const known = ['workspaceStatus', 'workspaceSetup', 'workspaceRoster', 'noteSync', 'noteAttach', 'noteReadAttachment', 'workspaceBackupManifest', 'workspaceBackupFile', 'workspaceBackupComplete', 'workspaceBackupStatus'];
  if (known.indexOf(action) < 0) return null;
  if (authenticated !== true) throw new Error('Authentication required.');
  if (action === 'workspaceStatus') return tasksWorkspaceStatus_();
  if (action === 'workspaceRoster') return tasksWorkspaceRoster_();
  if (action === 'noteReadAttachment') return tasksWorkspaceFile_(req.fileId, true);
  if (action === 'workspaceBackupManifest') return tasksWorkspaceManifest_();
  if (action === 'workspaceBackupFile') return tasksWorkspaceFile_(req.fileId, false);
  if (action === 'workspaceBackupStatus') return { ok: true, lastBackup: tasksLastBackup_() };
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    if (action === 'workspaceSetup') return tasksWorkspaceSetup_(req);
    if (action === 'noteSync') return tasksNotesSync_(req);
    if (action === 'noteAttach') return tasksNoteAttach_(req);
    if (action === 'workspaceBackupComplete') return tasksBackupComplete_(req);
  } finally { lock.releaseLock(); }
}

function tasksWorkspaceStatus_() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('TASKS_WORKSPACE_ROOT');
  if (!id) return { ok: true, version: TASKS_WORKSPACE_VERSION, configured: false, driveNotes: true, backups: true };
  const folder = DriveApp.getFolderById(id);
  if (folder.isTrashed()) throw new Error('The Tasks App folder is in Drive Trash. Restore it before syncing notes.');
  return { ok: true, version: TASKS_WORKSPACE_VERSION, configured: true, driveNotes: true, backups: true, rootFolderId: id, rootFolderUrl: folder.getUrl(), rosterAvailable: !!p.getProperty('TASKS_ROSTER_FILE_ID'), lastBackup: tasksLastBackup_() };
}

function tasksLastBackup_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('TASKS_LAST_MAC_BACKUP') || 'null'); } catch (e) { return null; } }
function tasksBackupComplete_(req) {
  const at = new Date(req.completedAt), count = Number(req.fileCount), taskCount = Number(req.taskCount);
  if (!isFinite(at.getTime()) || at.getTime() > Date.now() + 300000 || !Number.isInteger(count) || count < 0 || !Number.isInteger(taskCount) || taskCount < 0 || !/^[A-Za-z0-9_.:-]{1,100}$/.test(String(req.snapshotId || ''))) throw new Error('Invalid backup completion metadata.');
  const value = { completedAt: at.toISOString(), fileCount: count, taskCount: taskCount, snapshotId: String(req.snapshotId), device: 'Mac backup' };
  const previous = tasksLastBackup_();
  if (!previous || previous.completedAt < value.completedAt) PropertiesService.getScriptProperties().setProperty('TASKS_LAST_MAC_BACKUP', JSON.stringify(value));
  return { ok: true, lastBackup: tasksLastBackup_() };
}

function tasksChildFolder_(parent, name, property) {
  const p = PropertiesService.getScriptProperties(); let folder = null;
  const existing = p.getProperty(property);
  if (existing) {
    try { folder = DriveApp.getFolderById(existing); } catch (e) { throw new Error(name + ' folder is missing. Restore it from Drive Trash or the Mac backup before continuing.'); }
    if (folder.isTrashed()) throw new Error(name + ' folder is in Drive Trash. Restore it before continuing.');
    if (!tasksInside_(folder, parent.getId())) throw new Error(name + ' folder is outside the Tasks workspace.');
  } else {
    const matches = parent.getFoldersByName(name);
    folder = matches.hasNext() ? matches.next() : parent.createFolder(name);
    p.setProperty(property, folder.getId());
  }
  return folder;
}

function tasksWorkspaceSetup_(req) {
  const p = PropertiesService.getScriptProperties();
  let id = String(req.rootFolderId || p.getProperty('TASKS_WORKSPACE_ROOT') || '');
  if (p.getProperty('TASKS_WORKSPACE_ROOT') && id !== p.getProperty('TASKS_WORKSPACE_ROOT')) throw new Error('A workspace is already connected. Move its existing folder instead of replacing its ID.');
  let root = id ? DriveApp.getFolderById(id) : DriveApp.createFolder('Tasks App');
  if (root.isTrashed()) throw new Error('Restore the Tasks App folder from Drive Trash first.');
  p.setProperty('TASKS_WORKSPACE_ROOT', root.getId());
  const notes = tasksChildFolder_(root, 'Notes', 'TASKS_WORKSPACE_NOTES');
  tasksChildFolder_(root, 'Attachments', 'TASKS_WORKSPACE_ATTACHMENTS');
  const backups = tasksChildFolder_(root, 'Backups', 'TASKS_WORKSPACE_BACKUPS');
  tasksChildFolder_(backups, 'Note history', 'TASKS_WORKSPACE_HISTORY');
  ['Tasks', 'Projects', 'Areas', 'Lists', 'Subtasks'].forEach(name => tasksChildFolder_(notes, name, 'TASKS_NOTES_' + name.toUpperCase()));
  if (req.rosterFileId) {
    const roster = DriveApp.getFileById(String(req.rosterFileId));
    if (!tasksInside_(roster, root.getId()) || roster.isTrashed()) throw new Error('The roster file must be inside the Tasks App folder.');
    if (roster.getSize() > 2 * 1024 * 1024) throw new Error('The roster snapshot is too large.');
    JSON.parse(roster.getBlob().getDataAsString('UTF-8'));
    p.setProperty('TASKS_ROSTER_FILE_ID', roster.getId());
  }
  return tasksWorkspaceStatus_();
}

function tasksRoot_() {
  const id = PropertiesService.getScriptProperties().getProperty('TASKS_WORKSPACE_ROOT');
  if (!id) throw new Error('Connect the Drive notes folder in Settings first.');
  const root = DriveApp.getFolderById(id);
  if (root.isTrashed()) throw new Error('The Tasks App folder is in Drive Trash. Restore it to continue.');
  return root;
}
function tasksFolder_(property) {
  const root = tasksRoot_(), id = PropertiesService.getScriptProperties().getProperty(property);
  if (!id) throw new Error('Finish connecting the Drive notes folder in Settings.');
  const folder = DriveApp.getFolderById(id);
  if (folder.isTrashed() || !tasksInside_(folder, root.getId())) throw new Error('A workspace folder is missing or moved. Restore it before continuing.');
  return folder;
}
function tasksInside_(item, rootId) {
  if (item.getId() === rootId) return true;
  let queue = [item], visited = {}, count = 0;
  while (queue.length && count++ < 100) {
    const parents = queue.shift().getParents();
    while (parents.hasNext()) { const parent = parents.next(), id = parent.getId(); if (id === rootId) return true; if (!visited[id]) { visited[id] = true; queue.push(parent); } }
  }
  return false;
}
function tasksDigest_(bytes) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join(''); }
function tasksTextHash_(text) { return tasksDigest_(Utilities.newBlob(String(text), 'text/plain').getBytes()); }
function tasksKey_(key) { key = String(key || ''); if (!/^[A-Za-z0-9:_-]{1,180}$/.test(key)) throw new Error('Invalid note identifier.'); return key; }
function tasksFileName_(name) { return String(name || 'Untitled').replace(/[\x00-\x1f\x7f/\\<>:"|?*]/g, '-').replace(/^\.+/, '').trim().slice(0, 120) || 'Untitled'; }
function tasksNoteMap_(key) { const p = PropertiesService.getScriptProperties(), property = 'TASKS_NOTE_' + tasksTextHash_(key).slice(0, 32); return { property: property, data: JSON.parse(p.getProperty(property) || 'null') }; }

function tasksNotesSync_(req) {
  const entries = req.entries;
  if (!Array.isArray(entries) || entries.length > 20) throw new Error('Send at most 20 notes per batch.');
  const p = PropertiesService.getScriptProperties(), root = tasksRoot_();
  const results = entries.map(entry => {
    try {
      const key = tasksKey_(entry.key), text = String(entry.markdown || '');
      if (text.length > 1000000) throw new Error('This note is larger than 1 MB. Split it into an attachment.');
      const map = tasksNoteMap_(key), data = map.data || {}, type = entry.kind === 'project' ? 'PROJECTS' : entry.kind === 'area' ? 'AREAS' : entry.kind === 'listnote' ? 'LISTS' : entry.kind === 'subtask' ? 'SUBTASKS' : 'TASKS';
      const folder = tasksFolder_('TASKS_NOTES_' + type);
      let file = null, recovered = false;
      if (data.id) { try { file = DriveApp.getFileById(data.id); } catch (e) {} }
      if (file && !tasksInside_(file, root.getId())) throw new Error('This note was moved outside the Tasks App folder. Move it back before syncing.');
      if (data.id && (!file || file.isTrashed()) && !entry.restore) return { key: key, missing: true, fileId: data.id, error: 'Drive note deleted. A copy remains on this device; choose Restore note.' };
      if (file && file.isTrashed() && entry.restore) { file.setTrashed(false); recovered = true; }
      const name = tasksFileName_(entry.title) + ' — ' + key.replace(/:/g, '-') + '.md';
      const hash = tasksTextHash_(text);
      if (!file) {
        file = folder.createFile(Utilities.newBlob(text, 'text/markdown', name));
        recovered = !!data.id;
      } else {
        const current = file.getBlob().getDataAsString('UTF-8'), currentHash = tasksTextHash_(current);
        if (hash !== currentHash && (!entry.baseHash || entry.baseHash !== currentHash)) return { key: key, conflict: true, fileId: file.getId(), url: file.getUrl(), remoteHash: currentHash, remoteMarkdown: current, modifiedTime: file.getLastUpdated().toISOString() };
        if (hash !== currentHash) {
          // Retain an independent checkpoint at least every ten minutes and
          // before replacing an external edit or a manually resolved conflict.
          if (entry.backupBeforeWrite || data.lastWrittenHash !== currentHash || Date.now() - (data.lastBackupAt || 0) > 600000) {
            const history = tasksFolder_('TASKS_WORKSPACE_HISTORY');
            file.makeCopy(new Date().toISOString().replace(/[:.]/g, '-') + ' — ' + file.getName(), history);
            data.lastBackupAt = Date.now();
          }
          file.setContent(text);
        }
        if (file.getName() !== name) file.setName(name);
      }
      data.id = file.getId(); data.lastWrittenHash = hash;
      p.setProperty(map.property, JSON.stringify(data));
      return { key: key, fileId: file.getId(), url: file.getUrl(), hash: hash, modifiedTime: file.getLastUpdated().toISOString(), recovered: recovered };
    } catch (error) { return { key: entry && entry.key, error: String(error.message || error) }; }
  });
  return { ok: true, results: results };
}

function tasksNoteAttach_(req) {
  const id = tasksKey_(req.id), recordId = tasksKey_(req.recordId), filename = tasksFileName_(req.name), type = String(req.mimeType || 'application/octet-stream');
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(type)) throw new Error('Invalid file type.');
  const base64 = String(req.dataBase64 || '');
  if (base64.length > Math.ceil(TASKS_FILE_LIMIT * 4 / 3) + 8) throw new Error('Attachments must be 20 MB or smaller.');
  const bytes = Utilities.base64Decode(base64), hash = tasksDigest_(bytes);
  if (bytes.length > TASKS_FILE_LIMIT || req.size !== bytes.length || req.sha256 !== hash) throw new Error('The uploaded file failed its size or checksum check.');
  const root = tasksFolder_('TASKS_WORKSPACE_ATTACHMENTS'), folders = root.getFoldersByName(recordId), folder = folders.hasNext() ? folders.next() : root.createFolder(recordId);
  const name = id + ' — ' + filename, matching = folder.getFilesByName(name);
  let file = matching.hasNext() ? matching.next() : null;
  if (file) { if (tasksDigest_(file.getBlob().getBytes()) !== hash) throw new Error('An attachment with this ID already has different content.'); }
  else file = folder.createFile(Utilities.newBlob(bytes, type, name));
  return { ok: true, id: id, fileId: file.getId(), url: file.getUrl(), sha256: hash, size: bytes.length, modifiedTime: file.getLastUpdated().toISOString() };
}

function tasksWorkspaceRoster_() {
  const id = PropertiesService.getScriptProperties().getProperty('TASKS_ROSTER_FILE_ID');
  if (!id) return { ok: true, configured: false, roster: null };
  const file = DriveApp.getFileById(id);
  if (file.isTrashed() || !tasksInside_(file, tasksRoot_().getId())) throw new Error('The roster snapshot was moved or deleted.');
  if (file.getSize() > 2 * 1024 * 1024) throw new Error('The roster snapshot is too large.');
  return { ok: true, configured: true, roster: JSON.parse(file.getBlob().getDataAsString('UTF-8')), modifiedTime: file.getLastUpdated().toISOString() };
}

// macOS decomposes many Unicode names. Budget the complete component in NFD
// UTF-8 bytes, keep the stable ID, and never split a Unicode code point.
// This changes backup paths only; actual Drive filenames remain untouched.
function tasksBackupLabel_(item, extension) {
  const prefix = item.getId() + ' — ', suffix = extension || '';
  let remaining = 230 - Utilities.newBlob((prefix + suffix).normalize('NFD')).getBytes().length;
  if (remaining < 1) throw new Error('This file ID is too long for a recoverable backup path.');
  const name = String(item.getName() || 'Untitled').replace(/[\x00-\x1f\x7f/\\<>:"|?*]/g, '-').replace(/^\.+/, '').trim() || 'Untitled';
  let label = '';
  for (const point of name) {
    const bytes = Utilities.newBlob(point.normalize('NFD')).getBytes().length;
    if (bytes > remaining) break;
    label += point; remaining -= bytes;
  }
  return prefix + label + suffix;
}
function tasksBackupPath_(file, prefix) {
  const mime = file.getMimeType();
  const extension = mime === 'application/vnd.google-apps.spreadsheet' ? '.spreadsheet.json' : mime.indexOf('application/vnd.google-apps.') === 0 ? '.pdf' : '';
  return prefix + tasksBackupLabel_(file, extension);
}
function tasksBackupPrefix_(item, rootId, depth) {
  if ((depth || 0) > 20) return null;
  const parents = item.getParents();
  while (parents.hasNext()) {
    const folder = parents.next();
    if (folder.getId() === rootId) return '';
    const prefix = tasksBackupPrefix_(folder, rootId, (depth || 0) + 1);
    if (prefix !== null) return prefix + tasksBackupLabel_(folder) + '/';
  }
  return null;
}
function tasksWorkspaceInventory_() {
  const root = tasksRoot_(), files = [], seen = {};
  const visit = (folder, prefix, depth) => {
    if (depth > 20) throw new Error('Workspace folders are nested too deeply for a complete backup.');
    if (seen[folder.getId()]) return; seen[folder.getId()] = true;
    const fs = folder.getFiles();
    while (fs.hasNext()) {
      const file = fs.next(); if (file.isTrashed()) continue;
      if (files.length >= 5000) throw new Error('Workspace contains more than 5000 files; backup was not completed.');
      files.push({ id: file.getId(), path: tasksBackupPath_(file, prefix), mimeType: file.getMimeType(), size: file.getSize(), modifiedTime: file.getLastUpdated().toISOString() });
    }
    const folders = folder.getFolders();
    while (folders.hasNext()) { const child = folders.next(); if (!child.isTrashed()) visit(child, prefix + tasksBackupLabel_(child) + '/', depth + 1); }
  };
  visit(root, '', 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { root: root, files: files };
}
function tasksWorkspaceManifest_() {
  const inventory = tasksWorkspaceInventory_();
  return { ok: true, format: 'tasks-workspace-backup-v1', createdAt: new Date().toISOString(), rootFolderId: inventory.root.getId(), complete: true, files: inventory.files };
}
function tasksWorkspaceFile_(fileId, attachmentOnly) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(String(fileId || ''))) throw new Error('Invalid file ID.');
  const file = DriveApp.getFileById(String(fileId)), root = attachmentOnly ? tasksFolder_('TASKS_WORKSPACE_ATTACHMENTS') : tasksRoot_();
  if (file.isTrashed() || !tasksInside_(file, root.getId())) throw new Error('That file is missing or outside this workspace.');
  if (file.getSize() > TASKS_FILE_LIMIT) throw new Error('File exceeds the 20 MB download limit: ' + tasksFileName_(file.getName()));
  const modifiedTime = file.getLastUpdated().toISOString(), mime = file.getMimeType();
  let blob;
  if (mime === 'application/vnd.google-apps.spreadsheet') {
    const ss = SpreadsheetApp.openById(file.getId());
    const data = { format: 'google-sheet-data-v1', id: file.getId(), name: file.getName(), spreadsheetTimeZone: ss.getSpreadsheetTimeZone(), sheets: ss.getSheets().map(sh => ({ name: sh.getName(), values: sh.getDataRange().getValues(), formulas: sh.getDataRange().getFormulas() })) };
    blob = Utilities.newBlob(JSON.stringify(data), 'application/json');
  } else if (mime.indexOf('application/vnd.google-apps.') === 0) {
    if (mime === 'application/vnd.google-apps.shortcut' || mime === 'application/vnd.google-apps.script') throw new Error('This Google file type needs a separate source export: ' + tasksFileName_(file.getName()));
    blob = file.getAs('application/pdf');
  } else blob = file.getBlob();
  const bytes = blob.getBytes();
  if (bytes.length > TASKS_FILE_LIMIT) throw new Error('Export exceeds the 20 MB download limit: ' + tasksFileName_(file.getName()));
  if (file.getLastUpdated().toISOString() !== modifiedTime) throw new Error('The file changed during export. Retry the backup.');
  const prefix = tasksBackupPrefix_(file, root.getId(), 0);
  if (prefix === null) throw new Error('The file moved during export. Retry the backup.');
  return { ok: true, id: file.getId(), path: tasksBackupPath_(file, prefix), name: file.getName(), mimeType: blob.getContentType(), dataBase64: Utilities.base64Encode(bytes), sha256: tasksDigest_(bytes), size: bytes.length, modifiedTime: modifiedTime };
}
