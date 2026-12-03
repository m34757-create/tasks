import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createZip, inspectStoredZip, crc32 } from '../js/zip.js';
import { createSnapshot } from '../js/manual-backup.js';

const encoder = new TextEncoder(), decoder = new TextDecoder(), at = '2026-12-03T12:00:00.000Z';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const clone = value => structuredClone(value);
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) };
beforeEach(() => storage.clear());

function sourceBundle() {
  const files = ['index.html', 'js/app.js', 'apps-script/Code.gs', 'apps-script/TasksWorkspace.gs', 'SOURCE-MANIFEST.json'].map(path => ({ path, data: path.endsWith('.json') ? '{"fixture":true}' : 'Fixture source for ' + path }));
  const bytes = createZip(files, { date: at });
  return { bytes, metadata: { format: 'tasks-source-v1', version: 'v1.4.0', revision: 'fixture-fingerprint', createdAt: at, size: bytes.length, sha256: hash(bytes) } };
}
function fixture() {
  const records = [
    { id: 'task', kind: 'task', title: 'Current task', note: 'Keep all instructions.', attachments: [{ id: 'attachment', fileId: 'image-file', name: 'Picture.png' }] },
    { id: 'project', kind: 'project', title: 'Project', note: 'Project notes' },
    { id: 'list-note-today', kind: 'listnote', title: 'Today', note: 'List notes' },
    { id: 'catalog', kind: 'settings', tags: ['Important', 'Critical'] },
    { id: 'shopping-marker', kind: 'shopping', deleted: true },
    { id: 'deleted-task', kind: 'task', deleted: true },
    { id: 'future-schema', kind: 'future-kind', custom: { retained: true } },
  ];
  const local = { records: clone(records), pendingRecords: 0, pendingNotes: 0, problems: 0 };
  const payloads = new Map(), files = [];
  function file(id, path, data, mimeType = 'text/markdown', exportMime = mimeType) {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    files.push({ id, path, mimeType, size: bytes.length, modifiedTime: at });
    payloads.set(id, { ok: true, id, path, mimeType: exportMime, size: bytes.length, modifiedTime: at, dataBase64: Buffer.from(bytes).toString('base64'), sha256: hash(bytes) });
  }
  file('note-file', 'notes — Notes/tasks — Tasks/note-file — Instructions.md', '# Instructions\n\n[Mail](https://mail.google.com/example)\n');
  file('image-file', 'attachments — Attachments/task — task/image-file — Picture.png', Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]), 'image/png');
  file('roster-file', 'roster — Roster/roster-file — current.json', '{"days":[{"date":"2026-12-03","label":"Duty"}]}', 'application/json');
  file('database-file', 'data — Data/database-file — database.spreadsheet.json', '{"sheets":[{"name":"records","values":[["id"]],"formulas":[[""]]}]}', 'application/vnd.google-apps.spreadsheet', 'application/json');
  file('old-backup', 'backup — Backups/old-backup — old.zip', 'old snapshot', 'application/zip');
  file('old-source', 'source — Source/old-source — old.zip', 'old source', 'application/zip');
  file('old-tool', 'tools — Tools/old-tool — installer.command', 'old installer', 'text/plain');
  const inventory = { ok: true, format: 'tasks-workspace-backup-v1', complete: true, createdAt: at, rootFolderId: 'fixture-root', files };
  const taskResponse = { ok: true, rev: 7, records: records.map((data, i) => ({ id: data.id, rev: i + 1, data: clone(data) })), accepted: [], conflicts: [], rejected: [] };
  const source = sourceBundle(), calls = []; let manifests = 0, taskReads = 0;
  file('current-source', 'source — Source/current-source — Tasks-app-source.zip', source.bytes, 'application/zip');
  const state = { inventory, taskResponse, source, payloads, local, calls, file, hook: null, prepare: null, finalSource: null };
  const adapters = {
    prepare: async options => { if (state.prepare) await state.prepare(options); },
    local: () => clone(local), settings: () => ({ format: 'tasks-preferences-v1', preferences: { tz: 'Pacific/Auckland', theme: 'light' } }),
    source: async () => clone(source.metadata), sourceCheck: async () => clone(state.finalSource || source.metadata), credentials: () => [], now: () => new Date(at),
    call: async (action, payload) => {
      calls.push({ action, payload });
      let result;
      if (action === 'workspaceBackupManifest') { manifests++; result = clone(inventory); }
      else if (action === 'sync') { taskReads++; assert.deepEqual(payload, { since: 0, changes: [] }); result = clone(taskResponse); }
      else if (action === 'workspaceBackupFile') { result = clone(payloads.get(payload.fileId)); if (!result) throw new Error('Drive file is missing.'); }
      else throw new Error('Unexpected mutation/action: ' + action);
      return state.hook ? state.hook(action, payload, result, { manifests, taskReads }) : result;
    },
  };
  return { ...state, state, adapters };
}

test('STORE ZIP is readable by Python zipfile, preserves Unicode/binary files and has correct CRCs', () => {
  assert.equal(crc32(encoder.encode('123456789')), 0xcbf43926);
  const bytes = createZip([{ path: 'notes/සිංහල.md', data: '# Notes\nDetails' }, { path: 'binary.bin', data: Uint8Array.from([0, 255, 10, 128]) }, { path: 'empty.txt', data: '' }], { date: at });
  const checked = spawnSync('python3', ['-c', 'import sys,io,zipfile,json,base64\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nassert z.testzip() is None\nprint(json.dumps({i.filename:{"method":i.compress_type,"bytes":base64.b64encode(z.read(i)).decode()} for i in z.infolist()}))'], { input: bytes, maxBuffer: 100000 });
  assert.equal(checked.status, 0, checked.stderr?.toString());
  const files = JSON.parse(checked.stdout.toString());
  assert.equal(Buffer.from(files['notes/සිංහල.md'].bytes, 'base64').toString(), '# Notes\nDetails');
  assert.equal(files['binary.bin'].method, 0); assert.deepEqual([...Buffer.from(files['binary.bin'].bytes, 'base64')], [0, 255, 10, 128]);
  assert.equal(files['empty.txt'].bytes, '');
});

test('ZIP rejects traversal, case collisions, file/directory conflicts and bounds before writing', () => {
  for (const path of ['../bad', '/absolute', 'C:/bad', 'a\\b', 'a/../b', 'a//b', 'bad\nname', 'é'.repeat(100) + '.txt', 'NUL.txt']) assert.throws(() => createZip([{ path, data: '' }]), /path|Unicode/);
  assert.throws(() => createZip([{ path: 'A.txt', data: '' }, { path: 'a.txt', data: '' }]), /duplicate/);
  assert.throws(() => createZip([{ path: 'folder', data: '' }, { path: 'folder/file', data: '' }]), /conflicting/);
  assert.throws(() => createZip([{ path: 'long', data: 'x'.repeat(80) }], { maxBytes: 100 }), /limit/);
  const broken = createZip([{ path: 'a.txt', data: 'Original bytes' }]); broken[35] ^= 1;
  assert.throws(() => inspectStoredZip(broken), /checksum/);
  assert.throws(() => inspectStoredZip(broken.subarray(0, broken.length - 3)), /incomplete/);
});

test('manual snapshot keeps every record kind/tombstone, verified current files and directly accessible code', async () => {
  const f = fixture(), progress = [];
  const result = await createSnapshot({ onProgress: value => progress.push(value) }, f.adapters);
  const files = new Map(inspectStoredZip(result.bytes).map(file => [file.path, file.data]));
  const tasks = JSON.parse(decoder.decode(files.get('tasks.json'))), manifest = JSON.parse(decoder.decode(files.get('manifest.json')));
  assert.deepEqual(new Set(tasks.records.map(record => record.id)), new Set(f.local.records.map(record => record.id)));
  assert.equal(tasks.records.find(record => record.id === 'shopping-marker').deleted, true);
  assert.equal(tasks.records.find(record => record.id === 'catalog').tags[0], 'Important');
  assert.equal(tasks.records.find(record => record.id === 'future-schema').custom.retained, true);
  assert.equal(manifest.complete, true); assert.equal(manifest.scope.excludedFileCount, 4);
  assert.equal(manifest.sourcePackage.id, 'current-source');
  assert.equal(result.fileCount, 4); assert.equal(result.recordCount, 7);
  assert.ok(files.has('code/js/app.js')); assert.ok(files.has('code/apps-script/Code.gs'));
  assert.ok([...files.keys()].some(path => /Roster.*current.json/.test(path)));
  assert.ok(![...files.keys()].some(path => /old\.zip|installer\.command/.test(path)));
  assert.ok(![...files.keys()].some(path => /Tasks-app-source\.zip$/.test(path)));
  for (const entry of manifest.files) { assert.ok(files.has(entry.path)); assert.equal(files.get(entry.path).length, entry.size); assert.equal(hash(files.get(entry.path)), entry.sha256); }
  for (const line of decoder.decode(files.get('checksums.sha256')).trimEnd().split('\n')) {
    const [checksum, path] = [line.slice(0, 64), line.slice(66)]; assert.equal(hash(files.get(path)), checksum);
  }
  assert.equal(f.calls.filter(call => call.action === 'workspaceBackupManifest').length, 2);
  assert.equal(f.calls.filter(call => call.action === 'sync').length, 2);
  assert.equal(f.calls.filter(call => call.action === 'workspaceBackupFile' && call.payload.fileId === 'current-source').length, 1);
  assert.ok(progress.some(value => value.phase === 'verifying'));
  assert.ok(!f.calls.some(call => call.action === 'workspaceBackupComplete'));
});

test('browser credentials are excluded from settings while endpoint, model and user preferences remain', async () => {
  const f = fixture();
  storage.set('sync', JSON.stringify({ url: 'https://script.google.com/macros/s/fixture/exec', secret: 'private-sync-secret-1234' }));
  storage.set('ai', JSON.stringify({ provider: 'openai', route: 'script', model: 'chosen-model', keys: { openai: 'private-provider-key-1234' } }));
  storage.set('prefs', JSON.stringify({ theme: 'dark', tz: 'Pacific/Auckland', arbitrarySecret: 'also-private' }));
  delete f.adapters.settings; delete f.adapters.credentials;
  const result = await createSnapshot({}, f.adapters), files = new Map(inspectStoredZip(result.bytes).map(file => [file.path, file.data]));
  const settings = JSON.parse(decoder.decode(files.get('settings.json')));
  assert.equal(settings.ai.model, 'chosen-model'); assert.equal(settings.preferences.theme, 'dark'); assert.match(settings.syncEndpoint, /script.google.com/);
  const archiveText = decoder.decode(result.bytes);
  for (const secret of ['private-sync-secret-1234', 'private-provider-key-1234', 'also-private']) assert.ok(!archiveText.includes(secret));
});

test('pending local data must finish preparation before capture and unresolved changes fail', async () => {
  const f = fixture(); f.local.pendingRecords = 1;
  await assert.rejects(createSnapshot({}, f.adapters), /pending/); assert.equal(f.calls.length, 0);
  f.state.prepare = async () => { f.local.pendingRecords = 0; };
  const result = await createSnapshot({}, f.adapters); assert.equal(result.recordCount, 7);
  const g = fixture(); g.local.pendingNotes = 1;
  await assert.rejects(createSnapshot({}, g.adapters), /pending/);
});

test('changed tasks, local edits, Drive inventory and source revision each reject mixed snapshots', async () => {
  for (const change of ['task-revision', 'task-content', 'local', 'drive', 'source']) {
    const f = fixture();
    f.state.hook = (action, payload, result, counts) => {
      if (change === 'task-revision' && action === 'sync' && counts.taskReads === 2) result.rev++;
      if (change === 'task-content' && action === 'sync' && counts.taskReads === 2) result.records[0].data.title = 'Changed on another device';
      if (change === 'local' && action === 'workspaceBackupFile') f.local.records[0].title = 'Changed here';
      if (change === 'drive' && action === 'workspaceBackupManifest' && counts.manifests === 2) result.files[0].modifiedTime = '2026-12-03T13:00:00Z';
      return result;
    };
    if (change === 'source') f.state.finalSource = { ...f.source.metadata, revision: 'different-source' };
    await assert.rejects(createSnapshot({}, f.adapters), /changed/, change);
  }
});

test('corrupt, missing, oversized and unsupported current files fail instead of yielding partial archives', async () => {
  for (const failure of ['hash', 'base64', 'size', 'missing', 'mime', 'unsupported']) {
    const f = fixture();
    if (failure === 'missing') f.payloads.delete('note-file');
    if (failure === 'unsupported') f.inventory.files[0].mimeType = 'application/vnd.google-apps.script';
    f.state.hook = (action, payload, result) => {
      if (action === 'workspaceBackupFile' && payload.fileId === 'note-file') {
        if (failure === 'hash') result.sha256 = '0'.repeat(64);
        if (failure === 'base64') result.dataBase64 = 'not valid base64!';
        if (failure === 'size') result.size = 20 * 1024 * 1024 + 1;
        if (failure === 'mime') result.mimeType = 'text/html';
      }
      return result;
    };
    await assert.rejects(createSnapshot({}, f.adapters), /integrity|encoded|size|missing|format|unsupported/, failure);
    if (failure === 'missing') assert.ok(f.calls.filter(call => call.action === 'workspaceBackupFile' && call.payload.fileId !== 'current-source').length <= 3);
  }
});

test('a linked attachment or note omitted from both inventories fails before file downloads', async () => {
  for (const kind of ['attachment', 'note']) {
    const f = fixture();
    if (kind === 'note') {
      f.local.records[0].driveNote = { enabled: true, fileId: 'note-file' };
      f.taskResponse.records[0].data.driveNote = clone(f.local.records[0].driveNote);
    }
    const id = kind === 'attachment' ? 'image-file' : 'note-file';
    f.inventory.files = f.inventory.files.filter(file => file.id !== id); f.payloads.delete(id);
    await assert.rejects(createSnapshot({}, f.adapters), /linked Drive file is missing|outside the Tasks App/);
    assert.equal(f.calls.filter(call => call.action === 'workspaceBackupFile').length, 0);
  }
});

test('source code is read only through authenticated file export and must be uniquely in the direct Source folder', async () => {
  const f = fixture(), originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unexpected public source ZIP fetch'); };
  try {
    const result = await createSnapshot({}, f.adapters);
    assert.equal(result.sourceVersion, 'v1.4.0');
    assert.equal(f.calls.filter(call => call.action === 'workspaceBackupFile' && call.payload.fileId === 'current-source').length, 1);
  } finally { globalThis.fetch = originalFetch; }
  for (const problem of ['missing', 'duplicate', 'nested', 'different-name']) {
    const g = fixture();
    if (problem === 'missing') g.inventory.files = g.inventory.files.filter(file => file.id !== 'current-source');
    if (problem === 'duplicate') g.inventory.files.push({ ...g.inventory.files.find(file => file.id === 'current-source'), id: 'duplicate-source', path: 'source — Source/duplicate-source — Tasks-app-source.zip' });
    if (problem === 'nested') g.inventory.files.find(file => file.id === 'current-source').path = 'source — Source/archive — Archive/current-source — Tasks-app-source.zip';
    if (problem === 'different-name') g.inventory.files.find(file => file.id === 'current-source').path = 'source — Source/current-source — Old-source.zip';
    await assert.rejects(createSnapshot({}, g.adapters), /exactly one current Tasks-app-source\.zip/, problem);
    assert.equal(g.calls.filter(call => call.action === 'workspaceBackupFile').length, 0);
  }
});

test('private source package identity or modification changes fail even though Source is excluded from current data', async () => {
  for (const change of ['id', 'modified', 'size', 'missing']) {
    const f = fixture();
    f.state.hook = (action, payload, result, counts) => {
      if (action === 'workspaceBackupManifest' && counts.manifests === 2) {
        const source = result.files.find(file => file.id === 'current-source');
        if (change === 'id') { source.id = 'replacement-source'; source.path = 'source — Source/replacement-source — Tasks-app-source.zip'; }
        if (change === 'modified') source.modifiedTime = '2026-12-03T13:00:00Z';
        if (change === 'size') source.size++;
        if (change === 'missing') result.files = result.files.filter(file => file.id !== 'current-source');
      }
      return result;
    };
    await assert.rejects(createSnapshot({}, f.adapters), /source package changed|exactly one current/, change);
  }
});

test('checklist references and active files moved into excluded folders must remain covered', async () => {
  const f = fixture();
  const checklist = [{ id: 'step', text: 'Detailed subtask', driveNote: { enabled: true, fileId: 'missing-step-note' } }];
  f.local.records[0].checklist = clone(checklist); f.taskResponse.records[0].data.checklist = clone(checklist);
  await assert.rejects(createSnapshot({}, f.adapters), /Detailed subtask/);
  const g = fixture();
  g.inventory.files.find(file => file.id === 'image-file').path = 'backup — Backups/image-file — Picture.png';
  await assert.rejects(createSnapshot({}, g.adapters), /excluded backup\/source\/tools folder/);
  assert.equal(g.calls.filter(call => call.action === 'workspaceBackupFile').length, 0);
});

test('shared files download once and promoted destinations are checked without obsolete source references', async () => {
  const f = fixture();
  const modify = records => {
    records[0].driveNote = { enabled: true, fileId: 'note-file' };
    records[0].checklist = [
      { id: 'shared-step', text: 'Shared instructions', attachments: [{ id: 'same-image', fileId: 'image-file', name: 'Shared picture' }] },
      { id: 'promoted-step', text: 'Promoted step', promotedTo: 'promoted', driveNote: { enabled: true, fileId: 'obsolete-note' } },
    ];
    records.push({ id: 'promoted', kind: 'task', title: 'Promoted task', driveNote: { enabled: true, fileId: 'note-file' }, attachments: [{ id: 'shared-again', fileId: 'image-file' }] });
    // A deleted record is not an active reference, even if older schema data
    // retained its former note or attachment fields in the tombstone.
    records.find(record => record.id === 'deleted-task').driveNote = { fileId: 'deleted-note' };
    records[0].sources = [{ id: 'outside-source', url: 'https://drive.google.com/file/d/unmanaged-external-file/view' }];
  };
  modify(f.local.records);
  f.taskResponse.records = f.local.records.map((data, i) => ({ id: data.id, rev: i + 1, data: clone(data) })); f.taskResponse.rev = 8;
  const result = await createSnapshot({}, f.adapters);
  assert.equal(result.manifest.managedFileCount, 2);
  assert.equal(f.calls.filter(call => call.action === 'workspaceBackupFile' && call.payload.fileId === 'image-file').length, 1);
  assert.equal(f.calls.filter(call => call.action === 'workspaceBackupFile' && call.payload.fileId === 'note-file').length, 1);
  const promoted = f.local.records.find(record => record.id === 'promoted'); promoted.driveNote.fileId = 'missing-promoted-note';
  f.taskResponse.records.find(record => record.id === promoted.id).data = clone(promoted);
  await assert.rejects(createSnapshot({}, f.adapters), /Promoted task/);
});

test('malformed inventories and a source package hash mismatch are refused before file capture', async () => {
  for (const problem of ['partial', 'traversal', 'duplicate', 'source']) {
    const f = fixture();
    if (problem === 'partial') f.inventory.complete = false;
    if (problem === 'traversal') f.inventory.files[0].path = '../escape.md';
    if (problem === 'duplicate') f.inventory.files.push(clone(f.inventory.files[0]));
    if (problem === 'source') f.source.metadata.sha256 = '0'.repeat(64);
    await assert.rejects(createSnapshot({}, f.adapters), /complete|path|duplicate|SHA-256/, problem);
    assert.equal(f.calls.filter(call => call.action === 'workspaceBackupFile').length, problem === 'source' ? 1 : 0);
  }
});

test('known connection credentials inside a project file cause a visible failure rather than data alteration', async () => {
  const f = fixture(), secret = 'known-private-secret-9876'; f.adapters.credentials = () => [secret];
  const value = 'x'.repeat(65530) + secret;
  f.file('credential-file', 'data — Data/credential-file — settings.txt', value, 'text/plain');
  await assert.rejects(createSnapshot({}, f.adapters), /credential|API key/);
});

test('very long recovery paths flatten safely and retain the original Drive mapping', async () => {
  const f = fixture(), path = Array.from({ length: 5 }, (_, i) => 'folder' + i + ' — ' + 'x'.repeat(170)).join('/') + '/long-file — Long.md';
  f.file('long-file', path, 'Preserve this content');
  const result = await createSnapshot({}, f.adapters), mapped = result.manifest.files.find(file => file.driveId === 'long-file');
  assert.equal(mapped.path, 'Drive files/Long paths/long-file — Long.md'); assert.equal(mapped.drivePath, path);
});

test('cancellation before capture does not make any backend request', async () => {
  const f = fixture(), controller = new AbortController(); controller.abort();
  await assert.rejects(createSnapshot({ signal: controller.signal }, f.adapters), /cancelled/);
  assert.equal(f.calls.length, 0);
});
