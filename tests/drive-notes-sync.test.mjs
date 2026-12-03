import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// Exercise the actual store, task sync and note sync together. The server is a
// revision-aware transport fixture; no browser, Google account or user data.
const storage = new Map(), events = new Map(), realTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
globalThis.location = { origin: 'https://tasks.example.test', pathname: '/' };
globalThis.addEventListener = (type, fn) => { if (!events.has(type)) events.set(type, []); events.get(type).push(fn); };
globalThis.setTimeout = () => 1;
globalThis.clearTimeout = () => {};

const { store, get, create, mutate, flush, beginEdit, endEdit, undo } = await import('../js/store.js');
const { initDriveNotes, syncDriveNotes, setNoteMarkdown, restoreDriveNote, attachFile, noteState, noteSummary, connectWorkspace, onNotes } = await import('../js/drive-notes.js');
const { sync, syncState } = await import('../js/sync.js');
const { setMeta, putLocalFile } = await import('../js/db.js');
let notes, records, calls, revision, nextFile, mode, holdNotes, holdTasks;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function seed(id, extra = {}) { return create({ id, kind: 'task', title: 'Test task', note: '', checklist: [], sources: [], status: 'open', ...extra }, null, { undoable: false }); }
function reply(value) { return { text: async () => JSON.stringify(value) }; }
globalThis.fetch = async (url, options) => {
  const request = JSON.parse(options.body); calls.push(request);
  if (request.action === 'workspaceStatus' || request.action === 'workspaceSetup') return reply(mode === 'old' ? { ok: false, error: 'Unknown action: workspaceStatus' } : { ok: true, driveNotes: true, configured: true, rootFolderId: 'test-root', rootFolderUrl: 'https://drive.google.com/drive/folders/test-root' });
  if (request.action === 'noteAttach') {
    const bytes = Buffer.from(request.dataBase64, 'base64');
    return reply({ ok: true, fileId: 'attachment-' + nextFile++, url: 'https://drive.google.com/file/d/test-attachment/view', sha256: hash(bytes), size: bytes.length });
  }
  if (request.action === 'noteSync') {
    if (holdNotes) { const hold = holdNotes; holdNotes = null; await hold(request); }
    const results = request.entries.map(entry => {
      let remote = notes.get(entry.key);
      if (remote?.missing && !entry.restore) return { key: entry.key, missing: true, error: 'Drive note deleted' };
      if (remote && !remote.missing && remote.text !== entry.markdown && entry.baseHash !== hash(remote.text)) return { key: entry.key, conflict: true, fileId: remote.id, remoteMarkdown: remote.text, remoteHash: hash(remote.text), url: 'https://drive.google.com/file/d/' + remote.id + '/view' };
      if (!remote || remote.missing) remote = { id: 'note-' + nextFile++ };
      remote.text = entry.markdown; delete remote.missing; notes.set(entry.key, remote);
      return { key: entry.key, fileId: remote.id, hash: hash(remote.text), url: 'https://drive.google.com/file/d/' + remote.id + '/view', modifiedTime: new Date().toISOString() };
    });
    return reply({ ok: true, results });
  }
  if (request.action === 'sync') {
    if (holdTasks) { const hold = holdTasks; holdTasks = null; await hold(request); }
    const accepted = [], conflicts = [];
    for (const change of request.changes) {
      const current = records.get(change.id);
      if ((current?.rev || 0) !== change.baseRev) conflicts.push(current);
      else { const rec = { id: change.id, rev: ++revision, data: clone(change.data) }; records.set(change.id, rec); accepted.push({ id: rec.id, rev: rec.rev }); }
    }
    return reply({ ok: true, rev: revision, accepted, conflicts, records: [...records.values()].filter(r => r.rev > request.since) });
  }
  throw new Error('Unexpected action: ' + request.action);
};
await initDriveNotes();

beforeEach(async () => {
  await flush(); store.recs.clear(); store.undo.length = 0; storage.clear();
  storage.set('sync', JSON.stringify({ url: 'https://script.example.test/exec', secret: 'fixture-only' }));
  navigator.onLine = true; notes = new Map(); records = new Map(); calls = []; revision = 0; nextFile = 1; mode = ''; holdNotes = holdTasks = null;
  Object.assign(noteState, { status: 'off', last: null, error: null, pending: 0, running: false });
  Object.assign(syncState, { status: 'off', last: null, error: null, pending: 0, running: false, again: false });
  await setMeta('lastRev', 0);
});
after(async () => { await flush(); globalThis.setTimeout = realTimeout; globalThis.clearTimeout = realClearTimeout; });

test('an edit made while a Drive write is in flight remains pending and is sent next', async () => {
  seed('in-flight', { note: 'Original' }); await syncDriveNotes({ force: true });
  setNoteMarkdown('in-flight', 'First edit');
  const entered = deferred(), release = deferred();
  holdNotes = async request => { entered.resolve(request); await release.promise; };
  const saving = syncDriveNotes({ force: true });
  assert.equal((await entered.promise).entries[0].markdown, 'First edit');
  setNoteMarkdown('in-flight', 'Latest edit'); release.resolve(); await saving;
  assert.equal(get('in-flight').note, 'Latest edit');
  assert.equal(notes.get('in-flight').text, 'First edit');
  assert.equal(noteState.pending, 1); assert.equal(noteState.status, 'queued');
  await syncDriveNotes({ force: true });
  assert.equal(notes.get('in-flight').text, 'Latest edit'); assert.equal(noteState.pending, 0);
});

test('connecting a workspace and starting note sync clear stale setup or previous-attempt errors immediately', async () => {
  seed('fresh-connection', { note: 'Waiting for its first upload' });
  noteState.status = 'setup'; noteState.error = 'Connect a Drive folder in Settings to sync notes and attachments.';
  const transitions = [], off = onNotes(state => transitions.push({ status: state.status, error: state.error, pending: state.pending }));
  try {
    await connectWorkspace('test-root');
    assert.deepEqual(transitions.at(-1), { status: 'queued', error: null, pending: 1 });
    assert.equal(calls.some(request => request.action === 'noteSync'), false);
    noteState.error = 'An earlier request failed';
    const entered = deferred(), release = deferred();
    holdNotes = async () => { entered.resolve(); await release.promise; };
    const syncing = syncDriveNotes({ force: true }); await entered.promise;
    assert.deepEqual(transitions.at(-1), { status: 'syncing', error: null, pending: 1 });
    release.resolve(); await syncing;
    assert.equal(noteState.status, 'ok'); assert.equal(noteState.error, null);
  } finally { off(); }
});

test('a long clean-note sweep rests for five minutes after completion while edits and force refresh still sync', async () => {
  const originalNow = Date.now; let now = originalNow(); Date.now = () => now;
  try {
    for (let i = 0; i < 76; i++) seed('large-sweep-' + i, { note: 'Initial detail ' + i });
    const slowBatch = async () => { now += 20000; holdNotes = slowBatch; };
    holdNotes = slowBatch;
    await syncDriveNotes({ force: true }); holdNotes = null;
    assert.equal(calls.filter(request => request.action === 'noteSync').length, 8);
    assert.equal(noteState.pending, 0);
    // Earlier batches are already more than a minute old. Ordinary task polls
    // must not restart the sweep while its completion cooldown is active.
    for (let minute = 0; minute < 3; minute++) { now += 60000; await syncDriveNotes(); }
    assert.equal(calls.filter(request => request.action === 'noteSync').length, 8);
    setNoteMarkdown('large-sweep-0', 'Fresh local edit'); await syncDriveNotes();
    const write = calls.filter(request => request.action === 'noteSync').at(-1);
    assert.equal(write.entries.length, 1); assert.equal(write.entries[0].markdown, 'Fresh local edit');
    await syncDriveNotes({ force: true });
    assert.equal(calls.filter(request => request.action === 'noteSync').length, 17);
    now += 5 * 60000 + 1; await syncDriveNotes();
    assert.equal(calls.filter(request => request.action === 'noteSync').length, 25);
  } finally { Date.now = originalNow; }
});

test('reconnecting checks clean Drive notes immediately even within the background interval', async () => {
  seed('reconnect-check', { note: 'Original' }); await syncDriveNotes({ force: true });
  notes.get('reconnect-check').text = 'Edited in Drive while this device was away';
  for (const fn of events.get('online') || []) fn();
  await syncDriveNotes();
  assert.equal(get('reconnect-check').note, 'Edited in Drive while this device was away');
  assert.equal(noteState.pending, 0);
});

test('typing against an older displayed note retains a simultaneous remote note edit', () => {
  seed('focused-editor', { note: 'One\nTwo' });
  mutate(null, 'focused-editor', task => { task.note = 'One\nRemote second line'; }, { undoable: false });
  const saved = setNoteMarkdown('focused-editor', 'Local first line\nTwo', null, 'One\nTwo');
  assert.equal(saved, 'Local first line\nRemote second line');
  assert.equal(get('focused-editor').note, saved);
});

test('task sync preserves in-flight typing and does not claim clean before Drive references are sent', async () => {
  seed('task-flight', { note: 'Original' });
  const entered = deferred(), release = deferred();
  holdTasks = async request => { entered.resolve(request); await release.promise; };
  const syncing = sync(); await entered.promise;
  setNoteMarkdown('task-flight', 'Edited while task sync ran'); release.resolve(); await syncing;
  assert.equal(get('task-flight').note, 'Edited while task sync ran');
  assert.equal(notes.get('task-flight').text, 'Edited while task sync ran');
  assert.equal(syncState.status, 'queued'); assert.equal(syncState.pending, 1);
  await sync();
  assert.equal(syncState.status, 'ok'); assert.equal(syncState.pending, 0);
  assert.equal(records.get('task-flight').data.driveNote.fileId, get('task-flight').driveNote.fileId);
});

test('clean copies adopt external Drive changes while concurrent changes require review', async () => {
  seed('drive-adopt', { note: 'Original' }); await syncDriveNotes({ force: true });
  notes.get('drive-adopt').text = 'Edited in Drive'; await syncDriveNotes({ force: true });
  assert.equal(get('drive-adopt').note, 'Edited in Drive');
  assert.equal(noteSummary('drive-adopt').status, 'synced');
  setNoteMarkdown('drive-adopt', 'Local second edit'); notes.get('drive-adopt').text = 'Remote second edit';
  await syncDriveNotes({ force: true });
  assert.equal(noteSummary('drive-adopt').status, 'conflict'); assert.equal(noteState.status, 'attention');
  assert.equal(get('drive-adopt').note, 'Local second edit'); assert.equal(notes.get('drive-adopt').text, 'Remote second edit');
});

test('clearing the note and sources writes an empty document without losing its identity', async () => {
  seed('clear-content', { note: 'Instructions', sources: [{ id: 'source', title: 'Email', url: 'https://mail.google.com/test' }] });
  await syncDriveNotes({ force: true }); const originalId = get('clear-content').driveNote.fileId;
  mutate('Clear detail', 'clear-content', task => { task.note = ''; task.sources = []; });
  await syncDriveNotes({ force: true });
  assert.equal(notes.get('clear-content').text, ''); assert.equal(get('clear-content').driveNote.fileId, originalId);
  assert.equal(noteSummary('clear-content').status, 'synced'); assert.equal(noteState.pending, 0);
});

test('missing Drive notes preserve local content and need an explicit restore', async () => {
  seed('restore-content', { note: 'Recoverable detail' }); await syncDriveNotes({ force: true });
  const oldId = get('restore-content').driveNote.fileId; notes.get('restore-content').missing = true;
  await syncDriveNotes({ force: true });
  assert.equal(noteSummary('restore-content').status, 'missing'); assert.equal(get('restore-content').note, 'Recoverable detail');
  await restoreDriveNote('restore-content');
  assert.equal(noteSummary('restore-content').status, 'synced'); assert.notEqual(get('restore-content').driveNote.fileId, oldId);
  assert.equal(notes.get('restore-content').text, 'Recoverable detail');
});

test('a file awaiting upload on another device remains pending after its Markdown placeholder is saved', async () => {
  seed('remote-file-pending', { attachments: [{ id: 'unavailable-file', name: 'Report.pdf' }] });
  await syncDriveNotes({ force: true });
  assert.equal(noteState.status, 'queued'); assert.equal(noteState.pending, 1); assert.equal(noteState.last, null);
  assert.match(notes.get('remote-file-pending').text, /waiting to upload/);
});

test('a queued attachment shared by a promoted or repeated task uploads once and updates both links', async () => {
  const attachment = { id: 'shared-file', name: 'Instructions.txt', mimeType: 'text/plain', size: 4 };
  seed('original-file-owner', { attachments: [clone(attachment)] }); seed('new-file-owner', { attachments: [clone(attachment)] });
  await putLocalFile({ ...attachment, recordId: 'original-file-owner', blob: new Blob(['data'], { type: 'text/plain' }), uploaded: false });
  await syncDriveNotes({ force: true });
  assert.equal(calls.filter(c => c.action === 'noteAttach').length, 1);
  const first = get('original-file-owner').attachments[0], second = get('new-file-owner').attachments[0];
  assert.ok(first.fileId); assert.equal(first.fileId, second.fileId); assert.equal(noteState.pending, 0);
  mutate('Undo descriptor metadata', 'new-file-owner', task => { delete task.attachments[0].fileId; delete task.attachments[0].url; });
  await syncDriveNotes({ force: true });
  assert.equal(calls.filter(c => c.action === 'noteAttach').length, 1);
  assert.equal(get('new-file-owner').attachments[0].fileId, first.fileId);
});

test('offline and old-backend states retain edits without claiming they synced', async () => {
  seed('unavailable-backend', { note: 'Keep this edit' }); navigator.onLine = false;
  await syncDriveNotes({ force: true }); assert.equal(noteState.status, 'offline'); assert.equal(calls.length, 0); assert.equal(noteState.pending, 1);
  navigator.onLine = true; mode = 'old'; await syncDriveNotes({ force: true });
  assert.equal(noteState.status, 'setup'); assert.equal(get('unavailable-backend').note, 'Keep this edit'); assert.equal(noteState.last, null);
});

test('unavailable durable browser storage blocks attachments before adding their descriptors', async () => {
  seed('no-durable-storage');
  assert.equal(noteState.persistent, false);
  await assert.rejects(attachFile('no-durable-storage', new Blob(['example'])), /Browser storage is unavailable/);
  assert.equal(get('no-durable-storage').attachments, undefined);
});

test('undoing a note editing session retains unrelated changes received during it', () => {
  seed('undo-note', { note: 'Before', checklist: [{ id: 'step', text: 'Step', done: false }] });
  beginEdit('undo-note'); setNoteMarkdown('undo-note', 'Edited');
  mutate(null, 'undo-note', task => { task.checklist[0].done = true; task.driveNote = { enabled: true, fileId: 'new-drive-ref' }; }, { undoable: false });
  endEdit('undo-note', { fields: ['note'] }); undo();
  assert.equal(get('undo-note').note, 'Before'); assert.equal(get('undo-note').checklist[0].done, true); assert.equal(get('undo-note').driveNote.fileId, 'new-drive-ref');
});
