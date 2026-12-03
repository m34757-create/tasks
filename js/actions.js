// Task operations. All writes go through store.mutate/create so they get history, undo and sync.
import { store, get, all, mutate, create, notify } from './store.js';
import { uid } from './util.js';
import { todayStr, zonedToUtc, addDays, daysBetween } from './tz.js';
import { nextStart } from './repeat.js';
import { prefs } from './state.js';
import { checklistDone } from './views.js';
import { formatClockTime } from './task-title.js';
export const today = () => todayStr(prefs().tz);
const maxOrder = (k, filter) => Math.max(0, ...all('task').filter(filter || (() => true)).map(t => t[k] || 0));
export function newTask(fields = {}, label = 'New task') {
  const t = { kind: 'task', title: '', note: '', status: 'open', container: { type: 'inbox' }, start: { kind: 'none' }, deadline: null, evening: false, tags: [], checklist: [], sources: [], history: [], order: maxOrder('order') + 1, todayOrder: maxOrder('todayOrder') + 1, ...fields };
  if (t.container.type !== 'inbox' && t.start.kind === 'none') t.start = { kind: 'anytime' };
  return create(t, label);
}
export function newProject(fields = {}) { return create({ kind: 'project', title: 'New project', note: '', status: 'open', areaId: null, deadline: null, start: { kind: 'anytime' }, headings: [], order: Math.max(0, ...all('project').map(p => p.order || 0)) + 1, ...fields }, 'New project'); }
export function newArea(fields = {}) { return create({ kind: 'area', title: 'New area', note: '', sources: [], order: Math.max(0, ...all('area').map(p => p.order || 0)) + 1, ...fields }, 'New area'); }
export function setTitle(id, title) { mutate(null, id, t => { t.title = title; }, { history: null, silent: true, undoable: false }); }
export function setNote(id, note) { mutate(null, id, t => { t.note = note; }, { history: null, silent: true, undoable: false }); }
export function setStart(ids, start, { evening = false } = {}) {
  ids = [].concat(ids); const day = today();
  const label = start.kind === 'date' ? (start.date === day ? (evening ? 'This Evening' : 'Today') : `Start ${start.date}`) : start.kind === 'someday' ? 'Someday' : start.kind === 'anytime' ? 'Anytime' : 'Clear start';
  return mutate(label, ids, (...ts) => ts.forEach(t => {
    t.start = start.kind === 'none' && t.container?.type !== 'inbox' ? { kind: 'anytime' } : { ...start };
    t.evening = start.kind === 'date' && start.date === day ? !!evening : false;
    if (start.kind === 'date' && start.date === day) t.todayOrder = maxOrder('todayOrder') + 1;
    if (t.repeat && start.kind === 'date' && t.repeat.mode === 'fixed' && !t.occurrence) t.occurrence = start.date;
  }), { history: label });
}
export function setDeadline(ids, date) { ids = [].concat(ids); return mutate(date ? `Deadline ${date}` : 'Remove deadline', ids, (...ts) => ts.forEach(t => { t.deadline = date || null; })); }
export function setReminder(id, rem) {
  return mutate(rem ? `Reminder ${rem.date} ${formatClockTime(rem.time)}` : 'Remove reminder', id, t => { t.reminder = rem ? computeReminder(rem) : null; });
}
export function computeReminder(rem) {
  const tz = rem.mode === 'anchored' ? rem.tz : prefs().tz;
  return { ...rem, tz: rem.mode === 'anchored' ? rem.tz : undefined, at: zonedToUtc(rem.date, rem.time, tz), emailed: rem.emailed };
}
export function recomputeFloatingReminders() {
  const ids = all('task').filter(t => t.status === 'open' && t.reminder && t.reminder.mode !== 'anchored').map(t => t.id);
  if (!ids.length) return;
  mutate(null, ids, (...ts) => ts.forEach(t => { const n = computeReminder(t.reminder); if (n.at !== t.reminder.at) t.reminder = { ...n, emailed: undefined }; }), { history: null, undoable: false });
}
export function moveTo(ids, container, headingId = null) {
  ids = [].concat(ids); const name = container.type === 'inbox' ? 'Anytime' : get(container.id)?.title || '';
  let o = maxOrder('order') + 1;
  return mutate(`Move to ${name}`, ids, (...ts) => ts.forEach(t => {
    t.container = { ...container }; t.headingId = headingId || null; t.order = o++;
    if (container.type !== 'inbox' && t.start?.kind === 'none') t.start = { kind: 'anytime' };
    if (t.parentId && container.type === 'inbox') t.parentId = null;
  }));
}
export function setTags(id, tags) { return mutate('Tags', id, t => { t.tags = tags; }); }
export function complete(ids, status = 'completed') {
  ids = [].concat(ids).filter(id => get(id)); const day = today(); const created = [];
  const label = status === 'completed' ? (ids.length > 1 ? `Complete ${ids.length} tasks` : 'Complete') : 'Cancel';
  // Next copies of repeating tasks are created in the same undo step.
  const nexts = [];
  for (const id of ids) {
    const t = get(id); if (!t || t.status !== 'open' || !t.repeat) continue;
    const series = t.repeat.series || (t.repeat.series = uid('s'));
    const ns = nextStart(t.repeat, { occurrence: t.occurrence || t.start?.date || day, completedOn: day, today: day });
    if (!ns) continue;
    // Deterministic ID: completing the same copy on two devices produces ONE next copy.
    const nid = `r_${series}_${ns.replace(/-/g, '')}`;
    if (get(nid)) continue;
    const off = t.deadline && t.start?.kind === 'date' ? daysBetween(t.start.date, t.deadline) : null;
    nexts.push({ id: nid, kind: 'task', title: t.title, note: t.note, status: 'open', container: t.container, headingId: t.headingId || null, start: { kind: 'date', date: ns }, occurrence: t.repeat.mode === 'fixed' ? ns : undefined, deadline: off != null ? addDays(ns, off) : null, evening: false, tags: [...(t.tags || [])], checklist: (t.checklist || []).map(({ promotedTo, driveNote, ...c }) => ({ ...c, id: uid('c'), done: false })), sources: t.sources || [], attachments: (t.attachments || []).map(file => ({ ...file })), repeat: { ...t.repeat, series }, reminder: t.reminder ? computeReminder({ ...t.reminder, date: addDays(t.reminder.date, daysBetween(t.start?.date || day, ns)), emailed: undefined }) : null, history: [], order: t.order, todayOrder: t.todayOrder, createdAt: Date.now(), updatedAt: Date.now(), _dirty: true, _baseRev: 0 });
  }
  const allIds = [...ids, ...nexts.map(n => n.id)];
  nexts.forEach(n => { const old = store.recs.get(n.id); store.recs.set(n.id, { ...n, deleted: true, _baseRev: old?._baseRev || 0, _base: old?._base }); created.push(n.id); }); // placeholder so undo can remove it
  mutate(label, allIds, (...rs) => rs.forEach(r => {
    if (created.includes(r.id)) { const n = nexts.find(x => x.id === r.id); const keep = { _baseRev: r._baseRev, _base: r._base }; Object.assign(r, n, keep); delete r.deleted; r.history = [{ id: uid('h'), t: Date.now(), who: 'repeat', what: `Next copy of a repeating task (${n.start.date})` }]; return; }
    r.status = status; r.completedAt = Date.now();
  }), { history: (r) => created.includes(r.id) ? null : status === 'completed' ? 'Completed' : 'Cancelled' });
  return nexts.length;
}
export function reopen(ids) { ids = [].concat(ids); return mutate('Reopen', ids, (...ts) => ts.forEach(t => { t.status = 'open'; t.completedAt = null; })); }
export function trashItems(ids) {
  ids = [].concat(ids); const extra = [];
  for (const id of ids) { const r = get(id); if (r?.kind === 'project') extra.push(...all('task').filter(t => t.container?.id === id && !t.trashedAt).map(t => t.id)); if (r?.kind === 'area') extra.push(...all('project').filter(p => p.areaId === id && !p.trashedAt).map(p => p.id)); }
  const now = Date.now();
  return mutate(ids.length > 1 ? `Delete ${ids.length} items` : 'Delete', [...new Set([...ids, ...extra])], (...rs) => rs.forEach(r => { r.trashedAt = now; r.trashedWith = ids.includes(r.id) ? null : ids[0]; }), { history: 'Moved to Trash' });
}
export function restore(ids) {
  ids = [].concat(ids); const extra = all().filter(r => r.trashedAt && ids.includes(r.trashedWith)).map(r => r.id);
  return mutate('Restore', [...ids, ...extra], (...rs) => rs.forEach(r => {
    r.trashedAt = null; r.trashedWith = null;
    if (r.kind === 'task' && (r.container?.type === 'project' || r.container?.type === 'area')) { const p = get(r.container.id); if (!p || (p.trashedAt && !ids.includes(p.id))) r.container = { type: 'inbox' }; }
  }), { history: 'Restored from Trash' });
}
export function purge(ids) { ids = [].concat(ids); return mutate('Delete permanently', ids, (...rs) => rs.forEach(r => { for (const k of Object.keys(r)) if (!['id', 'kind', 'createdAt', 'updatedAt'].includes(k)) delete r[k]; r.deleted = true; }), { undoable: false, history: null }); }
export function emptyTrash() { const ids = all().filter(r => r.trashedAt).map(r => r.id); if (ids.length) purge(ids); return ids.length; }
export function autoPurge() { const cut = Date.now() - 30 * 864e5; const ids = all().filter(r => r.trashedAt && r.trashedAt < cut).map(r => r.id); if (ids.length) purge(ids); }
// checklist
export function addCheck(id, text, extra = {}, label = 'Add step') { const item = { id: uid('c'), text, done: false, ...extra }; mutate(label, id, t => { t.checklist = [...(t.checklist || []), item]; }, { history: extra.by === 'ai' ? `Added step from AI (accepted): “${text}”` : `Added step “${text}”` }); return item; }
export function toggleCheck(id, cid) {
  const c = get(id)?.checklist?.find(x => x.id === cid);
  if (!c) return false;
  const linked = c.promotedTo ? get(c.promotedTo) : null;
  if (linked?.kind === 'task' && !linked.trashedAt) return checklistDone(c) ? reopen(linked.id) : complete(linked.id);
  return mutate('Tick step', id, t => { t.checklist = t.checklist.map(c => c.id === cid ? { ...c, done: !c.done } : c); }, { history: (t) => { const c = t.checklist.find(x => x.id === cid); return `${c.done ? 'Ticked' : 'Unticked'} “${c.text}”`; } });
}
export function editCheck(id, cid, text) { return mutate('Edit step', id, t => { t.checklist = t.checklist.map(c => c.id === cid ? { ...c, text } : c); }, { history: 'Edited a step' }); }
export function removeCheck(id, cid) { return mutate('Remove step', id, t => { t.checklist = t.checklist.filter(c => c.id !== cid); }); }
export function promoteCheck(id, cid) {
  const t = get(id); const c = t?.checklist?.find(x => x.id === cid); if (!c) return null;
  const linked = c.promotedTo ? get(c.promotedTo) : null;
  if (linked?.kind === 'task') return linked;
  const done = checklistDone(c);
  const sub = newTask({ title: c.text, note: c.note || '', sources: c.sources || [], attachments: c.attachments || [], container: t.container, headingId: t.headingId || null, parentId: t.id, status: done ? 'completed' : 'open', completedAt: done ? Date.now() : null, start: t.container?.type === 'inbox' ? { kind: 'none' } : { kind: 'anytime' } }, 'Promote step');
  mutate(null, id, x => { x.checklist = x.checklist.map(y => y.id === cid ? { ...y, promotedTo: sub.id } : y); }, { history: `Promoted “${c.text}” to its own task`, undoable: false });
  return sub;
}
// sources
export function addSource(id, src) { const s = { id: uid('s'), addedAt: Date.now(), ...src }; mutate('Attach source', id, t => { t.sources = [...(t.sources || []), s]; }, { history: `Attached source “${s.title || s.url}”` }); return s; }
export function removeSource(id, sid) { return mutate('Remove source', id, t => { t.sources = t.sources.filter(s => s.id !== sid); }); }
// ordering
export function reorder(id, beforeId, afterId, key = 'order') {
  const b = beforeId ? get(beforeId)?.[key] : null, a = afterId ? get(afterId)?.[key] : null;
  let v; if (b != null && a != null) v = (b + a) / 2; else if (b != null) v = b - 1; else if (a != null) v = a + 1; else v = 0;
  return mutate('Reorder', id, t => { t[key] = v; }, { history: null });
}
export function setRepeat(id, rule) { return mutate(rule ? 'Repeat' : 'Stop repeating', id, t => { t.repeat = rule ? { ...rule, series: t.repeat?.series || uid('s') } : null; if (rule?.mode === 'fixed') { t.occurrence = t.start?.kind === 'date' ? t.start.date : rule.anchor; if (t.start?.kind !== 'date') t.start = { kind: 'date', date: rule.anchor }; } }); }
