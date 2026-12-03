import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

// The production DB deliberately falls back to memory without IndexedDB.
// Keep these tests isolated from browser storage, sync and AI services.
const local = new Map();
globalThis.localStorage = {
  getItem: key => local.get(key) ?? null,
  setItem: (key, value) => local.set(key, String(value)),
  removeItem: key => local.delete(key),
  clear: () => local.clear(),
};

const { store, get, all, undo, flush } = await import('../js/store.js');
const { captureTaskContext, validateTaskPlan, applyTaskPlan, canUndoTaskPlan } = await import('../js/ai-task-actions.js');
const realNow = Date.now;
const instant = Date.parse('2026-12-03T12:30:00Z'); // Already 4 December in New Zealand.

function task(id, title, extra = {}) {
  return {
    id, kind: 'task', title, note: '', status: 'open',
    container: { type: 'inbox' }, start: { kind: 'none' }, deadline: null,
    tags: [], checklist: [], sources: [], history: [], order: 1, todayOrder: 1,
    createdAt: instant - 2000, updatedAt: instant - 1000,
    _baseRev: 7, _dirty: false, ...extra,
  };
}

function seed(...records) {
  for (const record of records) store.recs.set(record.id, structuredClone(record));
}

function plan(actions, extra = {}) {
  return validateTaskPlan({ reply: '', clarification: false, actions, ...extra }, captureTaskContext({ route: { view: 'today', id: null }, selectedIds: [] }));
}

beforeEach(async () => {
  await flush();
  store.recs.clear();
  store.undo.length = 0;
  store.listeners.clear();
  store.onDirty = () => {};
  local.clear();
  localStorage.setItem('prefs', JSON.stringify({ tz: 'Pacific/Auckland', autoTz: false }));
  Date.now = () => instant;
});

after(async () => {
  await flush();
  Date.now = realNow;
});

test('context uses the app timezone and creating a task schedules that local calendar date', () => {
  const context = captureTaskContext({ route: { view: 'today' }, selectedIds: [] });
  assert.match(JSON.stringify(context), /2026-12-04/);
  const result = applyTaskPlan(plan([{ type: 'create', fields: { title: 'Meditation', startDate: '2026-12-04' } }]));
  assert.equal(result.changedCount, 1);
  assert.equal(result.results.length, 1);
  const created = get(result.results[0].id);
  assert.equal(created.title, 'Meditation');
  assert.deepEqual(created.start, { kind: 'date', date: '2026-12-04' });
  assert.equal(created.status, 'open');
  assert.equal(created._dirty, true);
  assert.ok(created.history.length > 0);
});

test('editing changes requested fields and preserves checklist, sources, repeat and sync metadata', () => {
  const original = task('t1', 'Meditation', {
    note: 'Original note',
    checklist: [{ id: 'c1', text: 'Quiet room', done: true }],
    sources: [{ id: 's1', title: 'Existing reference', url: 'https://example.org/' }],
    repeat: { mode: 'after', freq: 'day', interval: 1, series: 'meditation' },
    reminder: { date: '2026-12-04', time: '20:00', at: instant + 1000 },
  });
  seed(original);
  const result = applyTaskPlan(plan([{ type: 'update', id: 't1', fields: { title: 'Evening meditation', note: 'Ten quiet minutes', deadline: '2026-12-06', tags: ['Health'] } }]));
  const edited = get('t1');
  assert.equal(result.changedCount, 1);
  assert.equal(edited.title, 'Evening meditation');
  assert.equal(edited.note, 'Ten quiet minutes');
  assert.equal(edited.deadline, '2026-12-06');
  assert.deepEqual(edited.tags, ['Health']);
  assert.deepEqual(edited.checklist, original.checklist);
  assert.deepEqual(edited.sources, original.sources);
  assert.deepEqual(edited.repeat, original.repeat);
  assert.deepEqual(edited.reminder, original.reminder);
  assert.equal(edited._baseRev, 7);
  assert.ok(edited.history.length > 0);
  undo();
  assert.equal(get('t1').title, original.title);
  assert.equal(get('t1').note, original.note);
  assert.deepEqual(get('t1').tags, []);
});

test('removal moves a task to Trash and one Undo restores it', () => {
  seed(task('t1', 'Obsolete task'));
  const result = applyTaskPlan(plan([{ type: 'trash', id: 't1' }]));
  assert.equal(result.changedCount, 1);
  assert.equal(get('t1').trashedAt, instant);
  assert.notEqual(get('t1').deleted, true);
  assert.equal(store.undo.length, 1);
  undo();
  assert.ok(get('t1'));
  assert.ok(!get('t1').trashedAt);
  assert.equal(get('t1').status, 'open');
});

test('completing a repeating task creates one next occurrence and Undo removes that occurrence', () => {
  seed(task('t1', 'Daily meditation', {
    start: { kind: 'date', date: '2026-12-04' },
    repeat: { mode: 'after', freq: 'day', interval: 1, series: 'daily-meditation' },
    checklist: [{ id: 'c1', text: 'Breathe slowly', done: true }],
  }));
  const result = applyTaskPlan(plan([{ type: 'complete', id: 't1' }]));
  assert.equal(get('t1').status, 'completed');
  const next = all('task').filter(t => t.id !== 't1');
  assert.equal(next.length, 1);
  assert.deepEqual(next[0].start, { kind: 'date', date: '2026-12-05' });
  assert.equal(next[0].checklist[0].done, false);
  assert.equal(store.undo.length, 1);
  assert.ok(result.undoEntry);
  undo();
  assert.equal(get('t1').status, 'open');
  assert.equal(get(next[0].id), null);
});

test('the whole plan is rejected before any writes when a later action has an invalid date', () => {
  seed(task('t1', 'Known task'));
  const before = JSON.stringify([...store.recs]);
  assert.throws(() => {
    const p = plan([
      { type: 'create', fields: { title: 'Must not be added' } },
      { type: 'update', id: 't1', fields: { deadline: '2026-02-30' } },
    ]);
    applyTaskPlan(p);
  });
  assert.equal(JSON.stringify([...store.recs]), before);
  assert.equal(store.undo.length, 0);
});

test('a plan is rejected if a target changes while the AI is responding', () => {
  seed(task('t1', 'Original task'));
  const p = plan([{ type: 'update', id: 't1', fields: { title: 'AI replacement' } }]);
  get('t1').title = 'Newer edit from another device';
  get('t1').updatedAt = instant + 100;
  assert.throws(() => applyTaskPlan(p));
  assert.equal(get('t1').title, 'Newer edit from another device');
  assert.equal(store.undo.length, 0);
});

test('AI cannot mutate an unknown task or mutate a project using task operations', () => {
  seed({ id: 'p1', kind: 'project', title: 'Career', status: 'open', start: { kind: 'anytime' }, updatedAt: instant });
  assert.throws(() => plan([{ type: 'trash', id: 'hallucinated-id' }]));
  assert.throws(() => plan([{ type: 'trash', id: 'p1' }]));
  assert.ok(!get('p1').trashedAt);
});

test('duplicate creates in one command cannot produce duplicate tasks', () => {
  assert.throws(() => {
    const p = plan([
      { type: 'create', fields: { title: 'Meditation', startDate: '2026-12-04' } },
      { type: 'create', fields: { title: 'Meditation', startDate: '2026-12-04' } },
    ]);
    applyTaskPlan(p);
  });
  assert.equal(all('task').length, 0);
});

test('an existing matching task prevents an accidental duplicate create', () => {
  seed(task('t1', 'Meditation', { start: { kind: 'date', date: '2026-12-04' } }));
  assert.throws(() => {
    const p = plan([{ type: 'create', fields: { title: 'Meditation', startDate: '2026-12-04' } }]);
    applyTaskPlan(p);
  });
  assert.equal(all('task').length, 1);
});

test('a multi-action command creates one undo entry that reverses every change', () => {
  seed(task('t1', 'Review CV'), task('t2', 'Old task'));
  const result = applyTaskPlan(plan([
    { type: 'update', id: 't1', fields: { startDate: '2026-12-05', note: 'Ready to review' } },
    { type: 'trash', id: 't2' },
    { type: 'create', fields: { title: 'Meditation', startDate: '2026-12-04' } },
  ]));
  assert.equal(result.changedCount, 3);
  assert.equal(store.undo.length, 1);
  const created = all('task').find(t => !['t1', 't2'].includes(t.id));
  assert.ok(created);
  undo();
  assert.deepEqual(get('t1').start, { kind: 'none' });
  assert.equal(get('t1').note, '');
  assert.ok(!get('t2').trashedAt);
  assert.equal(get(created.id), null);
});

test('moving a task uses Inbox semantics and can be undone', () => {
  seed(
    { id: 'p1', kind: 'project', title: 'Career', status: 'open', start: { kind: 'anytime' }, updatedAt: instant },
    task('t1', 'Review CV', { container: { type: 'project', id: 'p1' }, headingId: 'h1', parentId: 'parent' }),
  );
  applyTaskPlan(plan([{ type: 'update', id: 't1', fields: { containerId: null } }]));
  assert.deepEqual(get('t1').container, { type: 'inbox' });
  assert.ok(!get('t1').headingId);
  assert.ok(!get('t1').parentId);
  undo();
  assert.deepEqual(get('t1').container, { type: 'project', id: 'p1' });
  assert.equal(get('t1').parentId, 'parent');
});

test('plain answers and clarification never write tasks', () => {
  seed(task('t1', 'Meditation'));
  const before = JSON.stringify([...store.recs]);
  const result = applyTaskPlan(plan([], { reply: 'Which task do you mean?', clarification: true }));
  assert.equal(result.changedCount, 0);
  assert.deepEqual(result.results, []);
  assert.equal(JSON.stringify([...store.recs]), before);
  assert.equal(store.undo.length, 0);
});

test('model output cannot replace protected record fields', () => {
  seed(task('t1', 'Meditation'));
  for (const field of ['id', 'kind', '_baseRev', 'deleted', 'history', 'repeat']) {
    assert.throws(() => plan([{ type: 'update', id: 't1', fields: { [field]: 'untrusted' } }]), field);
  }
  assert.equal(get('t1')._baseRev, 7);
  assert.equal(get('t1').kind, 'task');
});

test('a plan cannot be applied twice to create duplicate tasks', () => {
  const p = plan([{ type: 'create', fields: { title: 'Meditation' } }]);
  applyTaskPlan(p);
  assert.throws(() => applyTaskPlan(p));
  assert.equal(all('task').length, 1);
});

test('exact-time reminders are computed in the configured timezone', () => {
  seed(task('t1', 'Meditation'));
  applyTaskPlan(plan([{ type: 'update', id: 't1', fields: { reminder: { date: '2026-12-04', time: '20:15' } } }]));
  assert.equal(get('t1').reminder.date, '2026-12-04');
  assert.equal(get('t1').reminder.time, '20:15');
  assert.equal(get('t1').reminder.at, Date.parse('2026-12-04T07:15:00Z'));
});

test('grouped undo remains valid when the prior undo history is at its capacity', () => {
  seed(task('t1', 'Task one'), task('t2', 'Task two'));
  for (let i = 0; i < 50; i++) store.undo.push({ label: `Previous ${i}`, snaps: [] });
  applyTaskPlan(plan([
    { type: 'update', id: 't1', fields: { title: 'Edited one' } },
    { type: 'update', id: 't2', fields: { title: 'Edited two' } },
  ]));
  assert.ok(store.undo.some(entry => entry.label === 'Previous 49'));
  undo();
  assert.equal(get('t1').title, 'Task one');
  assert.equal(get('t2').title, 'Task two');
});

test('Undo reverses early tasks even when a command produces more than 50 internal field mutations', () => {
  const tasks = Array.from({ length: 20 }, (_, i) => task(`t${i}`, `Task ${i}`));
  seed(...tasks);
  applyTaskPlan(plan(tasks.map(t => ({
    type: 'update', id: t.id,
    fields: { title: `Edited ${t.title}`, deadline: '2026-12-10', tags: ['Updated'] },
  }))));
  assert.equal(store.undo.length, 1);
  undo();
  for (const original of tasks) {
    assert.equal(get(original.id).title, original.title, `${original.id} title`);
    assert.equal(get(original.id).deadline, null, `${original.id} deadline`);
    assert.deepEqual(get(original.id).tags, [], `${original.id} tags`);
  }
});

test('AI Undo survives a sync acknowledgement but refuses to overwrite a later edit', () => {
  seed(task('t1', 'Meditation'));
  const { undoEntry } = applyTaskPlan(plan([{ type: 'update', id: 't1', fields: { title: 'Evening meditation' } }]));
  assert.equal(canUndoTaskPlan(undoEntry), true);
  get('t1')._baseRev = 8;
  get('t1')._dirty = false;
  get('t1')._base = { id: 't1', title: 'Evening meditation' };
  assert.equal(canUndoTaskPlan(undoEntry), true);
  get('t1').note = 'A later edit from the other device';
  assert.equal(canUndoTaskPlan(undoEntry), false);
});

test('successive AI Undo restores an earlier command after a later command is undone', () => {
  const added = applyTaskPlan(plan([{ type: 'create', fields: { title: 'Meditation' } }]));
  const id = added.results[0].id;
  const rescheduled = applyTaskPlan(plan([{ type: 'update', id, fields: { startDate: '2026-12-05' } }]));
  assert.equal(canUndoTaskPlan(added.undoEntry), false);
  assert.equal(canUndoTaskPlan(rescheduled.undoEntry), true);
  undo();
  assert.deepEqual(get(id).start, { kind: 'none' });
  assert.equal(canUndoTaskPlan(added.undoEntry), true);
  undo();
  assert.equal(get(id), null);
});
