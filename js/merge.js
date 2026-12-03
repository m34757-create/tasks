// Three-way merge used when the server copy changed since this device last synced.
// base = last server copy this device saw; local = this device's copy; server = current server copy.
// Nothing is thrown away: overlapping note edits are kept side by side and logged.
import { deepEqual, clone } from './util.js';
const META = new Set(['_dirty', '_baseRev', '_base', 'rev', 'updatedAt', 'createdAt', 'seed']);
// Shopping purchases are final removals, not completed tasks. A tombstone keeps
// only the fields needed to propagate that removal, never a cached item body.
export function shoppingTombstone(record) {
  const out = { id: record.id, kind: 'shopping', deleted: true, updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now() };
  if (record._baseRev !== undefined) out._baseRev = record._baseRev;
  if (record._dirty !== undefined) out._dirty = record._dirty;
  return out;
}
export function merge3(base, local, server, { now = Date.now(), device = 'this device' } = {}) {
  if ([base, local, server].some(record => record?.kind === 'shopping') && [base, local, server].some(record => record?.deleted)) {
    // A purchase wins over an offline rename on either device. Do not run the
    // text-preserving task merger, which would put removed content in history.
    const updatedAt = Math.max(0, ...[base, local, server].map(record => Number(record?.updatedAt) || 0));
    return { merged: shoppingTombstone({ id: server.id || local.id || base?.id, updatedAt }), conflicts: [] };
  }
  base = base || {}; const out = clone(server); const conflicts = [];
  const keys = new Set([...Object.keys(local), ...Object.keys(server)]);
  for (const k of keys) {
    if (META.has(k)) continue;
    const b = base[k], l = local[k], s = server[k];
    if (deepEqual(l, s) || deepEqual(l, b)) continue;          // no local change, or same as server
    if (deepEqual(s, b)) { out[k] = clone(l); continue; }        // only local changed
    // both changed differently
    if (k === 'note') { out.note = mergeText(b || '', l || '', s || '', device, now); conflicts.push('note'); }
    else if (k === 'checklist') out.checklist = mergeList(b || [], l || [], s || []);
    else if (k === 'sources' || k === 'attachments') out[k] = mergeList(b || [], l || [], s || []);
    else if (k === 'history') out.history = unionById(l || [], s || []).sort((x, y) => x.t - y.t).slice(-100);
    else { out[k] = clone(l); conflicts.push(k); }              // last writer (this device) wins, logged
  }
  if (out.kind === 'shopping') delete out.history;
  else if (conflicts.length) {
    out.history = [...(out.history || []), { id: 'h' + now.toString(36) + Math.random().toString(36).slice(2, 6), t: now, who: 'sync', what: `Merged edits from two devices (${conflicts.join(', ')})` }].slice(-100);
  }
  return { merged: out, conflicts };
}
function mergeText(b, l, s, device, now) {
  // Line-level merge when changes don't overlap; otherwise keep both versions.
  const B = b.split('\n'), L = l.split('\n'), S = s.split('\n');
  if (l.startsWith(b) && s.startsWith(b)) return s + l.slice(b.length);         // both appended
  if (B.length === L.length && B.length === S.length) {
    const out = []; for (let i = 0; i < B.length; i++) {
      if (L[i] === B[i]) out.push(S[i]); else if (S[i] === B[i] || S[i] === L[i]) out.push(L[i]); else return both();
    } return out.join('\n');
  }
  return both();
  function both() { const when = new Date(now).toISOString().slice(0, 16).replace('T', ' '); return `${s}\n\n⚠️ Conflicting edit kept from ${device} (${when} UTC):\n${l}`; }
}
function unionById(a, b) { const m = new Map(); for (const x of [...b, ...a]) m.set(x.id, x); return [...m.values()]; }
function mergeList(base, local, server) {
  const bm = new Map(base.map(x => [x.id, x])), lm = new Map(local.map(x => [x.id, x])), sm = new Map(server.map(x => [x.id, x]));
  const out = [];
  for (const s of server) {
    const l = lm.get(s.id), b = bm.get(s.id);
    if (!l) { if (b && deepEqual(b, s)) continue; out.push(s); continue; } // deleted locally (unchanged on server) -> drop
    out.push(deepEqual(l, b) ? s : b && !deepEqual(s, b) ? merge3(b, l, s).merged : l);
  }
  // Preserve a local edit if another device removed that item while it was
  // being edited. An unchanged item can follow the remote deletion.
  for (const l of local) if (!sm.has(l.id) && (!bm.has(l.id) || !deepEqual(l, bm.get(l.id)))) { const idx = local.indexOf(l); out.splice(Math.min(idx, out.length), 0, l); }
  return out;
}
