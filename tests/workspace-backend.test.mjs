import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import crypto from 'node:crypto';

const source = fs.readFileSync(new URL('../apps-script/TasksWorkspace.gs', import.meta.url), 'utf8');
let context, files, props, sequence, currentTime, root;
const iterator = items => { let index = 0; return { hasNext: () => index < items.length, next: () => items[index++] }; };
const blob = (value, type = 'text/plain', name = '') => {
  const data = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value || []);
  return { getBytes: () => [...data], getDataAsString: () => data.toString(), getContentType: () => type, getName: () => name };
};
class File {
  constructor(name, parent, content, type = 'text/markdown', folder = false) {
    this.id = 'id_' + String(sequence++).padStart(15, '0'); this.name = name; this.parent = parent; this.content = content || ''; this.type = type; this.folder = folder; this.trashed = false; this.modified = currentTime++;
    files.set(this.id, this);
  }
  getId() { return this.id; } getName() { return this.name; } getUrl() { return 'https://drive.google.com/file/d/' + this.id + '/view'; }
  getParents() { return iterator(this.parent ? [this.parent] : []); } isTrashed() { return this.trashed; } setTrashed(value) { this.trashed = value; return this; }
  getMimeType() { return this.type; } getSize() { return this.getBlob().getBytes().length; } getBlob() { return blob(this.content, this.type, this.name); }
  getLastUpdated() { return new Date(this.modified); } setContent(value) { this.content = value; this.modified = currentTime++; return this; } setName(name) { this.name = name; this.modified = currentTime++; return this; }
  makeCopy(name, folder) { return new File(name, folder, this.content, this.type); }
  getFiles() { return iterator([...files.values()].filter(f => !f.folder && f.parent === this && !f.trashed)); }
  getFolders() { return iterator([...files.values()].filter(f => f.folder && f.parent === this && !f.trashed)); }
  getFilesByName(name) { return iterator([...files.values()].filter(f => !f.folder && f.parent === this && f.name === name && !f.trashed)); }
  getFoldersByName(name) { return iterator([...files.values()].filter(f => f.folder && f.parent === this && f.name === name && !f.trashed)); }
  createFolder(name) { return new File(name, this, '', 'application/vnd.google-apps.folder', true); }
  createFile(value) { return new File(value.getName(), this, Buffer.from(value.getBytes()), value.getContentType()); }
}
function call(action, data = {}, auth = true) { return context.tasksWorkspaceAction_(action, data, auth); }
function sync(entry) { return call('noteSync', { entries: [entry] }).results[0]; }
beforeEach(() => {
  files = new Map(); props = new Map(); sequence = 1; currentTime = 1700000000000;
  context = vm.createContext({ Date, JSON, Object, Number, String, Array, Math, isFinite,
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => props.get(key) ?? null, setProperty: (key, value) => props.set(key, value) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    DriveApp: { createFolder: name => new File(name, null, '', 'application/vnd.google-apps.folder', true), getFolderById: id => { const f = files.get(id); if (!f?.folder) throw new Error('Missing'); return f; }, getFileById: id => { const f = files.get(id); if (!f || f.folder) throw new Error('Missing'); return f; } },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, newBlob: blob, computeDigest: (algorithm, bytes) => [...crypto.createHash(algorithm).update(Buffer.from(bytes)).digest()], base64Encode: bytes => Buffer.from(bytes).toString('base64'), base64Decode: value => [...Buffer.from(value, 'base64')] },
  });
  vm.runInContext(source, context);
  root = new File('Tasks App', null, '', 'application/vnd.google-apps.folder', true);
  call('workspaceSetup', { rootFolderId: root.id });
});

test('workspace actions require the existing authenticated dispatcher', () => {
  assert.throws(() => call('workspaceStatus', {}, false), /Authentication required/);
  assert.equal(call('unrelated'), null);
});
test('note create and retried create return the same Drive file', () => {
  const entry = { key: 't1', title: 'Task', kind: 'task', markdown: '# Details\nOriginal' };
  const first = sync(entry), retry = sync(entry);
  assert.equal(first.fileId, retry.fileId);
  assert.equal([...files.values()].filter(f => f.type === 'text/markdown').length, 1);
  assert.equal(files.get(first.fileId).getBlob().getDataAsString(), entry.markdown);
});
test('a stale writer cannot replace a newer Drive note', () => {
  const first = sync({ key: 't1', title: 'Task', markdown: 'Original' });
  files.get(first.fileId).setContent('Edited in Drive');
  const conflict = sync({ key: 't1', title: 'Task', markdown: 'Edited here', baseHash: first.hash });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.remoteMarkdown, 'Edited in Drive');
  assert.equal(files.get(first.fileId).content, 'Edited in Drive');
  const saved = sync({ key: 't1', title: 'Task', markdown: 'Merged', baseHash: conflict.remoteHash, backupBeforeWrite: true });
  assert.equal(saved.fileId, first.fileId);
  assert.equal(files.get(first.fileId).content, 'Merged');
  assert.ok([...files.values()].some(f => f.name.includes('Task — t1.md') && f.id !== first.fileId && f.content === 'Edited in Drive'));
});
test('a deleted note is held until explicit restore and permanent deletion can be recovered', () => {
  const first = sync({ key: 't1', title: 'Task', markdown: 'Local recovery copy' });
  files.delete(first.fileId);
  const held = sync({ key: 't1', title: 'Task', markdown: 'Local recovery copy', baseHash: first.hash });
  assert.equal(held.missing, true);
  const restored = sync({ key: 't1', title: 'Task', markdown: 'Local recovery copy', baseHash: first.hash, restore: true });
  assert.equal(restored.recovered, true);
  assert.notEqual(restored.fileId, first.fileId);
});
test('uploads validate content checksum and are idempotent', () => {
  const bytes = Buffer.from('Attached note'), request = { id: 'f1', recordId: 't1', name: 'Attachment.txt', mimeType: 'text/plain', dataBase64: bytes.toString('base64'), size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  assert.throws(() => call('noteAttach', { ...request, sha256: 'bad' }), /checksum/);
  const first = call('noteAttach', request), second = call('noteAttach', request);
  assert.equal(first.fileId, second.fileId);
  const download = call('noteReadAttachment', { fileId: first.fileId });
  assert.equal(download.sha256, request.sha256);
  assert.equal(Buffer.from(download.dataBase64, 'base64').toString(), 'Attached note');
});
test('backup downloads are confined to the configured workspace and match manifest metadata', () => {
  const first = sync({ key: 't1', title: 'Task', markdown: 'Backup content' });
  const manifest = call('workspaceBackupManifest');
  const item = manifest.files.find(file => file.id === first.fileId);
  const file = call('workspaceBackupFile', { fileId: first.fileId });
  assert.equal(file.path, item.path);
  assert.equal(file.modifiedTime, item.modifiedTime);
  assert.equal(file.size, Buffer.from(file.dataBase64, 'base64').length);
  const outside = new File('Private outside document', null, 'private');
  assert.throws(() => call('workspaceBackupFile', { fileId: outside.id }), /outside this workspace/);
});
test('backup status is empty until a successful local snapshot reports completion', () => {
  assert.equal(call('workspaceBackupStatus').lastBackup, null);
  call('workspaceBackupComplete', { completedAt: new Date(Date.now() - 1000).toISOString(), fileCount: 5, taskCount: 20, snapshotId: '2026-12-03T23-00-00Z' });
  assert.equal(call('workspaceStatus').lastBackup.fileCount, 5);
  assert.equal(call('workspaceStatus').lastBackup.device, 'Mac backup');
});
test('long Unicode names remain recoverable on macOS without changing Drive names', () => {
  const name = 'éසිංහල漢字🙂'.repeat(80), folder = root.createFolder(name), file = new File(name + '.md', folder, 'Unicode backup');
  const manifest = call('workspaceBackupManifest'), item = manifest.files.find(f => f.id === file.id);
  const download = call('workspaceBackupFile', { fileId: file.id });
  assert.equal(download.path, item.path);
  for (const component of item.path.split('/')) {
    assert.ok(Buffer.byteLength(component.normalize('NFD')) <= 230);
    assert.ok(!/[\uD800-\uDBFF]$/.test(component));
  }
  assert.equal(file.getName(), name + '.md');
  assert.equal(folder.getName(), name);
  assert.ok(item.path.split('/')[1].startsWith(file.id + ' — '));
});
test('native Sheets export recoverable values, formulas, timezone and consistent metadata', () => {
  const file = new File('Database ' + 'é'.repeat(200), root, '', 'application/vnd.google-apps.spreadsheet');
  context.SpreadsheetApp = { openById: id => {
    assert.equal(id, file.id);
    return { getSpreadsheetTimeZone: () => 'Pacific/Auckland', getSheets: () => [{ getName: () => 'Records', getDataRange: () => ({ getValues: () => [['id', 'total'], ['t1', 3]], getFormulas: () => [['', ''], ['', '=1+2']] }) }] };
  } };
  const item = call('workspaceBackupManifest').files.find(f => f.id === file.id);
  const download = call('workspaceBackupFile', { fileId: file.id }), bytes = Buffer.from(download.dataBase64, 'base64'), data = JSON.parse(bytes.toString());
  assert.equal(download.path, item.path);
  assert.match(item.path, /\.spreadsheet\.json$/);
  assert.ok(Buffer.byteLength(item.path.normalize('NFD')) <= 230);
  assert.equal(download.modifiedTime, item.modifiedTime);
  assert.equal(download.id, item.id);
  assert.equal(download.mimeType, 'application/json');
  assert.equal(download.size, bytes.length);
  assert.equal(download.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.equal(data.spreadsheetTimeZone, 'Pacific/Auckland');
  assert.deepEqual(data.sheets, [{ name: 'Records', values: [['id', 'total'], ['t1', 3]], formulas: [['', ''], ['', '=1+2']] }]);
});
