import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

// Use the production store and sync protocol with isolated in-memory transport.
const storage = new Map(), realTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
globalThis.location = { origin: 'https://tasks.example.test', pathname: '/' };
globalThis.setTimeout = () => 1; globalThis.clearTimeout = () => {};

const { store, get, all, create, flush, init, applyRemote, replaceAll, strip, on } = await import('../js/store.js');
const { addShoppingItem, editShoppingItem, purchaseShoppingItem, shoppingItems, shoppingItemName, renderShoppingView, initShopping } = await import('../js/shopping.js');
const { merge3 } = await import('../js/merge.js');
const { sync, syncState } = await import('../js/sync.js');
const db = await import('../js/db.js');
const views = await import('../js/views.js');
const { captureTaskContext } = await import('../js/ai-task-actions.js');
const clone = value => structuredClone(value);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
let remote, requests, revision, holdNext;

globalThis.fetch = async (url, options) => {
  const request = JSON.parse(options.body); requests.push(request);
  assert.equal(request.action, 'sync');
  if (holdNext) { const hold = holdNext; holdNext = null; await hold(request); }
  const accepted = [], conflicts = [];
  for (const change of request.changes) {
    const current = remote.get(change.id);
    if ((current?.rev || 0) !== change.baseRev) conflicts.push(clone(current));
    else {
      const row = { id: change.id, rev: ++revision, data: clone(change.data) };
      remote.set(change.id, row); accepted.push({ id: row.id, rev: row.rev });
    }
  }
  const answer = { ok: true, rev: revision, accepted, conflicts, records: [...remote.values()].filter(r => r.rev > request.since).map(clone) };
  return { text: async () => JSON.stringify(answer) };
};

beforeEach(async () => {
  await flush(); await db.wipe(); store.recs.clear(); store.undo.length = 0; store.listeners.clear(); store.onDirty = () => {};
  storage.clear(); storage.set('sync', JSON.stringify({ url: 'https://script.example.test/exec', secret: 'test-only' }));
  storage.set('prefs', JSON.stringify({ tz: 'Pacific/Auckland', autoTz: false }));
  navigator.onLine = true; remote = new Map(); requests = []; revision = 0; holdNext = null;
  Object.assign(syncState, { status: 'off', running: false, again: false, pending: 0, last: null, error: null });
});
after(async () => { await flush(); globalThis.setTimeout = realTimeout; globalThis.clearTimeout = realClearTimeout; });

function assertOpaque(record) {
  assert.equal(record.kind, 'shopping'); assert.equal(record.deleted, true);
  assert.ok(Object.keys(record).every(key => ['id', 'kind', 'deleted', 'updatedAt', '_dirty', '_baseRev'].includes(key)), JSON.stringify(record));
  assert.equal(record.history, undefined); assert.equal(record._base, undefined);
}
function seedActive(id = 'shopping-one', title = 'Milk') {
  const base = { id, kind: 'shopping', title, createdAt: 1, updatedAt: 2 };
  store.recs.set(id, { ...clone(base), _dirty: false, _baseRev: 1, _base: clone(base) });
  remote.set(id, { id, rev: 1, data: clone(base) }); revision = 1;
  return base;
}

test('shopping creation and editing stay outside task lists, AI context, history and Undo', () => {
  const item = addShoppingItem('  Milk  ');
  assert.equal(item.kind, 'shopping'); assert.equal(item.title, 'Milk');
  editShoppingItem(item.id, 'Oat milk');
  assert.equal(get(item.id).title, 'Oat milk'); assert.equal(store.undo.length, 0); assert.equal(get(item.id).history, undefined);
  assert.equal(all('task').length, 0); assert.equal(views.today('2026-12-03').day.length, 0);
  assert.equal(views.anytime('2026-12-03').length, 0); assert.equal(views.logbook().length, 0); assert.equal(views.trash().length, 0);
  const context = captureTaskContext({ route: { view: 'shopping' }, selectedIds: [item.id] });
  assert.deepEqual(context.tasks, []); assert.deepEqual(context.selectedIds, []); assert.deepEqual(context.snapshot, {});
});

test('item validation and markup preserve a usable plain list', () => {
  assert.equal(shoppingItemName(' Tea\n bags '), 'Tea  bags');
  for (const value of ['', '  ', null, 'x'.repeat(201), 'Milk\u0000']) assert.throws(() => shoppingItemName(value));
  addShoppingItem('<img src=x onerror=alert(1)>');
  const html = renderShoppingView();
  assert.ok(html.includes('&lt;img')); assert.ok(!html.includes('<img '));
  assert.ok(html.includes('1 item remaining')); assert.ok(!html.includes('data-done='));
});

test('checking removes content and cached bases without a task completion, Trash entry or Undo', async () => {
  const base = seedActive();
  Object.assign(get(base.id), { note: 'Private details', attachments: [{ name: 'Receipt' }], history: [{ what: 'Milk' }], driveNote: { fileId: 'old-note' }, _base: { ...base, note: 'Old details' } });
  const unrelated = create({ id: 'normal-task', kind: 'task', title: 'A normal task', status: 'open' }, 'New task');
  const taskUndo = store.undo[0];
  store.undo.push({ label: 'Old shopping edit', snaps: [[base.id, clone(get(base.id))]] });
  assert.equal(purchaseShoppingItem(base.id), true);
  assert.equal(get(base.id), null); assert.deepEqual(shoppingItems(), []); assertOpaque(store.recs.get(base.id));
  assert.equal(store.recs.get(base.id)._dirty, true); assert.equal(store.recs.get(base.id)._baseRev, 1);
  assert.deepEqual(store.undo, [taskUndo]); assert.equal(get(unrelated.id).status, 'open');
  assert.deepEqual(views.logbook(), []); assert.deepEqual(views.trash(), []);
  await flush(); assertOpaque((await db.loadAll()).find(r => r.id === base.id));
  assert.equal(editShoppingItem(base.id, 'Resurrected'), false); assert.equal(purchaseShoppingItem(base.id), false);
});

test('a purchase wins over stale edits from either side of a merge', () => {
  const base = { id: 'shop', kind: 'shopping', title: 'Milk', note: 'Old', updatedAt: 1 };
  const edited = { ...base, title: 'Oat milk', note: 'New details', updatedAt: 4 };
  const purchased = { id: 'shop', kind: 'shopping', deleted: true, updatedAt: 3 };
  for (const [local, server] of [[edited, purchased], [purchased, edited]]) {
    const result = merge3(base, local, server); assertOpaque(result.merged); assert.deepEqual(result.conflicts, []);
  }
  assertOpaque(merge3(purchased, edited, { ...edited, title: 'Another stale copy' }).merged);
});

test('concurrent shopping renames do not produce audit history', () => {
  const base = { id: 'shop', kind: 'shopping', title: 'Milk' };
  const { merged } = merge3(base, { ...base, title: 'Oat milk' }, { ...base, title: 'Soy milk' });
  assert.equal(merged.title, 'Oat milk'); assert.equal(merged.history, undefined);
});

test('incoming and imported stale copies cannot reopen a purchased item or retain its text', async () => {
  const base = seedActive(); purchaseShoppingItem(base.id);
  const stale = { ...base, title: 'New stale name', _baseRev: 9, _base: base, _dirty: false };
  applyRemote([stale]); assertOpaque(store.recs.get(base.id)); assert.equal(store.recs.get(base.id)._dirty, true);
  assert.equal(store.recs.get(base.id)._baseRev, 9);
  await replaceAll([stale]); assertOpaque(store.recs.get(base.id));
  assert.equal(get(base.id), null);
});

test('startup removes legacy tombstone content from memory and the local database', async () => {
  await db.putMany([{ id: 'old-shopping', kind: 'shopping', deleted: true, title: 'Old name', note: 'Old details', updatedAt: 4, _baseRev: 2, _base: { title: 'Old base' }, _dirty: false }]);
  await init(); assertOpaque(store.recs.get('old-shopping'));
  assertOpaque((await db.loadAll()).find(r => r.id === 'old-shopping'));
});

test('an offline purchase syncs only an opaque marker after reconnecting', async () => {
  const base = seedActive(); navigator.onLine = false; purchaseShoppingItem(base.id);
  await sync(); assert.equal(requests.length, 0); assert.equal(syncState.status, 'offline');
  navigator.onLine = true; await sync();
  assertOpaque(remote.get(base.id).data); assertOpaque(store.recs.get(base.id));
  assert.equal(store.recs.get(base.id)._dirty, false);
  assert.ok(requests.every(r => r.changes.every(c => c.data.title === undefined && c.data.note === undefined)));
});

test('a stale offline rename adopts a purchase made on another device', async () => {
  const base = seedActive(); editShoppingItem(base.id, 'Oat milk');
  remote.set(base.id, { id: base.id, rev: ++revision, data: { id: base.id, kind: 'shopping', deleted: true, updatedAt: 9 } });
  await sync();
  assertOpaque(store.recs.get(base.id)); assert.equal(store.recs.get(base.id)._dirty, false);
  assert.equal(shoppingItems().length, 0); assert.equal(store.undo.length, 0);
});

test('a local purchase beats a newer server rename and scrubs the conflict base', async () => {
  const base = seedActive(); purchaseShoppingItem(base.id);
  remote.set(base.id, { id: base.id, rev: ++revision, data: { ...base, title: 'Renamed on another device', updatedAt: Date.now() + 100 } });
  const observed = []; const off = on(() => observed.push(clone(store.recs.get(base.id))));
  await sync(); off();
  assertOpaque(remote.get(base.id).data); assertOpaque(store.recs.get(base.id));
  observed.forEach(assertOpaque); assert.equal(store.undo.length, 0);
  assert.equal(requests.length, 2);
});

test('ticking during an in-flight create cannot reintroduce its saved body or cached base', async () => {
  const item = addShoppingItem('Milk');
  const entered = deferred(), release = deferred();
  holdNext = async request => { entered.resolve(request); await release.promise; };
  const saving = sync(); assert.equal((await entered.promise).changes[0].data.title, 'Milk');
  purchaseShoppingItem(item.id);
  const observed = []; const off = on(() => observed.push(clone(store.recs.get(item.id))));
  release.resolve(); await saving; off();
  assertOpaque(store.recs.get(item.id)); assertOpaque(remote.get(item.id).data);
  observed.forEach(assertOpaque); assert.equal(requests.length, 2); assert.equal(store.undo.length, 0);
  assert.equal(store.recs.get(item.id)._dirty, false);
});

test('active shopping items round trip through the generic revision protocol', async () => {
  const item = addShoppingItem('Apples'); await sync();
  assert.equal(remote.get(item.id).data.kind, 'shopping'); assert.equal(remote.get(item.id).data.title, 'Apples');
  const id = 'another-device'; remote.set(id, { id, rev: ++revision, data: { id, kind: 'shopping', title: 'Bread', createdAt: 1, updatedAt: 2 } });
  await sync(); assert.equal(get(id).title, 'Bread'); assert.equal(shoppingItems().length, 2);
  assert.equal(store.undo.length, 0); assert.ok(shoppingItems().every(r => strip(r).history === undefined));
});

test('Enter and focusout save a rename without a native change event, while Escape cancels', t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousListener = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else delete globalThis.document;
    if (previousListener) Object.defineProperty(globalThis, 'addEventListener', previousListener); else delete globalThis.addEventListener;
  });
  const handlers = new Map(), errorElement = { textContent: '' };
  const emit = (type, event) => handlers.get(type)?.forEach(handler => handler(event));
  globalThis.document = {
    addEventListener(type, handler) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(handler); },
    querySelector(selector) { return selector === '[data-shopping-css]' ? {} : selector === '[data-shopping-error]' ? errorElement : null; }
  };
  globalThis.addEventListener = () => {};
  initShopping();
  const item = seedActive('rename-item', 'Bananas');
  const input = {
    dataset: { shoppingTitle: item.id }, value: 'Bananas — one bunch',
    matches(selector) { return selector === '[data-shopping-title]'; },
    blur() { emit('focusout', { target: this }); }
  };
  const key = value => emit('keydown', { target: input, key: value, isComposing: false, preventDefault() {} });
  key('Enter');
  assert.equal(get(item.id).title, 'Bananas — one bunch'); assert.equal(get(item.id)._dirty, true);
  assert.ok(renderShoppingView().includes('aria-label="Item name: Bananas — one bunch"'));
  get(item.id)._dirty = false; input.value = 'Bananas — two bunches';
  emit('focusout', { target: input });
  assert.equal(get(item.id).title, 'Bananas — two bunches'); assert.equal(get(item.id)._dirty, true);
  get(item.id)._dirty = false; input.value = 'Cancelled rename'; key('Escape');
  assert.equal(get(item.id).title, 'Bananas — two bunches'); assert.equal(input.value, 'Bananas — two bunches');
  assert.equal(get(item.id)._dirty, false); assert.equal(store.undo.length, 0); assert.equal(get(item.id).history, undefined);
  input.value = '   '; key('Enter');
  assert.equal(get(item.id).title, 'Bananas — two bunches'); assert.equal(input.value, 'Bananas — two bunches');
  assert.equal(errorElement.textContent, 'Enter an item to buy.'); assert.equal(get(item.id)._dirty, false);
});
