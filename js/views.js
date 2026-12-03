// Every list is a query over task records; nothing is stored twice.
import { all, get } from './store.js';
import { addDays, daysBetween } from './tz.js';
// Tasks completed while you are looking at a list stay visible (struck through) until you leave it.
export const keep = new Set();
export const isOpen = (t) => t.kind === 'task' && !t.trashedAt && (t.status === 'open' || keep.has(t.id));
const projectOpen = (t) => { if (t.container?.type !== 'project') return true; const p = get(t.container.id); return !!p && !p.trashedAt && p.status === 'open' && p.start?.kind !== 'someday'; };
export const inToday = (t, today) => isOpen(t) && ((t.start?.kind === 'date' && t.start.date <= today) || (t.deadline && t.deadline <= today));
const byOrder = (k) => (a, b) => (a[k] ?? 0) - (b[k] ?? 0) || (a.createdAt - b.createdAt);
export function inbox() { return all('task').filter(t => isOpen(t) && t.container?.type === 'inbox' && (!t.start || t.start.kind === 'none')).sort(byOrder('order')); }
export function today(day) {
  const ts = all('task').filter(t => inToday(t, day)).sort(byOrder('todayOrder'));
  return { day: ts.filter(t => !t.evening || !(t.start?.kind === 'date' && t.start.date === day)), evening: ts.filter(t => t.evening && t.start?.kind === 'date' && t.start.date === day) };
}
export function briefing(day) {
  const end = addDays(day, 30);
  const open = all().filter(r => r.status === 'open' && !r.trashedAt && (r.kind === 'task' || r.kind === 'project'));
  const deadlines = open.filter(r => r.deadline && r.deadline <= end)
    .sort((a, b) => a.deadline.localeCompare(b.deadline) || byOrder('todayOrder')(a, b));
  const scheduled = open.filter(r => r.kind === 'task' && projectOpen(r) && inToday(r, day))
    .sort((a, b) => Number(!!a.evening) - Number(!!b.evening) || byOrder('todayOrder')(a, b));
  const next = deadlines.find(r => r.deadline <= day) || scheduled[0] || deadlines[0];
  return { next, deadlines };
}
export function overdueCount(day) { return all('task').filter(t => t.kind === 'task' && !t.trashedAt && t.status === 'open' && t.deadline && t.deadline < day).length; }
export function upcoming(day, days = 21) {
  const end = addDays(day, days); const map = new Map();
  for (const t of all('task')) {
    if (!isOpen(t)) continue;
    if (t.start?.kind === 'date' && t.start.date > day) (map.get(t.start.date) || map.set(t.start.date, []).get(t.start.date)).push({ type: 'task', t });
    if (t.deadline && t.deadline > day && !(t.start?.kind === 'date' && t.start.date === t.deadline)) (map.get(t.deadline) || map.set(t.deadline, []).get(t.deadline)).push({ type: 'deadline', t });
  }
  for (const p of all('project')) if (!p.trashedAt && p.status === 'open' && p.deadline && p.deadline > day) (map.get(p.deadline) || map.set(p.deadline, []).get(p.deadline)).push({ type: 'pdeadline', p });
  return { near: [...map.entries()].filter(([d]) => d <= end).sort(), later: [...map.entries()].filter(([d]) => d > end).sort() };
}
export function anytime(day) {
  return all('task').filter(t => isOpen(t) && projectOpen(t) && t.start?.kind !== 'someday' && !(t.start?.kind === 'date' && t.start.date > day) && !(t.container?.type === 'inbox' && (!t.start || t.start.kind === 'none')) && !t.parentId);
}
export function someday() { return all('task').filter(t => isOpen(t) && t.start?.kind === 'someday').sort(byOrder('order')); }
export function logbook() { return all('task').filter(t => t.kind === 'task' && !t.trashedAt && t.status !== 'open').sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0)); }
export function trash() { return [...all('task'), ...all('project'), ...all('area')].filter(r => r.trashedAt).sort((a, b) => b.trashedAt - a.trashedAt); }
export function projectTasks(pid, { includeDone = false } = {}) { return all('task').filter(t => !t.trashedAt && t.container?.type === 'project' && t.container.id === pid && (includeDone || t.status === 'open' || keep.has(t.id))).sort(byOrder('order')); }
export function areaTasks(aid) { return all('task').filter(t => isOpen(t) && t.container?.type === 'area' && t.container.id === aid).sort(byOrder('order')); }
export function areas() { return all('area').filter(a => !a.trashedAt).sort(byOrder('order')); }
export function projects(areaId) { return all('project').filter(p => !p.trashedAt && p.status === 'open' && (areaId === undefined || (p.areaId || null) === areaId)).sort(byOrder('order')); }
export function progress(pid) { const ts = all('task').filter(t => !t.trashedAt && t.container?.type === 'project' && t.container.id === pid && t.status !== 'cancelled'); const done = ts.filter(t => t.status === 'completed').length; return { done, total: ts.length, frac: ts.length ? done / ts.length : 0 }; }
export function checklistDone(c) {
  const linked = c?.promotedTo ? get(c.promotedTo) : null;
  // A promoted step and its task share one completion state.
  return linked?.kind === 'task' && !linked.trashedAt ? linked.status !== 'open' : !!c?.done;
}
export function containerName(t) {
  const c = t.container || { type: 'inbox' };
  if (c.type === 'project') return get(c.id)?.title || '';
  if (c.type === 'area') return get(c.id)?.title || '';
  return '';
}
export function search(q) {
  q = q.trim().toLowerCase(); if (!q) return { titles: [], deep: [] };
  const titles = [], deep = [];
  for (const r of [...all('task'), ...all('project'), ...all('area')]) {
    if (r.trashedAt) continue;
    const ti = (r.title || '').toLowerCase();
    if (ti.includes(q)) titles.push(r);
    else if ((r.note || '').toLowerCase().includes(q) || (r.checklist || []).some(c => c.text.toLowerCase().includes(q)) || (r.tags || []).some(g => g.toLowerCase().includes(q))) deep.push(r);
  }
  const rank = (r) => (r.status === 'open' ? 0 : 1) + ((r.title || '').toLowerCase().startsWith(q) ? 0 : 0.5);
  titles.sort((a, b) => rank(a) - rank(b)); deep.sort((a, b) => rank(a) - rank(b));
  return { titles: titles.slice(0, 30), deep: deep.slice(0, 30) };
}
export function deadlineLabel(d, day) {
  const n = daysBetween(day, d);
  if (n < 0) return { cls: 'over', text: `${-n} day${n === -1 ? '' : 's'} overdue` };
  if (n === 0) return { cls: 'soon', text: 'Due today' };
  if (n === 1) return { cls: 'soon', text: 'Due tomorrow' };
  return { cls: 'later', text: null };
}
