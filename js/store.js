// In-memory store backed by IndexedDB. Every user-visible change goes through mutate(),
// which records history, an undo snapshot, marks records dirty for sync and persists.
import * as db from './db.js';
import { uid, clone, deepEqual } from './util.js';
import { shoppingTombstone } from './merge.js';
export const store = { recs: new Map(), listeners: new Set(), undo: [], device: 'this device', onDirty: () => {} };
const strip = (r) => { const o = { ...r }; delete o._dirty; delete o._baseRev; delete o._base; return o; };
export { strip };
function guardShoppingDeletion(record, previous = null) {
  if (record.kind === 'shopping' && record.deleted) {
    const marker = shoppingTombstone(record);
    if (!deepEqual(strip(marker), strip(record))) marker._dirty = true;
    return marker;
  }
  if (previous?.kind === 'shopping' && previous.deleted) {
    // Even a stale remote/imported active copy cannot reopen a purchased item.
    // Re-send the marker against the received revision without retaining its text.
    return shoppingTombstone({ ...record, updatedAt: Math.max(record.updatedAt || 0, previous.updatedAt || 0), _dirty: true });
  }
  return record;
}
export async function init() {
  const repaired = [];
  for (const record of await db.loadAll()) {
    const safe = guardShoppingDeletion(record); store.recs.set(safe.id, safe);
    if (!deepEqual(record, safe)) repaired.push(safe);
  }
  if (repaired.length) await db.putMany(repaired);
}
export const get = (id) => { const r = store.recs.get(id); return r && !r.deleted ? r : null; };
export const all = (kind) => [...store.recs.values()].filter(r => !r.deleted && (!kind || r.kind === kind));
export function on(fn) { store.listeners.add(fn); return () => store.listeners.delete(fn); }
let notifyQueued = false;
export function notify() { if (notifyQueued) return; notifyQueued = true; queueMicrotask(() => { notifyQueued = false; store.listeners.forEach(f => f()); }); }
const pending = new Set(); let flushT = null;
function persist(ids) { ids.forEach(i => pending.add(i)); clearTimeout(flushT); flushT = setTimeout(flush, 150); }
export async function flush() { const ids = [...pending]; pending.clear(); const recs = ids.map(i => store.recs.get(i)).filter(Boolean); if (recs.length) await db.putMany(recs); }
function addHistory(r, what, who) {
  if (!what || r.kind !== 'task') return;
  r.history = [...(r.history || []), { id: uid('h'), t: Date.now(), who: who || 'you', what, device: store.device }].slice(-100);
}
/** mutate(label, ids, fn, opts) — fn receives the live records (created on demand when opts.create) */
export function mutate(label, ids, fn, { who = 'you', history = label, silent = false, undoable = true } = {}) {
  ids = [].concat(ids);
  const snaps = ids.map(id => [id, clone(store.recs.get(id) || null)]);
  const recs = ids.map(id => store.recs.get(id));
  fn(...recs);
  const now = Date.now(); const changed = [];
  ids.forEach((id, i) => {
    const r = store.recs.get(id); if (!r) return;
    const before = snaps[i][1];
    if (before && deepEqual(strip({ ...before, updatedAt: 0, history: 0 }), strip({ ...r, updatedAt: 0, history: 0 }))) return;
    r.updatedAt = now; r._dirty = true; addHistory(r, typeof history === 'function' ? history(r) : history, who); changed.push(id);
  });
  if (!changed.length) return false;
  if (undoable && label) { store.undo.push({ label, snaps: snaps.filter(([id]) => changed.includes(id)) }); if (store.undo.length > 50) store.undo.shift(); }
  persist(changed); if (!silent) notify(); store.onDirty();
  return true;
}
export function create(rec, label, opts = {}) {
  const now = Date.now();
  const r = { id: rec.id || uid(rec.kind === 'task' ? 't' : rec.kind[0]), createdAt: now, updatedAt: now, ...rec };
  store.recs.set(r.id, r);
  const snap = { label, snaps: [[r.id, null]] };
  r._dirty = true; r._baseRev = r._baseRev || 0;
  addHistory(r, opts.history || 'Created', opts.who);
  if (opts.undoable !== false && label) store.undo.push(snap);
  persist([r.id]); notify(); store.onDirty();
  return r;
}
export function undo() {
  const u = store.undo.pop(); if (!u) return null;
  for (const [id, snap] of u.snaps) {
    const cur = store.recs.get(id); if (!cur) continue;
    const keep = { _baseRev: cur._baseRev, _base: cur._base };
    if (snap === null) { store.recs.set(id, { ...cur, deleted: true, _dirty: true, updatedAt: Date.now(), ...keep }); }
    else { const h = cur.history; store.recs.set(id, { ...clone(snap), ...keep, history: h, _dirty: true, updatedAt: Date.now() }); addHistory(store.recs.get(id), `Undo: ${u.label}`, 'you'); }
  }
  persist(u.snaps.map(s => s[0])); notify(); store.onDirty();
  return u.label;
}
/** Apply records from sync without marking them dirty. */
export function applyRemote(recs) { recs.forEach(r => store.recs.set(r.id, guardShoppingDeletion(r, store.recs.get(r.id)))); persist(recs.map(r => r.id)); notify(); }
export async function replaceAll(recs) { const guarded = recs.map(r => guardShoppingDeletion(r, store.recs.get(r.id))); store.recs.clear(); guarded.forEach(r => store.recs.set(r.id, r)); await db.putMany(guarded); notify(); }
// Typing in a title or note is coalesced into one undo step and one history entry per editing session.
const editSnaps = new Map();
export function beginEdit(id) { if (!editSnaps.has(id) && store.recs.get(id)) editSnaps.set(id, clone(store.recs.get(id))); }
export function endEdit(id, { fields = ['title', 'note'] } = {}) {
  const snap = editSnaps.get(id); editSnaps.delete(id); const r = store.recs.get(id); if (!snap || !r) return;
  const ch = fields.filter(f => !deepEqual(snap[f], r[f])); if (!ch.length) return;
  // Keep unrelated changes received while a text editor was focused, including
  // a newly synced Drive link or a checklist tick from another device.
  const restore = clone(r); for (const field of ch) { if (snap[field] === undefined) delete restore[field]; else restore[field] = clone(snap[field]); }
  store.undo.push({ label: `Edit ${ch.join(' and ')}`, snaps: [[id, restore]] });
  addHistory(r, `Edited ${ch.join(' and ')}`); r._dirty = true; persist([id]); store.onDirty();
}
