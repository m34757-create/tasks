// One self-contained, verified download. This does not install a Mac job or
// report a disk save that a browser cannot observe.
import { store, strip, flush } from './store.js';
import { cfg, callScript, sync, syncState } from './sync.js';
import { noteState, noteSummary, syncDriveNotes, workspaceConfig } from './drive-notes.js';
import { createZip, inspectStoredZip, zipPath } from './zip.js';

const encoder = new TextEncoder(), MAX_BYTES = 128 * 1024 * 1024, MAX_FILE = 20 * 1024 * 1024, MAX_SOURCE = MAX_FILE;
const SOURCE_FILENAME = 'Tasks-app-source.zip';
const EXCLUDED_FOLDERS = ['Backups', 'Source', 'Source code', 'Source code archives', 'Tools'];
const LAST_KEY = 'tasksManualBackupLastDownload';
const listeners = new Set(); let controller = null;
export const manualBackupState = { running: false, phase: 'idle', message: '', completed: 0, total: 0, bytes: 0, error: null, lastPrepared: null };
export const onManualBackup = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export function getLastSnapshot() { try { return JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch { return null; } }
function report(value, callback) { Object.assign(manualBackupState, value); listeners.forEach(fn => fn(manualBackupState)); callback?.(manualBackupState); }
const json = value => JSON.stringify(value, null, 2) + '\n';
const stable = value => JSON.stringify(canonical(value));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const dataRecords = records => records.map(record => structuredClone(strip(record))).sort((a, b) => a.id.localeCompare(b.id));
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,250}$/.test(value);
function abort(signal) { if (signal?.aborted) throw new Error('Snapshot cancelled. No ZIP was downloaded.'); }
async function sha256(bytes) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join(''); }

function pendingNotes() {
  const pending = [], problems = [];
  for (const record of store.recs.values()) {
    if (record.deleted) continue;
    for (const cid of [null, ...(record.checklist || []).filter(c => !c.promotedTo).map(c => c.id)]) {
      const value = noteSummary(record.id, cid);
      if (value.enabled && value.status !== 'synced') pending.push(record.id);
      if (value.enabled && ['conflict', 'missing', 'error'].includes(value.status)) problems.push(record.id);
    }
  }
  return { pending: pending.length, problems: problems.length };
}
function localSnapshot() {
  const notes = pendingNotes();
  return { records: dataRecords([...store.recs.values()]), pendingRecords: [...store.recs.values()].filter(r => r._dirty).length, pendingNotes: notes.pending, problems: notes.problems };
}
export function backupEligibility() {
  const current = localSnapshot(); let reason = '';
  if (manualBackupState.running) reason = 'A snapshot is already being prepared.';
  else if (globalThis.navigator?.onLine === false) reason = 'Connect to the internet for a full ZIP snapshot. Export JSON remains available offline.';
  else if (!cfg().url || !cfg().secret) reason = 'Connect task sync in Settings first.';
  else if (!workspaceConfig().rootFolderId) reason = 'Connect the Drive notes folder in Settings first.';
  else if (current.problems) reason = 'Resolve the note conflict or restore the missing Drive file before making a full snapshot.';
  return { allowed: !reason, reason, pendingRecords: current.pendingRecords, pendingNotes: current.pendingNotes };
}

async function waitForSync(signal) {
  const limit = Date.now() + 10 * 60 * 1000;
  while (syncState.running || noteState.running) {
    abort(signal);
    if (Date.now() > limit) throw new Error('Sync is still busy. Wait for it to finish, then download the snapshot again.');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
async function prepareData({ signal, progress }) {
  await flush(); progress({ phase: 'syncing', message: 'Saving pending changes to Drive before capture…', completed: 0, total: 0 });
  for (let attempt = 0; attempt < 3; attempt++) {
    abort(signal); await waitForSync(signal); await sync({ reason: 'manual-backup' }); await waitForSync(signal);
    if (syncState.status === 'error' || syncState.status === 'offline') throw new Error(syncState.error || 'Task sync did not finish. Your local changes have been kept.');
    if (pendingNotes().pending) { await syncDriveNotes(); await waitForSync(signal); }
    await flush();
    const state = localSnapshot();
    if (state.problems || ['setup', 'error', 'attention'].includes(noteState.status)) throw new Error(noteState.error || 'Resolve the note sync problem before creating a full snapshot.');
    if (!state.pendingRecords && !state.pendingNotes) return;
  }
  throw new Error('Some local changes or attachments have not synced yet. No partial snapshot was downloaded; finish sync and try again.');
}

function validateManifest(value) {
  if (value?.ok !== true || value.format !== 'tasks-workspace-backup-v1' || value.complete !== true || !Array.isArray(value.files) || value.files.length > 5000 || !validId(value.rootFolderId) || !Number.isFinite(Date.parse(value.createdAt))) throw new Error('Drive did not return a complete supported file inventory.');
  const ids = new Set(), paths = new Set();
  for (const file of value.files) {
    if (!file || !validId(file.id) || typeof file.path !== 'string' || typeof file.mimeType !== 'string' || !file.mimeType || !Number.isFinite(Date.parse(file.modifiedTime))) throw new Error('Drive returned an invalid file inventory.');
    zipPath(file.path); const path = file.path.normalize('NFC').toLowerCase();
    if (ids.has(file.id) || paths.has(path)) throw new Error('Drive inventory contains duplicate file identities or paths.');
    ids.add(file.id); paths.add(path);
  }
  return value;
}
function inScope(file) {
  const parts = file.path.split('/'); if (parts.length < 2) return true;
  const folderName = parts[0].replace(/^[A-Za-z0-9_-]+ — /, '').trim().toLowerCase();
  return !EXCLUDED_FOLDERS.some(name => name.toLowerCase() === folderName);
}
function inventoryKey(manifest) {
  return stable([manifest.rootFolderId, manifest.files.filter(inScope).map(file => [file.id, file.path, file.mimeType, file.modifiedTime, String(file.size ?? '')]).sort((a, b) => a[0].localeCompare(b[0]))]);
}
function privateSourceFile(manifest) {
  const matches = manifest.files.filter(file => {
    const parts = file.path.split('/').map(part => part.replace(/^[A-Za-z0-9_-]+ — /, ''));
    return parts.length === 2 && parts[0] === 'Source' && parts[1] === SOURCE_FILENAME;
  });
  if (matches.length !== 1) throw new Error(`The private Source folder must contain exactly one current ${SOURCE_FILENAME}. No snapshot was created.`);
  const file = matches[0];
  if (!['application/zip', 'application/octet-stream', 'application/x-zip-compressed'].includes(file.mimeType)) throw new Error('The private app source package is not a stored ZIP file.');
  return file;
}
const sourceIdentity = file => ({ id: file.id, path: file.path, mimeType: file.mimeType, size: String(file.size ?? ''), modifiedTime: file.modifiedTime });
function taskExport(response) {
  if (response?.ok !== true || !Array.isArray(response.records) || !Number.isSafeInteger(response.rev) || response.rev < 0 || response.conflicts?.length || response.rejected?.length) throw new Error('The complete task database could not be exported.');
  const seen = new Set(), records = response.records.map(item => {
    if (!item?.data || typeof item.data !== 'object' || Array.isArray(item.data) || item.id !== item.data.id || typeof item.id !== 'string' || !item.id || seen.has(item.id) || typeof item.data.kind !== 'string' || !item.data.kind || item.data.kind.length > 100 || !Number.isSafeInteger(item.rev) || item.rev < 0 || item.rev > response.rev) throw new Error('The task export contains invalid or duplicate records.');
    seen.add(item.id); return strip(item.data);
  });
  return { revision: response.rev, records: dataRecords(records) };
}
function assertReady(local) {
  if (!local || !Array.isArray(local.records) || local.pendingRecords || local.pendingNotes || local.problems) throw new Error('Local changes are still pending. No partial snapshot was created.');
}
function assertLocalMatches(local, exported) {
  const server = new Map(exported.records.map(record => [record.id, record]));
  for (const record of local.records) {
    // Old demo tombstones can exist only on this device and never have had a
    // server identity. Every synced tombstone is retained in tasks.json.
    if (record.deleted && !server.has(record.id)) continue;
    if (!server.has(record.id) || stable(record) !== stable(server.get(record.id))) throw new Error('The task database changed before capture. Let sync settle and try again.');
  }
}
function verifyManagedReferences(records, selected, inventory) {
  const active = new Map(records.filter(record => !record.deleted).map(record => [record.id, record]));
  const included = new Set(selected.map(file => file.id)), known = new Set(inventory.files.map(file => file.id)), references = new Map();
  const inspect = (item, title) => {
    if (item.driveNote?.fileId) references.set(item.driveNote.fileId, `Note for ${title}`);
    else if (item.driveNote?.enabled) throw new Error(`The note for ${title} has not finished uploading. Let it sync before creating a full snapshot.`);
    for (const attachment of item.attachments || []) {
      const label = `${attachment.name || 'Attachment'} (${title})`;
      if (!attachment.fileId) throw new Error(`An attachment has not finished uploading: ${label}. Finish sync on the device where it was added, then try again.`);
      references.set(attachment.fileId, label);
    }
  };
  for (const record of active.values()) {
    const title = record.title || record.kind || 'Untitled'; inspect(record, title);
    for (const item of record.checklist || []) {
      // A promoted step opens its destination record's note. Its former note
      // reference is historical; the destination is validated in this same pass.
      if (item.deleted || item.promotedTo && active.has(item.promotedTo)) continue;
      inspect(item, item.text || title);
    }
  }
  for (const [id, label] of references) {
    if (!validId(id)) throw new Error(`A managed file has an invalid Drive reference: ${label}. Reattach it before creating a full snapshot.`);
    if (included.has(id)) continue;
    if (known.has(id)) throw new Error(`A linked file is in an excluded backup/source/tools folder: ${label}. Move it into Notes or Attachments, then try again.`);
    throw new Error(`A linked Drive file is missing or outside the Tasks App folder: ${label}. Restore or reattach it before creating a full snapshot.`);
  }
  return references.size;
}
async function fileBytes(entry, response) {
  if (response?.ok !== true || response.id !== entry.id || response.path !== entry.path || response.modifiedTime !== entry.modifiedTime || typeof response.mimeType !== 'string' || !response.mimeType) throw new Error('A Drive file changed during download or the wrong file was returned.');
  const expectedMime = entry.mimeType === 'application/vnd.google-apps.spreadsheet' ? 'application/json' : entry.mimeType.startsWith('application/vnd.google-apps.') ? 'application/pdf' : entry.mimeType;
  if (response.mimeType !== expectedMime) throw new Error('A Drive file returned an unexpected export format.');
  if (!Number.isSafeInteger(response.size) || response.size < 0 || response.size > MAX_FILE || !/^[a-f0-9]{64}$/i.test(response.sha256 || '')) throw new Error('A Drive file has an invalid size or checksum.');
  const base64 = response.dataBase64;
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_FILE / 3) * 4 || base64.length % 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) throw new Error('A Drive file has invalid encoded content.');
  const binary = atob(base64), bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  if (bytes.length !== response.size || await sha256(bytes) !== response.sha256.toLowerCase()) throw new Error('A Drive file failed its integrity check. No snapshot was created.');
  return bytes;
}
function sourceMetadata(value) {
  if (value?.format !== 'tasks-source-v1' || typeof value.version !== 'string' || !value.version || value.version.length > 100 || typeof value.revision !== 'string' || !value.revision || value.revision.length > 200 || !Number.isFinite(Date.parse(value.createdAt)) || !Number.isSafeInteger(value.size) || value.size < 22 || value.size > MAX_SOURCE || !/^[a-f0-9]{64}$/i.test(value.sha256 || '')) throw new Error('The current app source package is unavailable or invalid.');
  return { format: value.format, version: value.version, revision: value.revision, createdAt: value.createdAt, size: value.size, sha256: value.sha256.toLowerCase() };
}
const sourceBase = new URL('../backup/', import.meta.url);
async function fetchSourceMetadata(signal) {
  const response = await fetch(new URL('tasks-source.json', sourceBase), { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal });
  if (!response.ok) throw new Error('The current app source package could not be downloaded.');
  try { return sourceMetadata(await response.json()); } catch { throw new Error('The current app source metadata is invalid.'); }
}
function safeSource(files) {
  const paths = new Set(files.map(file => file.path));
  for (const required of ['index.html', 'js/app.js', 'apps-script/Code.gs', 'apps-script/TasksWorkspace.gs', 'SOURCE-MANIFEST.json']) if (!paths.has(required)) throw new Error('The source bundle is missing required app or backend files.');
  for (const file of files) if (/(?:^|\/)\.git(?:\/|$)|(?:^|\/)\.env(?:\.|$)|(?:^|\/)node_modules\/|(?:^|\/)tasks-source\.(?:zip|json)$|\.(?:zip|key|pem|p12|pfx)$/i.test(file.path)) throw new Error('The source bundle contains a private, generated or recursive archive file.');
}
function knownCredentials() {
  let keys = []; try { keys = Object.values(JSON.parse(localStorage.getItem('ai') || '{}').keys || {}); } catch {}
  return [cfg().secret, ...keys].filter(value => typeof value === 'string' && value.length >= 8);
}
function rejectCredentials(bytes, credentials) {
  if (!credentials.length) return;
  const decoder = new TextDecoder(), overlap = Math.max(...credentials.map(value => value.length)); let tail = '';
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    const text = tail + decoder.decode(bytes.subarray(offset, offset + 65536));
    if (credentials.some(secret => text.includes(secret))) throw new Error('A file contains a current connection credential or API key. No ZIP was created; remove credentials from project files and try again.');
    tail = text.slice(-overlap);
  }
}
function safeSettings() {
  const read = key => { try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; } };
  const pick = (value, fields) => Object.fromEntries(fields.filter(field => Object.prototype.hasOwnProperty.call(value, field)).map(field => [field, value[field]]));
  return { format: 'tasks-preferences-v1', preferences: pick(read('prefs'), ['tz', 'autoTz', 'theme', 'palette', 'groupToday', 'autoPlan', 'notify', 'collapsedAreas']), ai: pick(read('ai'), ['provider', 'route', 'model', 'baseUrl']), roster: pick(read('roster'), ['sheetUrl', 'tab', 'name', 'codes', 'layout', 'csvUrl']), syncEndpoint: cfg().url || '' };
}
function recoveryReadme(createdAt, source, excludedCount) {
  return `# Tasks snapshot\n\nPrepared: ${createdAt}\nApp source: ${source.version} (${source.revision})\n\n## What is here\n\n- tasks.json: every synced record kind, including projects, list notes, tag settings, Shopping records and deletion markers. Import this file through Tasks → Settings → Import JSON when restoring task data.\n- settings.json: selected display, time-zone, roster and AI model preferences, plus the existing sync endpoint. These preferences are for reference; reapply them in Settings as needed.\n- Drive files/: current notes, attachments, private roster and data files from the Tasks App folder. The manifest maps original Drive IDs and paths to archive paths. Very long paths use Drive files/Long paths/.\n- code/: the verified current application and Apps Script source, read from the private Source/${SOURCE_FILENAME} package using your authenticated connection. Follow the included deployment instructions to restore the implementation.\n- manifest.json and checksums.sha256: file sizes and SHA-256 integrity checks. The checksum list covers every other file, including the manifest; it does not hash itself.\n\n## Snapshot scope\n\nThis is a current-state snapshot, not a copy of older snapshots. The top-level Drive folders ${EXCLUDED_FOLDERS.join(', ')} are excluded from current data (${excludedCount} existing files). The exact current source package is verified separately and its files appear under code/; older source archives are not copied. Notes/attachments are optional, so empty note folders may not appear. Native Google Sheets are data exports with sheet names, values, formulas and time zone; they are not a complete workbook-format copy. Supported native Docs and Slides are PDF exports. Other files preserve their original bytes.\n\nConnection secrets, browser/API credentials and Apps Script properties are not exported. You will need your existing sync secret and any AI provider keys again after reinstalling or reconnecting. Do not run setup over an existing database without following the included backend instructions.\n\n## Recover\n\n1. Keep dated ZIPs in a local folder outside Google Drive so a Drive deletion cannot remove these copies. Keep older ZIPs to recover earlier versions.\n2. Unzip this snapshot into a new folder. To check it on a Mac, run shasum -a 256 -c checksums.sha256 from inside that folder. CRC checks also protect every ZIP member.\n3. Before importing tasks.json, export the current app data. Import merges by record ID and can replace current versions, including deletion markers; choose the snapshot deliberately.\n4. Restore files from Drive Trash where possible to retain existing file IDs. For permanently deleted files, upload the recovered copies and reconnect the affected note/attachment links, because new uploads receive new IDs. Existing Tasks note windows can also restore a deleted Markdown file from a retained device copy.\n5. code/ restores the implementation; tasks.json and Drive files/ restore its private data. Re-enter connection secrets and AI keys through Settings.\n\nThis download does not install an automatic backup job. A browser can report that a ZIP was prepared and a download started; verify the ZIP reached your Downloads folder.\n`;
}

// Dependency injection keeps integrity/race tests independent of a signed-in
// account. Production callers use downloadSnapshot; no live data is bundled
// into the application or this module.
export async function createSnapshot(options = {}, adapters = {}) {
  const { onProgress = () => {}, signal } = options;
  const dependencies = { call: callScript, prepare: prepareData, local: localSnapshot, source: fetchSourceMetadata, sourceCheck: fetchSourceMetadata, settings: safeSettings, credentials: knownCredentials, now: () => new Date(), ...adapters };
  let byteCount = 0; const progress = value => { abort(signal); onProgress({ bytes: byteCount, ...value }); };
  abort(signal); await dependencies.prepare({ signal, progress }); abort(signal);
  const local = dependencies.local(); assertReady(local);
  const localKey = stable(local.records), credentials = dependencies.credentials(), settings = dependencies.settings(), settingsKey = stable(settings);
  progress({ phase: 'inventory', message: 'Reading the current task database and Drive inventory…', completed: 0, total: 0 });
  const [inventoryResponse, taskResponse, source] = await Promise.all([dependencies.call('workspaceBackupManifest'), dependencies.call('sync', { since: 0, changes: [] }), dependencies.source(signal)]);
  abort(signal);
  const inventory = validateManifest(inventoryResponse), exported = taskExport(taskResponse), metadata = sourceMetadata(source);
  assertLocalMatches(local, exported);
  const selected = inventory.files.filter(inScope), excluded = inventory.files.filter(file => !inScope(file));
  const managedFileCount = verifyManagedReferences(exported.records, selected, inventory);
  const unsupported = selected.find(file => ['application/vnd.google-apps.shortcut', 'application/vnd.google-apps.script'].includes(file.mimeType));
  if (unsupported) throw new Error('A current Drive file has an unsupported native type. Move its readable source export into the project before backing up: ' + unsupported.path);
  const sourceFile = privateSourceFile(inventory);
  progress({ phase: 'source', message: 'Downloading and verifying the private app source package…', completed: 0, total: 0 });
  const sourceResponse = await dependencies.call('workspaceBackupFile', { fileId: sourceFile.id }, { timeout: 120000 });
  abort(signal); const sourceBytes = await fileBytes(sourceFile, sourceResponse);
  if (sourceBytes.length !== metadata.size || await sha256(sourceBytes) !== metadata.sha256) throw new Error('The private app source ZIP does not match the current release size or SHA-256. Update the private Source package, then try again.');
  const sourceFiles = inspectStoredZip(sourceBytes, { maxBytes: MAX_SOURCE }); safeSource(sourceFiles);
  const createdAt = dependencies.now().toISOString(), entries = [], catalog = [];
  async function add(path, data, detail = {}) {
    zipPath(path); const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    if (!(bytes instanceof Uint8Array)) throw new Error('Invalid snapshot file content.');
    byteCount += bytes.length;
    if (byteCount > MAX_BYTES - 2 * 1024 * 1024) throw new Error('This snapshot exceeds the supported 128 MB ZIP size. No partial ZIP was created.');
    rejectCredentials(bytes, credentials);
    const checksum = await sha256(bytes);
    entries.push({ path, data: bytes, modifiedAt: detail.modifiedTime || createdAt });
    catalog.push({ path, size: bytes.length, sha256: checksum, ...detail });
  }
  await add('tasks.json', json({ format: 'tasks-json-v1', exportedAt: createdAt, serverRevision: exported.revision, records: exported.records }), { role: 'task-database', mimeType: 'application/json' });
  await add('settings.json', json(settings), { role: 'preferences', mimeType: 'application/json' });
  await add('README.md', recoveryReadme(createdAt, metadata, excluded.length), { role: 'recovery-guide', mimeType: 'text/markdown' });
  for (const file of sourceFiles) { abort(signal); await add('code/' + file.path, file.data, { role: 'app-source' }); }
  let next = 0, completed = 0, failure = null;
  progress({ phase: 'files', message: `Downloading and verifying ${selected.length} current Drive files…`, completed, total: selected.length });
  async function worker() {
    while (!failure && next < selected.length) {
      try {
        abort(signal); const entry = selected[next++];
        const response = await dependencies.call('workspaceBackupFile', { fileId: entry.id }, { timeout: 120000 });
        if (failure) return;
        abort(signal); const bytes = await fileBytes(entry, response);
        const candidate = 'Drive files/' + entry.path;
        const path = encoder.encode(candidate.normalize('NFD')).length > 800 ? 'Drive files/Long paths/' + entry.path.split('/').at(-1) : candidate;
        await add(path, bytes, { role: 'drive-file', driveId: entry.id, drivePath: entry.path, mimeType: response.mimeType, originalMimeType: entry.mimeType, modifiedTime: entry.modifiedTime });
        completed++; progress({ phase: 'files', message: `Verified ${completed} of ${selected.length} Drive files`, completed, total: selected.length });
      } catch (error) { failure ||= error; throw error; }
    }
  }
  // Small read-only concurrency keeps a large note collection practical while
  // staying well below Apps Script's simultaneous-execution quota.
  const workers = await Promise.allSettled(Array.from({ length: Math.min(3, selected.length) }, worker));
  const failed = workers.find(result => result.status === 'rejected'); if (failed) throw failed.reason;
  progress({ phase: 'verifying', message: 'Checking that tasks, files and source stayed unchanged…', completed, total: selected.length });
  const [lastInventory, lastTasks, lastSource] = await Promise.all([dependencies.call('workspaceBackupManifest'), dependencies.call('sync', { since: 0, changes: [] }), dependencies.sourceCheck(signal)]);
  abort(signal); const finishTasks = taskExport(lastTasks), finishLocal = dependencies.local(), finishInventory = validateManifest(lastInventory); assertReady(finishLocal);
  if (inventoryKey(inventory) !== inventoryKey(finishInventory) || exported.revision !== finishTasks.revision || stable(exported.records) !== stable(finishTasks.records) || localKey !== stable(finishLocal.records) || settingsKey !== stable(dependencies.settings())) throw new Error('Tasks or Drive files changed during capture. No ZIP was created; let sync finish and try again.');
  if (stable(sourceIdentity(sourceFile)) !== stable(sourceIdentity(privateSourceFile(finishInventory)))) throw new Error('The private app source package changed during capture. Try again after the source update finishes.');
  if (stable(metadata) !== stable(sourceMetadata(lastSource))) throw new Error('The app source changed during capture. Reload Tasks and try again.');
  const manifest = { format: 'tasks-manual-snapshot-v1', complete: true, createdAt, serverRevision: exported.revision, recordCount: exported.records.length, managedFileCount, rootFolderId: inventory.rootFolderId, scope: { excludedTopLevelFolders: EXCLUDED_FOLDERS, excludedFileCount: excluded.length, excludedFiles: excluded.map(file => ({ id: file.id, path: file.path })) }, source: metadata, sourcePackage: sourceIdentity(sourceFile), files: [...catalog].sort((a, b) => a.path.localeCompare(b.path)) };
  await add('manifest.json', json(manifest), { role: 'manifest', mimeType: 'application/json' });
  const checksumText = [...catalog].sort((a, b) => a.path.localeCompare(b.path)).map(file => `${file.sha256}  ${file.path}`).join('\n') + '\n';
  entries.push({ path: 'checksums.sha256', data: checksumText, modifiedAt: createdAt });
  progress({ phase: 'packing', message: 'Creating the verified ZIP…', completed, total: selected.length });
  abort(signal); const bytes = createZip(entries, { maxBytes: MAX_BYTES, date: createdAt });
  const beforeDownload = dependencies.local(); assertReady(beforeDownload);
  if (stable(beforeDownload.records) !== localKey || stable(dependencies.settings()) !== settingsKey) throw new Error('Local data changed while the ZIP was being prepared. Try again after finishing the edit.');
  const filename = `Tasks-snapshot-${createdAt.replace(/[:.]/g, '-').replace('T', '_')}.zip`;
  return { bytes, filename, manifest, preparedAt: createdAt, byteLength: bytes.length, fileCount: selected.length, recordCount: exported.records.length, sourceVersion: metadata.version };
}

export async function downloadSnapshot({ onProgress, signal } = {}) {
  const eligibility = backupEligibility(); if (!eligibility.allowed) throw new Error(eligibility.reason);
  controller = new AbortController(); const relay = () => controller?.abort(); signal?.addEventListener('abort', relay, { once: true });
  if (signal?.aborted) controller.abort();
  report({ running: true, phase: 'preparing', message: 'Preparing a complete snapshot…', completed: 0, total: 0, bytes: 0, error: null }, onProgress);
  try {
    const result = await createSnapshot({ signal: controller.signal, onProgress: value => report(value, onProgress) });
    abort(controller.signal);
    const url = URL.createObjectURL(new Blob([result.bytes], { type: 'application/zip' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = result.filename; anchor.hidden = true;
    document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    const lastPrepared = { filename: result.filename, preparedAt: result.preparedAt, byteLength: result.byteLength, fileCount: result.fileCount, recordCount: result.recordCount, sourceVersion: result.sourceVersion };
    try { localStorage.setItem(LAST_KEY, JSON.stringify(lastPrepared)); } catch {}
    report({ running: false, phase: 'ready', message: 'ZIP prepared; download started. Check your Downloads folder.', bytes: result.byteLength, lastPrepared }, onProgress);
    return lastPrepared;
  } catch (error) {
    report({ running: false, phase: 'error', message: error.message || 'The snapshot could not be prepared.', error: error.message || 'Snapshot failed.' }, onProgress);
    throw error;
  } finally { signal?.removeEventListener('abort', relay); controller = null; }
}
