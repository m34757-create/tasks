// Tasks — main UI. Plain ES modules, no build step, no dependencies.
import { store, init, get, all, on, undo, notify, flush, mutate, create } from './store.js';
import * as V from './views.js';
import * as A from './actions.js';
import { ui, prefs, setPrefs, rosterCfg, rosterCache } from './state.js';
import { icon, pie } from './icons.js';
import { esc, debounce } from './util.js';
import { todayStr, fmtShort, fmtLong, addDays, deviceTz, fmtTime, daysBetween } from './tz.js';
import { sync, syncState, onSync, cfg as syncCfg } from './sync.js';
import { describe as describeRepeat } from './repeat.js';
import * as D from './dialogs.js';
import * as E from './editor.js';
import { renderSettings, refreshRoster } from './settings.js';
import { aiCfg, planDay, triage } from './ai.js';
import { openTaskAssistant } from './ai-assistant.js';
import { splitTaskTitle, formatClockRange, formatClockTime } from './task-title.js';
import * as Notes from './drive-notes.js';
import { renderRosterView, refreshNotionRoster, onRosterView } from './roster-view.js';
import { openTagManager, tagKey } from './tags.js';
import * as Shopping from './shopping.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const day = () => todayStr(prefs().tz);
export const isPhone = () => matchMedia('(max-width: 820px)').matches;
const COLORS = { inbox: 'var(--c-inbox)', today: 'var(--c-today)', upcoming: 'var(--c-upc)', roster: 'var(--accent)', anytime: 'var(--c-any)', someday: 'var(--c-some)', shopping: 'var(--accent)', logbook: 'var(--c-log)', trash: 'var(--c-trash)' };
const LISTS = [['today', 'star', 'Today'], ['upcoming', 'cal', 'Upcoming'], ['roster', 'roster', 'Roster'], ['anytime', 'layers', 'Anytime'], ['someday', 'box', 'Someday'], ['shopping', 'shopping', 'Shopping'], ['trash', 'trash', 'Trash']];

// Persist the sidebar width on this device.
const widthKey = 'tasksSidebarWidth';
const limitWidth = width => Math.round(Math.max(220, Math.min(innerWidth * .45, width)));
function resizeSidebar(width, save = false) {
  const next = limitWidth(width);
  document.documentElement.style.setProperty('--sidebar-width', next + 'px');
  const divider = $('.column-divider');
  divider?.setAttribute('aria-valuenow', next);
  divider?.setAttribute('aria-valuemax', Math.floor(innerWidth * .45));
  autoGrow();
  if (save) { try { localStorage.setItem(widthKey, next); } catch {} }
}
try {
  const saved = Number(localStorage.getItem(widthKey));
  if (saved >= 220) resizeSidebar(saved);
} catch {}
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.column-divider') || event.button !== 0 || isPhone()) return;
  event.preventDefault();
  const initialX = event.clientX;
  const initialWidth = $('.side').getBoundingClientRect().width;
  document.body.classList.add('resizing-columns');
  const move = e => { if (e.pointerId === event.pointerId) resizeSidebar(initialWidth + e.clientX - initialX); };
  const finish = e => {
    if (e.pointerId !== event.pointerId) return;
    resizeSidebar($('.side').getBoundingClientRect().width, true);
    document.body.classList.remove('resizing-columns');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
});
document.addEventListener('keydown', event => {
  if (!event.target.matches('.column-divider')) return;
  const widths = { ArrowLeft: -16, ArrowRight: 16 };
  if (!(event.key in widths)) return;
  event.preventDefault();
  resizeSidebar($('.side').getBoundingClientRect().width + widths[event.key], true);
});
document.addEventListener('dblclick', event => {
  if (event.target.closest('.column-divider')) resizeSidebar(280, true);
});
// ---------------- routing ----------------
export function go(view, id = null, { replace = false } = {}) {
  const h = '#/' + view + (id ? '/' + id : '');
  if (location.hash !== h) { replace ? history.replaceState(null, '', h) : history.pushState(null, '', h); }
  readRoute();
}
function readRoute() {
  let [, view = 'today', id = null] = (location.hash || '#/today').split('/');
  // Keep old links working after retiring Inbox and Logbook from navigation.
  if (view === 'inbox' || view === 'logbook') { view = view === 'inbox' ? 'anytime' : 'today'; id = null; history.replaceState(null, '', '#/' + view); }
  if (view === 't' && (get(id) || store.recs.get(id))?.kind === 'shopping') { view = 'shopping'; id = null; history.replaceState(null, '', '#/shopping'); }
  ui.editProjectNotes = null;
  ui.revealHeadingId = null;
  const prevSheet = ui.sheetId;
  if (view === 't' && id) {
    const t = get(id) || store.recs.get(id);
    ui.sheetId = id; ui.sel = [id]; ui.anchor = id;
    if (ui.route.view === 't' || !ui.route.view) ui.route = { view: t && t.container?.type === 'project' ? 'project' : 'today', id: t?.container?.type === 'project' ? t.container.id : null };
  } else { ui.route = { view, id }; ui.sheetId = null; if (prevSheet) ui.sel = [prevSheet]; }
  if (view === 'shopping') { ui.sel = []; ui.anchor = null; }
  ui.openId = null; V.keep.clear(); document.body.classList.remove('navopen');
  render(true);
  if (!ui.sheetId) { const r = $('.list'); if (r) r.scrollTop = 0; }
}
addEventListener('popstate', readRoute);
addEventListener('hashchange', readRoute);
export function openSheet(id) { E.closeAsk(ui.openId); ui.openId = null; go('t', id); }
export function closeSheet() {
  const id = ui.sheetId; if (!id) return;
  const v = ui.route.view;
  go(v === 't' ? 'today' : v, ui.route.id, { replace: true });
  ui.sel = [id]; ui.anchor = id; render(); focusRow(id);
}

// ---------------- render ----------------
let holdTimer = null;
const editing = () => {
  const a = document.activeElement; if (!a?.matches) return false;
  // Keep shopping drafts stable, but an empty add field must not postpone sync.
  if (a.matches('[data-shopping-new]')) return !!a.value;
  if (a.matches('[data-shopping-title]')) return a.value !== get(a.dataset.shoppingTitle)?.title;
  return a.matches('.notes, .ttl, .ct, .askrow input, .dlg input:not([type=checkbox]), .dlg textarea, .set input:not([type=checkbox]):not([type=file]), .set textarea, [data-paste]');
};
export function render(force = false) {
  // Don't rebuild the DOM under the user's fingers; re-render when they pause.
  if (!force && editing() && !ui.renderNow) { clearTimeout(holdTimer); holdTimer = setTimeout(() => render(), 1200); return; }
  ui.renderNow = false;
  const app = $('#app'); const scroll = $('.list')?.scrollTop || 0; const sheetScroll = $('.sheet')?.scrollTop || 0;
  const sideScroll = $('.side-scroll')?.scrollTop || 0;
  const details = $('.project-details');
  if (details) ui.projectDetails = { id: details.dataset.project, open: details.open };
  const active = document.activeElement; const activeKey = active?.dataset?.key;
  document.documentElement.dataset.theme = prefs().theme === 'auto' ? '' : prefs().theme;
  document.documentElement.dataset.palette = prefs().palette || 'things';
  app.innerHTML = sidebar() + `<div class="column-divider" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin="220" aria-valuemax="${Math.floor(innerWidth * .45)}" aria-valuenow="${Math.round($('.side')?.getBoundingClientRect().width || 280)}" tabindex="0" title="Drag to resize · double-click to reset"></div>` + `<main class="main">${mainView()}${ui.sheetId ? E.sheet(ui.sheetId) : ''}${toolbar()}${bulkbar()}</main>`;
  $('.side-scroll').scrollTop = sideScroll;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle($('.side')).backgroundColor;
  const l = $('.list'); if (l) l.scrollTop = scroll; const sh = $('.sheet'); if (sh) sh.scrollTop = sheetScroll;
  if (activeKey) { const el = $(`[data-key="${CSS.escape(activeKey)}"]`); if (el) el.focus({ preventScroll: true }); }
  E.afterRender(); autoGrow();
}
export function autoGrow() { $$('textarea.notes, textarea.ttl').forEach(t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }); }
addEventListener('resize', autoGrow);
function countBadges() {
  const d = day(); const td = V.today(d); return { inbox: V.inbox().length, today: td.day.length + td.evening.length, overdue: V.overdueCount(d), shopping: Shopping.shoppingItems().length };
}
document.addEventListener('click', event => {
  const toggle = event.target.closest('[data-collapse-area]');
  if (!toggle) return;
  const id = toggle.dataset.collapseArea;
  const collapsed = new Set(prefs().collapsedAreas || []);
  collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
  setPrefs({ collapsedAreas: [...collapsed] });
  render(true);
  $('[data-collapse-area="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true });
});
function sidebar() {
  const c = countBadges(); const r = ui.route;
  let h = '<nav class="side" aria-label="Lists"><div class="side-scroll">';
  for (const [k, ic, lab] of LISTS) {
    const on = r.view === k && !ui.sheetId ? 'on' : (r.view === k ? 'on' : '');
    let n = '';
    if (k === 'inbox' && c.inbox) n = `<span class="n">${c.inbox}</span>`;
    if (k === 'today') n = (c.overdue ? `<span class="badge" title="${c.overdue} overdue">${c.overdue}</span>` : '') + (c.today ? `<span class="n">${c.today}</span>` : '');
    if (k === 'shopping' && c.shopping) n = `<span class="n">${c.shopping}</span>`;
    h += `<a class="it ${on}" href="#/${k}" ${k === 'shopping' ? '' : `data-drop="${k}"`} style="--ic:${COLORS[k]}"><span style="color:${COLORS[k]}">${icon(ic)}</span><span>${lab}</span>${n}</a>`;
    if (k === 'inbox' || k === 'shopping') h += '<div class="gap" style="height:8px"></div>';
  }
  h += '<h2 class="side-heading">Projects &amp; areas</h2>';
  const loose = V.projects(null);
  for (const p of loose) h += projLink(p);
  for (const a of V.areas()) {
    // Projects and their progress are visible until the user collapses a group.
    const collapsed = (prefs().collapsedAreas || []).includes(a.id);
    h += `<div class="area-header"><a class="it area ${r.view === 'area' && r.id === a.id ? 'on' : ''}" href="#/area/${a.id}" data-drop="area:${a.id}"><span style="color:var(--sec)">${icon('area')}</span><span>${esc(a.title)}</span></a><button class="area-toggle" data-collapse-area="${esc(a.id)}" aria-label="${esc((collapsed ? 'Show projects in ' : 'Hide projects in ') + a.title)}" aria-expanded="${!collapsed}" aria-controls="area-projects-${esc(a.id)}">${icon('chev')}</button></div>`;
    h += `<div id="area-projects-${esc(a.id)}" class="area-projects" ${collapsed ? 'hidden' : ''}>`;
    for (const p of V.projects(a.id)) h += projLink(p);
    h += '</div>';
  }
  h += `</div><div class="sidebar-status">${connectionIndicator()}</div><div class="foot"><button class="it" data-act="newlist">${icon('plus')}<span>New list</span></button>${themeButton()}<a class="it settings-link" href="#/settings" title="Settings" aria-label="Settings">${icon('gear')}</a></div>`;
  return h + '</nav>';
}
function themeButton() {
  const dark = prefs().theme === 'dark' || (prefs().theme === 'auto' && matchMedia('(prefers-color-scheme:dark)').matches);
  return `<button class="iconbtn theme-toggle" data-act="theme" aria-label="Switch to ${dark ? 'light' : 'dark'} mode" title="Switch to ${dark ? 'light' : 'dark'} mode">${icon(dark ? 'sun' : 'moon')}</button>`;
}
function connectionIndicator() {
  const dirty = [...store.recs.values()].filter(r => r._dirty).length;
  const notes = Notes.noteState || {};
  const offline = !navigator.onLine;
  let label = 'Synced', cls = 'ok', detail = 'All changes saved';
  if (notes.persistent === false) { label = 'Storage unavailable'; cls = 'err'; detail = 'Edits remain in this tab only. Enable browser storage before closing it.'; }
  else if (offline) { label = 'Offline'; cls = 'off'; detail = 'Changes stay on this device and sync when you reconnect.'; }
  else if (!syncCfg().url) { label = 'On this device'; cls = 'off'; detail = 'Connect Drive in Settings to sync devices.'; }
  else if (syncState.running || notes.status === 'syncing') { label = 'Syncing…'; cls = 'busy'; detail = 'Uploading saved changes and checking Drive.'; }
  else if (syncState.status === 'error' || notes.error) { label = 'Sync needs attention'; cls = 'err'; detail = syncState.error || notes.error; }
  else if (dirty || notes.pending) { label = `${dirty + (notes.pending || 0)} pending`; cls = 'off'; detail = 'Saved on this device; waiting to sync.'; }
  else if (syncState.last) detail = `Last synced ${new Date(syncState.last).toLocaleTimeString('en-NZ', { hour:'numeric', minute:'2-digit', hour12:true })}`;
  return `<button class="syncdot ${cls}" data-act="syncnow" title="${esc(detail)}" aria-label="${esc(label + '. ' + detail)}">${icon(offline ? 'cloudoff' : 'sync')}<span>${label}</span></button>`;
}
function projLink(p) {
  const pr = V.progress(p.id); const r = ui.route;
  const active = r.view === 'project' && r.id === p.id;
  const progress = pr.total ? `${pr.done} of ${pr.total} tasks complete · ${Math.round(pr.frac * 100)}%` : 'No tasks yet';
  return `<a class="it proj ${active ? 'on' : ''}" href="#/project/${p.id}" data-drop="project:${p.id}" title="${esc(progress)}" aria-label="${esc(p.title + ', ' + progress)}" ${active ? 'aria-current="page"' : ''}>${pie(pr.frac)}<span>${esc(p.title)}</span></a>`;
}
function topbar(title) {
  return `<div class="topbar hide-desk"><button class="iconbtn" data-act="nav" aria-label="Lists">${icon('menu')}</button>${connectionIndicator()}<span class="sp"></span>${themeButton()}<button class="iconbtn" data-act="find" aria-label="Search">${icon('search')}</button>${ui.route.view === 'shopping' ? '' : `<button class="iconbtn" data-act="undo" aria-label="Undo">${icon('undo')}</button>`}</div>`;
}
function toolbar() {
  // Main actions live above the list. A phone's full-screen editor still needs
  // its own visible route to the global task assistant.
  return ui.sheetId ? `<button class="assistant-fab" data-act="askai" aria-haspopup="dialog">${icon('ask')}Ask AI</button>` : '';
}
function listActions({ create = true, selectionTools = true } = {}) {
  return `<div class="list-actions" role="toolbar" aria-label="Task actions">
    <div class="list-actions-secondary">${selectionTools ? `<button data-act="when" aria-label="When" title="Schedule selected tasks (S)">${icon('cal')}<span>When</span></button><button data-act="move" aria-label="Move" title="Move selected tasks (M)">${icon('arrow')}<span>Move</span></button><button data-act="tags" aria-label="Tags" title="Edit tags">${icon('tag')}<span>Tags</span></button>` : ''}<button data-act="find" aria-label="Find" title="Find tasks (/)">${icon('search')}<span>Find</span></button><button data-act="undo" aria-label="Undo" title="Undo last change">${icon('undo')}<span>Undo</span></button>${!['project','area','settings','trash'].includes(ui.route.view) ? `<button data-act="listnote" aria-label="List notes" title="Open list notes">${icon('note')}<span>Notes</span></button>` : ''}</div>
    <div class="list-actions-primary">${create ? `<button class="new-task-button" data-act="new" title="New task (N)">${icon('plus')}<span>New task</span></button>` : ''}<button class="ask-ai-button" data-act="askai" title="Manage tasks with AI (Shift+A)" aria-haspopup="dialog">${icon('ask')}<span>Ask AI</span></button></div>
  </div>`;
}
function taskTitleMarkup(title, { parts = splitTaskTitle(title), marker = '', suffix = '' } = {}) {
  return marker + (esc(parts?.title || title) || '<span style="color:var(--ter)">New task</span>') + suffix;
}
function scheduleMarkup(title, meta = '', parts = splitTaskTitle(title)) {
  return `<div class="task-schedule"><span class="task-time-cell" ${parts ? `title="${esc((parts.fixed ? 'Fixed · ' : '') + parts.originalTime)}"` : 'aria-hidden="true"'}>${parts ? esc(parts.time) : ''}</span><span class="meta">${meta}</span></div>`;
}
function bulkbar() {
  if (ui.sel.length < 2 || ui.route.view === 'shopping') return '';
  return `<div class="bulkbar" role="toolbar" aria-label="${ui.sel.length} selected"><button disabled style="font-weight:700">${ui.sel.length} selected</button><button data-act="when">${icon('cal')}When</button><button data-act="deadline">${icon('flag')}Deadline</button><button data-act="move">${icon('arrow')}Move</button><button data-act="tags">${icon('tag')}Tag</button><button data-act="complete">${icon('check')}Complete</button><button data-act="trash">${icon('trash')}Delete</button><button data-act="clearsel">${icon('x')}</button></div>`;
}

// ---------------- rows ----------------
export function row(t, { showProject = true, showStart = false, ctx = '', dateLabel = '' } = {}) {
  if (ui.openId === t.id && !isPhone()) return E.inline(t);
  const d = day(); const sel = ui.sel.includes(t.id);
  const done = t.status === 'completed', cancelled = t.status === 'cancelled';
  let context = '', indicators = '', meta = '';
  if (showProject) {
    const n = V.containerName(t); const c = t.container;
    if (n && c?.id) context = `<a class="task-context-link" href="#/${c.type}/${esc(c.id)}" title="Open ${c.type}">${esc(n)}</a>`;
  }
  if (t.parentId && get(t.parentId)) {
    const parent = get(t.parentId);
    context += `${context ? '<span class="context-divider">·</span>' : ''}<a class="task-context-link" href="#/t/${esc(parent.id)}" title="Subtask of ${esc(parent.title)}">${esc(parent.title)}</a>`;
  }
  if (t.note?.trim() || t.driveNote?.enabled || t.attachments?.length) indicators += `<span title="Has a note">${icon('doc')}</span>`;
  if (t.checklist?.length) indicators += `<span title="Checklist: ${t.checklist.filter(V.checklistDone).length} of ${t.checklist.length} complete">${icon('list')}</span>`;
  if (t.sources?.length) indicators += `<span title="Has attached sources">${icon('link')}</span>`;
  if (t.repeat) indicators += `<span title="${esc(describeRepeat(t.repeat))}">${icon('repeat')}</span>`;
  if (t.reminder && t.status === 'open') indicators += `<span title="Reminder at ${esc(formatClockTime(t.reminder.time))}">${icon('bell')}</span>`;
  if (dateLabel) meta += `<span class="chip scheduled-date">${esc(dateLabel)}</span>`;
  if (showStart && t.start?.kind === 'date' && t.start.date > d) meta += `<span class="chip start-date">Starts ${fmtShort(t.start.date, d)}</span>`;
  if (t.deadline && t.status === 'open') { const L = V.deadlineLabel(t.deadline, d); meta += `<span class="due ${L.cls}">${icon('flag')}${L.text || fmtShort(t.deadline, d)}</span>`; }
  if (done || cancelled) meta += `<span class="chip">${cancelled ? 'Cancelled' : 'Done'} ${t.completedAt ? fmtShort(todayStr(prefs().tz, t.completedAt), d) : ''}</span>`;
  const marker = ['project','area','anytime','search'].includes(ctx) && t.status === 'open' && V.inToday(t, d) ? `<span class="task-marker ${t.evening && t.start?.date === d ? 'evening' : 'today'}" title="${t.evening && t.start?.date === d ? 'This Evening' : 'Today'}">${icon(t.evening && t.start?.date === d ? 'moon' : 'star')}</span>` : '';
  const tags = (t.tags || []).slice(0, 2).map(g => `<span class="tagp">${esc(g)}</span>`).join('');
  const some = t.start?.kind === 'someday' ? 'some' : '';
  const timed = splitTaskTitle(t.title);
  const suffix = `${indicators ? `<span class="task-indicators">${indicators}</span>` : ''}${tags ? `<span class="task-tags">${tags}</span>` : ''}`;
  return `<div class="row task-row ${timed ? 'task-timed' : ''} ${context ? 'has-context' : ''} ${sel ? 'sel' : ''} ${done ? 'done' : ''} ${cancelled ? 'cancelled' : ''}" role="option" aria-selected="${sel}" tabindex="${sel || (!ui.sel.length && 0) ? 0 : -1}" data-row="${t.id}" data-ctx="${ctx}" draggable="${!isPhone()}">
    <input type="checkbox" class="cb ${cancelled ? 'cancel' : ''} ${some}" aria-label="Complete ${esc(t.title || 'task')}" data-done="${t.id}" ${done || cancelled ? 'checked' : ''} tabindex="-1">
    <div class="task-content"><div class="task-title-line"><span class="t" data-title="${t.id}">${taskTitleMarkup(t.title, { parts: timed, marker, suffix })}</span></div>${context ? `<div class="task-context">${context}</div>` : ''}</div>${scheduleMarkup(t.title, meta, timed)}</div>`;
}
const filterKey = () => ui.route.view + ':' + (ui.route.id || '');
function tagFilter(records) {
  const active = ui.tagFilters?.[filterKey()] ?? null;
  const tags = [...new Map(records.flatMap(t => t.tags || []).concat(active === null ? [] : [active]).map(name => [tagKey(name), name])).values()].sort((a, b) => a.localeCompare(b));
  // Keep the open editor visible if its tags are edited while a filter is active.
  const matches = t => active === null || (t.tags || []).some(tag => tagKey(tag) === tagKey(active)) || t.id === ui.openId || t.id === ui.sheetId;
  if (active !== null) {
    const allowed = new Set(records.filter(matches).map(t => t.id));
    ui.sel = ui.sel.filter(id => allowed.has(id));
    if (!allowed.has(ui.anchor)) ui.anchor = null;
  }
  const button = (tag, all = false) => `<button type="button" class="tag-filter ${active === (all ? null : tag) ? 'on' : ''}" data-act="filtertag" ${all ? 'data-all="true"' : `data-tag="${esc(tag)}"`} data-key="${esc('filter-' + (all ? 'all' : 'tag-' + tag))}" aria-pressed="${active === (all ? null : tag)}" aria-label="${all ? 'Show all tasks' : 'Filter by ' + esc(tag)}">${all ? 'All' : esc(tag)}</button>`;
  return { active, matches, html: tags.length ? `<div class="tag-filters" role="group" aria-label="Filter tasks by tag">${button(null, true)}${tags.map(t => button(t)).join('')}</div>` : '' };
}
function noTagMatches(tag) { return `<p class="filter-empty" role="status">No tasks tagged “${esc(tag)}”. <button data-act="filtertag" data-all="true">Show all tasks</button></p>`; }
const listbox = (inner, label) => `<div role="listbox" aria-label="${esc(label)}" aria-multiselectable="true">${inner}</div>`;
const empty = (ic, title, text) => `<div class="empty">${icon(ic)}<b>${title}</b><div class="hint">${text}</div></div>`;

// ---------------- views ----------------
function mainView() {
  const r = ui.route; let body = '';
  switch (r.view) {
    case 'inbox': body = inboxView(); break;
    case 'upcoming': body = upcomingView(); break;
    case 'roster': body = listActions({create:false,selectionTools:false}) + renderRosterView(); break;
    case 'anytime': body = anytimeView(); break;
    case 'someday': body = simpleView('someday', 'box', 'Someday', 'Out of sight until you choose it. Dashed boxes mean “not committed”.', V.someday()); break;
    case 'shopping': body = Shopping.renderShoppingView(); break;
    case 'logbook': body = logbookView(); break;
    case 'trash': body = trashView(); break;
    case 'project': body = projectView(r.id); break;
    case 'area': body = areaView(r.id); break;
    case 'settings': return `<div class="list">${topbar()}<div class="inner">${listActions({ create: false, selectionTools: false })}<div class="set">${renderSettings()}</div></div></div>`;
    case 'search': body = searchView(r.id ? decodeURIComponent(r.id) : ''); break;
    default: body = todayView();
  }
  return `<div class="list" data-view="${r.view}">${topbar()}<div class="inner">${body}</div></div>`;
}
function head(ic, color, title, sub, btns = '') { return `<h1 class="lt"><span style="color:${color}">${icon(ic)}</span>${esc(title)}<span class="hdrbtns">${btns}</span></h1>${sub ? `<div class="sub">${sub}</div>` : ''}`; }
function rosterEventsFor(dateStr) {
  const c = rosterCache(); if (!c?.events) return [];
  return c.events.filter(e => e.date === dateStr || (e.overnight && addDays(e.date, 1) === dateStr && false));
}
function eventRow(e) {
  const minutes = value => { const m = /^(\d{1,2}):(\d{2})$/.exec(value || ''); return m ? +m[1] * 60 + +m[2] : null; };
  const time = e.start ? formatClockRange(minutes(e.start), minutes(e.end)) + (e.overnight ? ' +1 day' : '') : 'All day';
  return `<div class="event ${e.start ? '' : 'all-day'}"><span class="tm" aria-label="${esc(time)}">${e.start ? esc(time) : '<span class="event-mark" aria-hidden="true"></span>'}</span><span class="event-title">${esc(e.title)}</span></div>`;
}
function eventsBlock(dateStr) {
  const ev = rosterEventsFor(dateStr); const c = rosterCache(); const rc = rosterCfg();
  if (!rc.sheetUrl && !rc.csvUrl) return '';
  const age = c?.fetchedAt ? Math.round((Date.now() - c.fetchedAt) / 36e5) : null;
  const stale = age != null && age >= 24;
  const freshness = age == null ? '' : `Updated ${age < 1 ? 'just now' : age + ' hours ago'}`;
  let h = `<section class="events" aria-label="Today's roster"><div class="h"><span title="${esc(freshness)}">Roster${stale ? ' · may be out of date' : ''}</span><button class="iconbtn" data-act="roster" title="Refresh roster" aria-label="Refresh roster">${icon('sync')}</button></div>`;
  if (c?.error) h += `<div class="hint roster-error">${esc(c.error)}</div>`;
  h += ev.length ? ev.map(eventRow).join('') : '<div class="event"><span class="event-title">No shift recorded</span></div>';
  return h + '</section>';
}
function briefingCard(day) {
  const { next, deadlines } = V.briefing(day);
  if (!next) return '';
  const link = r => `<a href="#/${r.kind === 'project' ? 'project' : 't'}/${encodeURIComponent(r.id)}">${r.kind === 'task' ? taskTitleMarkup(r.title || 'Untitled') : esc(r.title || 'Untitled')}</a>`;
  const due = r => r.deadline < day ? `Overdue · ${fmtShort(r.deadline, day)}` : r.deadline === day ? 'Due today' : `Due ${fmtShort(r.deadline, day)}`;
  const reason = next.deadline && (next.deadline <= day || !V.inToday(next, day)) ? due(next) : next.evening ? 'Planned for this evening' : 'On your Today list';
  return `<section class="briefing" aria-label="Daily briefing"><h2 title="Across all tasks">Act next</h2><div>${link(next)}</div><small>${reason}</small>
    ${deadlines.length ? `<details><summary>Deadlines through ${fmtShort(addDays(day, 30), day)} (${deadlines.length})</summary><ul>${deadlines.map(r => `<li>${link(r)} <small>${due(r)}</small></li>`).join('')}</ul></details>` : ''}</section>`;
}
function todayView() {
  const d = day(); const allToday = V.today(d); const filter = tagFilter([...allToday.day, ...allToday.evening]);
  const tasks = allToday.day.filter(filter.matches), evening = allToday.evening.filter(filter.matches);
  const p = prefs(); const tzNote = p.tz !== deviceTz() ? ` · <span style="color:var(--warn)">${esc(p.tz.replace('_', ' '))}</span>` : '';
  const btn = `<button class="pillbtn" data-act="plan">${icon('ask')}Plan my day</button>`;
  let h = head('star', COLORS.today, 'Today', `${fmtLong(d)}${tzNote}`, btn);
  h += eventsBlock(d);
  if (ui.plan && ui.plan.day === d) h += planCard();
  h += filter.html;
  h += listActions();
  if (!tasks.length && !evening.length) h += filter.active !== null ? noTagMatches(filter.active) : empty('star', 'Nothing planned for today', 'Press <span class="kbd">N</span> or + to add a task, or pick some from Anytime.');
  if (p.groupToday) {
    const groups = new Map(); for (const t of tasks) { const k = V.containerName(t) || 'Unassigned'; (groups.get(k) || groups.set(k, []).get(k)).push(t); }
    for (const [k, ts] of groups) h += `<div class="sec dark">${esc(k)}</div>` + listbox(ts.map(t => row(t, { showProject: false, ctx: 'today' })).join(''), k);
  } else h += listbox(tasks.map(t => row(t, { ctx: 'today' })).join(''), 'Today');
  if (evening.length) h += `<div class="sec ev">${icon('moon')}This Evening</div>` + listbox(evening.map(t => row(t, { ctx: 'today' })).join(''), 'This Evening');
  return h;
}
function planCard() {
  const pl = ui.plan;
  if (pl.status === 'busy') return `<div class="plan"><div class="lab">${icon('ask')}Planning your day…</div></div>`;
  if (pl.status === 'error') return `<div class="plan"><div class="lab">${icon('warn')}Couldn’t plan</div><div class="err">${esc(pl.error)}</div><button class="btn ghost" data-act="planclose">Close</button></div>`;
  return `<div class="plan"><div class="lab">${icon('ask')}Suggested plan · nothing changed yet</div><div style="margin:6px 0">${esc(pl.summary)}</div>${pl.tips?.length ? `<ul style="margin:4px 0 6px 18px;padding:0">${pl.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}<div style="display:flex;gap:6px">${pl.order?.length ? `<button class="btn ai" data-act="planapply">Use this order</button>` : ''}<button class="btn ghost" data-act="planclose">Dismiss</button></div></div>`;
}
function inboxView() {
  const ts = V.inbox();
  let h = head('inbox', COLORS.inbox, 'Inbox', 'Capture now, file later. The original text and link stay with the task.', ts.length ? `<button class="pillbtn" data-act="triage">${icon('ask')}Suggest homes</button>` : '');
  if (ui.triage?.status === 'busy') h += `<div class="plan"><div class="lab">${icon('ask')}Looking for homes…</div></div>`;
  if (ui.triage?.status === 'error') h += `<div class="err">${esc(ui.triage.error)}</div>`;
  h += listActions();
  if (!ts.length) return h + empty('inbox', 'Inbox is clear', 'Press <span class="kbd">Q</span> to capture, or share to “Tasks” from your phone.');
  h += listbox(ts.map(t => {
    let x = row(t, { ctx: 'inbox' }); const s = ui.triage?.items?.find(i => i.id === t.id && !i.dismissed);
    if (s && (s.containerId || s.duplicateOfId)) {
      const target = s.containerId ? get(s.containerId) : null; const dup = s.duplicateOfId ? get(s.duplicateOfId) : null;
      x += `<div class="sug" style="margin:0 0 6px 26px"><div class="lab">Suggestion · optional</div><div style="font-size:13px">${target ? `Looks like <b>${esc(target.title)}</b>. ` : ''}${dup ? `Possible duplicate of “${esc(dup.title)}”. ` : ''}<span class="meta2">${esc(s.reason)}</span></div><div class="acts">${target ? `<button class="btn ai" data-act="triagemove" data-id="${t.id}">Move to ${esc(target.title)}</button>` : ''}${dup ? `<button class="btn sec" data-open="${dup.id}">Open the other task</button>` : ''}<button class="btn ghost" data-act="triagedismiss" data-id="${t.id}">Dismiss</button></div></div>`;
    }
    return x;
  }).join(''), 'Inbox');
  return h;
}
function upcomingView() {
  const d = day(); const { near, later } = V.upcoming(d, 21);
  const unique = new Map([...near, ...later].flatMap(([, items]) => items.filter(x => x.t).map(x => [x.t.id, x.t])));
  const filter = tagFilter([...unique.values()]);
  const matches = x => !x.t || filter.matches(x.t); // Project deadlines and roster remain calendar context.
  const filteredNear = near.map(([ds, items]) => [ds, items.filter(matches)]);
  const filteredLater = later.map(([ds, items]) => [ds, items.filter(matches)]);
  let h = head('cal', COLORS.upcoming, 'Upcoming', '');
  h += filter.html;
  h += listActions();
  if (filter.active !== null && ![...unique.values()].some(filter.matches)) h += noTagMatches(filter.active);
  const map = new Map(filteredNear);
  for (let i = 1; i <= 14; i++) {
    const ds = addDays(d, i); const items = map.get(ds) || []; const ev = rosterEventsFor(ds);
    const date = new Date(ds + 'T12:00:00Z');
    const month = date.toLocaleDateString('en', { month: 'long', timeZone: 'UTC' });
    const weekday = date.toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' });
    h += `<section class="agenda-day ${!items.length && !ev.length ? 'agenda-empty' : ''}" aria-label="${esc(fmtLong(ds))}" data-dropday="${ds}"><div class="day"><time datetime="${ds}" class="date-tile" aria-label="${esc(fmtLong(ds))}"><b>${+ds.slice(8)}</b></time><div class="day-label"><span>${i === 1 ? 'Tomorrow' : weekday}</span>${ds.slice(8) === '01' ? `<small>${month}</small>` : ''}</div></div><div class="agenda-items">`;
    if (ev.length) h += `<div class="agenda-events" aria-label="Roster">${ev.map(eventRow).join('')}</div>`;
    h += upItems(items, d);
    h += '</div></section>';
  }
  const rest = [...filteredNear.filter(([ds]) => daysBetween(d, ds) > 14), ...filteredLater];
  const byMonth = new Map(); for (const [ds, items] of rest) { const k = ds.slice(0, 7); if (items.length) (byMonth.get(k) || byMonth.set(k, []).get(k)).push(...items.map(x => ({ ...x, ds }))); }
  for (const [k, items] of byMonth) { const [y, m] = k.split('-'); h += `<div class="sec dark agenda-month">${['January','February','March','April','May','June','July','August','September','October','November','December'][+m - 1]}${y !== d.slice(0, 4) ? ' ' + y : ''}</div>` + upItems(items, d, true); }
  return h;
}
function upItems(items, d, withDate) {
  return items.map(x => {
    if (x.type === 'task') return row(x.t, { ctx: 'upcoming', dateLabel: withDate ? fmtShort(x.ds, d) : '' });
    const rec = x.t || x.p; const context = x.t ? V.containerName(x.t) : '';
    const content = `<span class="row-marker">${icon('flag')}</span><div class="task-content"><span class="t" ${x.t ? `data-title="${x.t.id}"` : ''}>${x.t ? taskTitleMarkup(rec.title) : esc(rec.title)}</span>${context ? `<div class="task-context">${esc(context)}</div>` : ''}</div>${scheduleMarkup(x.t ? rec.title : '', `<span class="due">${x.t ? 'Deadline' : 'Project deadline'}${withDate ? ' · ' + fmtShort(x.ds, d) : ''}${x.t?.start?.kind === 'date' && x.t.start.date <= d ? ' · in Today' : ''}</span>`)}`;
    return x.t ? `<div class="row task-row deadline-row ${context ? 'has-context' : ''}" data-row="${x.t.id}" data-ctx="upcoming" tabindex="-1">${content}</div>` : `<a class="row task-row deadline-row project-deadline" href="#/project/${x.p.id}">${content}</a>`;
  }).join('');
}
function anytimeView() {
  const d = day(); const ts = V.anytime(d);
  let h = head('layers', COLORS.anytime, 'Anytime', 'Everything you could start now, grouped by where it lives.');
  h += listActions();
  if (!ts.length) return h + empty('layers', 'Nothing here yet', 'Tasks without a future start date appear here.');
  const groups = new Map();
  for (const t of ts) { const k = t.container?.type === 'inbox' ? 'inbox' : t.container.id; (groups.get(k) || groups.set(k, []).get(k)).push(t); }
  for (const [k, list] of groups) {
    const c = k === 'inbox' ? null : get(k);
    const ttl = c ? (c.kind === 'project' ? `${pie(V.progress(c.id).frac)} ${esc(c.title)}` : `${icon('area')} ${esc(c.title)}`) : 'Unassigned';
    h += `<div class="sec">${c ? `<a href="#/${c.kind}/${c.id}" style="color:inherit;text-decoration:none">${ttl}</a>` : ttl}</div>` + listbox(list.sort((a, b) => (a.order || 0) - (b.order || 0)).map(t => row(t, { showProject: false, ctx: 'anytime' })).join(''), c?.title || 'Unassigned');
  }
  return h;
}
function simpleView(key, ic, title, sub, ts) {
  let h = head(ic, COLORS[key], title, sub) + listActions();
  if (!ts.length) return h + empty(ic, `${title} is empty`, '');
  return h + listbox(ts.map(t => row(t, { ctx: key })).join(''), title);
}
function logbookView() {
  const ts = V.logbook(); let h = head('book', COLORS.logbook, 'Logbook', 'Completed and cancelled tasks. Cancelled tasks don’t count toward progress.') + listActions({ create: false });
  if (!ts.length) return h + empty('book', 'Nothing logged yet', '');
  const g = new Map(); const tz = prefs().tz;
  for (const t of ts.slice(0, 400)) { const k = todayStr(tz, t.completedAt || t.updatedAt); (g.get(k) || g.set(k, []).get(k)).push(t); }
  for (const [k, list] of g) h += `<div class="sec dark">${k === day() ? 'Today' : fmtLong(k)}</div>` + listbox(list.map(t => row(t, { ctx: 'logbook' })).join(''), k);
  return h;
}
function trashView() {
  const rs = V.trash().filter(r => !r.trashedWith);
  let h = head('trash', COLORS.trash, 'Trash', 'Items stay here for 30 days, then are deleted for good.', rs.length ? `<button class="btn ghost" data-act="emptytrash" style="color:var(--red)">Empty Trash</button>` : '');
  h += listActions({ create: false, selectionTools: false });
  if (!rs.length) return h + empty('trash', 'Trash is empty', '');
  return h + listbox(rs.map(r => `<div class="row ${ui.sel.includes(r.id) ? 'sel' : ''}" data-row="${r.id}" data-ctx="trash" tabindex="-1"><span style="color:var(--ter)">${r.kind === 'task' ? icon('note') : r.kind === 'project' ? pie(0) : icon('box')}</span><span class="t">${esc(r.title)}</span><span class="meta"><span class="chip">${r.kind !== 'task' ? r.kind + ' · ' : ''}deleted ${fmtShort(todayStr(prefs().tz, r.trashedAt), day())}</span><button class="btn sec" data-act="restore" data-id="${r.id}">Restore</button></span></div>`).join(''), 'Trash');
}
function webUrl(value) {
  if (!/^https?:\/\//i.test(value)) return null;
  try { return new URL(value); } catch { return null; }
}

function linkedText(text) {
  return text.split(/(https?:\/\/[^\s<>"']+)/gi).map(part => {
    let address = part.replace(/[.,;:!?]+$/, '');
    if (address.endsWith(')') && address.split(')').length > address.split('(').length) address = address.slice(0, -1);
    const url = webUrl(address);
    return url ? `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(address)}</a>${esc(part.slice(address.length))}` : esc(part);
  }).join('');
}

function projectNotes(p) {
  const first = (p.note || '').split(/\r?\n/).map(s => s.trim()).find(s => s && !/^https?:\/\//i.test(s) && !/^(Notion state|Planning target):/i.test(s)) || '';
  const preview = first.length > 180 ? first.slice(0, 177) + '…' : first;
  return `<section class="project-notes compact-notes" aria-label="${esc(p.kind === 'area' ? 'Area notes' : 'Project notes')}">${preview ? `<p class="project-summary">${esc(preview)}</p>` : ''}<button class="note-control" data-act="opennote" data-id="${esc(p.id)}">${icon('note')}${p.note || p.driveNote?.enabled ? 'Notes & files' : 'Add note or file'}</button></section>`;
}

function projectView(id) {
  const p = get(id); if (!p) return empty('warn', 'Project not found', 'It may have been deleted.');
  const pr = V.progress(id); const d = day();
  const btns = `<button class="iconbtn" data-act="projmenu" data-id="${id}" aria-label="Project options">${icon('more')}</button>`;
  let h = `<h1 class="lt"><span style="color:var(--accent)">${pie(pr.frac)}</span><textarea class="ttl project-title" data-key="ptitle-${id}" data-ptitle="${id}" rows="1" aria-label="Project name">${esc(p.title)}</textarea><span class="hdrbtns">${btns}</span></h1>`;
  h += projectNotes(p);
  h += `<div class="sub project-meta"><span>${pr.total ? `${pr.done} of ${pr.total} done` : 'No tasks'}</span>${p.deadline ? `<span class="due ${V.deadlineLabel(p.deadline, d).cls}">${icon('flag')}Due ${fmtShort(p.deadline, d)}</span>` : ''}${p.areaId && get(p.areaId) ? `<a href="#/area/${p.areaId}" class="chip">${icon('area')}${esc(get(p.areaId).title)}</a>` : ''}</div>`;
  // Keep tasks from the retired section visible in the main project list.
  const projectTasks = V.projectTasks(id); const filter = tagFilter(V.projectTasks(id, { includeDone: true }));
  const ts = projectTasks.filter(filter.matches); const heads = (p.headings || []).filter(hd => !/^waiting for others$/i.test(hd.title.trim()));
  h += filter.html;
  h += listActions();
  const noHead = ts.filter(t => !t.headingId || !heads.some(x => x.id === t.headingId));
  h += listbox(noHead.map(t => row(t, { showProject: false, showStart: true, ctx: 'project' })).join(''), p.title);
  for (const hd of heads) {
    const list = ts.filter(t => t.headingId === hd.id);
    // Keep freshly added headings visible so their task controls remain available.
    if (!list.length && ui.revealHeadingId !== hd.id) continue;
    h += `<div class="sec dark project-heading" data-heading="${hd.id}"><span class="project-heading-title">${esc(hd.title)}</span><span class="heading-count" aria-label="${list.length} tasks">${list.length}</span><span class="r"><button class="iconbtn" data-act="headmenu" data-id="${id}" data-h="${hd.id}" aria-label="Heading options">${icon('more')}</button></span></div>` + listbox(list.map(t => row(t, { showProject: false, showStart: true, ctx: 'project' })).join(''), hd.title);
  }
  const visible = new Set(ts.map(t => t.id));
  const done = V.projectTasks(id, { includeDone: true }).filter(t => t.status !== 'open' && !visible.has(t.id) && filter.matches(t));
  if (!ts.length && !done.length) h += filter.active !== null ? noTagMatches(filter.active) : '<button class="note-control project-add" data-act="new">+ Add a task</button>';
  if (done.length) h += `<details class="project-logged" ${filter.active !== null && !ts.length ? 'open' : ''}><summary class="hint">${done.length} completed</summary>${done.map(t => row(t, { showProject: false, ctx: 'project' })).join('')}</details>`;
  return h;
}
function areaView(id) {
  const a = get(id); if (!a) return empty('warn', 'Area not found', '');
  let h = `<h1 class="lt"><span style="color:var(--sec)">${icon('area')}</span><input class="ttl" data-key="atitle-${id}" data-atitle="${id}" value="${esc(a.title)}" aria-label="Area name" style="font-size:inherit;font-weight:inherit;flex:1;border:0;background:transparent;outline:none;min-width:0"><span class="hdrbtns"><button class="iconbtn" data-act="areamenu" data-id="${id}" aria-label="Area options">${icon('more')}</button></span></h1><div class="sub">Area · an ongoing responsibility</div>`;
  h += projectNotes(a);
  const ps = V.projects(id);
  if (ps.length) h += `<div class="sec">Projects <span class="heading-count">${ps.length}</span></div><div class="project-grid">` + ps.map(p => {
    const pr = V.progress(p.id);
    return `<a class="project-card" href="#/project/${esc(p.id)}">${pie(pr.frac)}<strong>${esc(p.title)}</strong><span class="project-progress">${pr.total ? pr.done + ' of ' + pr.total + ' tasks complete' : 'No tasks yet'}</span>${p.deadline ? `<span class="due">${icon('flag')}Due ${fmtShort(p.deadline, day())}</span>` : ''}</a>`;
  }).join('') + '</div>';
  const ts = V.areaTasks(id);
  h += `<div class="sec">Tasks</div>` + listActions() + (ts.length ? listbox(ts.map(t => row(t, { showProject: false, showStart: true, ctx: 'area' })).join(''), a.title) : '<div class="hint" style="padding:6px 0">No loose tasks</div>');
  return h;
}
function searchView(q) {
  const { titles, deep } = V.search(q);
  let h = head('search', 'var(--accent)', `Search: ${q}`, `${titles.length + deep.length} results`) + listActions();
  const rowAny = (r) => r.kind === 'task' ? row(r, { ctx: 'search', showStart: true }) : `<a class="row" href="#/${r.kind}/${r.id}" style="text-decoration:none;color:inherit"><span style="color:var(--accent)">${r.kind === 'project' ? pie(V.progress(r.id).frac) : icon('box')}</span><span class="t">${esc(r.title)}</span></a>`;
  if (titles.length) h += `<div class="sec">Titles</div>` + titles.map(rowAny).join('');
  if (deep.length) h += `<div class="sec">Notes, checklists and tags</div>` + deep.map(rowAny).join('');
  return h;
}

// ---------------- selection & visible order ----------------
export function visibleIds() { return $$('.list [data-row]').map(e => e.dataset.row).filter(id => get(id)); }
export function focusRow(id) { requestAnimationFrame(() => { const r = $(`[data-row="${CSS.escape(id)}"]`); if (r) { r.focus({ preventScroll: false }); r.scrollIntoView({ block: 'nearest' }); } }); }
function select(id, { extend = false, toggle = false } = {}) {
  if (toggle) ui.sel = ui.sel.includes(id) ? ui.sel.filter(x => x !== id) : [...ui.sel, id];
  else if (extend && ui.anchor) { const v = visibleIds(); const a = v.indexOf(ui.anchor), b = v.indexOf(id); ui.sel = a < 0 || b < 0 ? [id] : v.slice(Math.min(a, b), Math.max(a, b) + 1); }
  else { ui.sel = [id]; ui.anchor = id; }
  render(true); focusRow(id);
}
export function selection() { if (ui.route.view === 'shopping') return []; const s = ui.sel.filter(id => get(id) && get(id).kind !== 'shopping'); return s.length ? s : (ui.openId ? [ui.openId] : ui.sheetId ? [ui.sheetId] : []); }
export function openInline(id, { focusNote = true } = {}) {
  if (isPhone()) return openSheet(id);
  if (ui.openId && ui.openId !== id) closeInline(false);
  ui.openId = id; ui.sel = [id]; ui.anchor = id; render(true);
  requestAnimationFrame(() => { const n = $(`#ed-${CSS.escape(id)} .notes`); const t = $(`#ed-${CSS.escape(id)} .ttl`); const target = (!get(id)?.title && t) ? t : n || $(`#ed-${CSS.escape(id)} [data-ed="note"]`) || t; if (focusNote && target) { target.focus(); const L = target.value?.length || 0; target.setSelectionRange?.(L, L); } });
}
export function closeInline(refocus = true) {
  const id = ui.openId; if (!id) return; E.commitEdits(); ui.openId = null; E.closeAsk(id);
  const t = get(id); if (t && !t.title.trim() && !(t.note || '').trim() && !(t.checklist || []).length && !(t.sources || []).length && !(t.attachments || []).length && !t.driveNote?.enabled) { A.trashItems(id); store.undo.pop(); A.purge(id); }
  ui.renderNow = true; render(true); if (refocus && get(id)) focusRow(id);
}

// ---------------- commands ----------------
export function newTaskHere(extra = {}) {
  if (ui.route.view === 'shopping') { Shopping.focusShoppingInput(); return null; }
  const r = ui.route; const d = day(); let fields = { start: { kind: 'anytime' } };
  if (r.view === 'today') fields = { start: { kind: 'date', date: d }, container: { type: 'inbox' } };
  else if (r.view === 'project') fields = { container: { type: 'project', id: r.id }, start: { kind: 'anytime' } };
  else if (r.view === 'area') fields = { container: { type: 'area', id: r.id }, start: { kind: 'anytime' } };
  else if (r.view === 'someday') fields = { start: { kind: 'someday' } };
  else if (r.view === 'anytime') fields = { start: { kind: 'anytime' } };
  if (!['today', 'project', 'area', 'someday', 'anytime'].includes(r.view)) go('anytime');
  const activeTag = ui.tagFilters?.[filterKey()] ?? null;
  if (['today', 'project'].includes(r.view) && activeTag !== null) fields.tags = [activeTag];
  const after = ui.sel.length === 1 ? get(ui.sel[0]) : null;
  const t = A.newTask({ ...fields, ...extra });
  if (after && after.status === 'open') { A.reorder(t.id, null, after.id, 'order'); store.undo.pop(); if (r.view === 'today') { A.reorder(t.id, null, after.id, 'todayOrder'); store.undo.pop(); } }
  openInline(t.id); return t;
}
export function toast(msg, { undoable = false, action = null, ms = 6000 } = {}) {
  // Toasts stack (newest at the bottom) so an important one isn't replaced by a routine one.
  let box = $('#toasts'); if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  [...box.children].filter(x => !x.dataset.keep).forEach(x => x.remove());
  const el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); if (ms > 8000) el.dataset.keep = '1';
  el.innerHTML = `<span>${esc(msg)}</span>${undoable ? `<button data-act="undo">Undo</button>` : ''}${action ? `<button data-toastact>${esc(action.label)}</button>` : ''}<button data-x aria-label="Dismiss" style="color:#98A2B3">×</button>`;
  box.appendChild(el); if (action) el.querySelector('[data-toastact]').onclick = () => { el.remove(); action.fn(); };
  el.querySelector('[data-x]').onclick = () => el.remove();
  while (box.children.length > 3) box.firstChild.remove();
  let t = setTimeout(() => el.remove(), ms); el.onmouseenter = () => clearTimeout(t); el.onmouseleave = () => { t = setTimeout(() => el.remove(), 2500); };
  $('#live').textContent = msg;
}
export function doUndo() { const l = undo(); if (l) toast(`Undone: ${l}`); else toast('Nothing to undo'); }
function doComplete(ids, status = 'completed') {
  ids = ids.filter(id => get(id)); if (!ids.length) return;
  const t = get(ids[0]);
  if (t.status !== 'open') { A.reopen(ids); toast('Reopened', { undoable: true }); return; }
  ids.forEach(id => V.keep.add(id));
  const n = A.complete(ids, status);
  toast(`${status === 'completed' ? 'Completed' : 'Cancelled'} “${ids.length > 1 ? ids.length + ' tasks' : t.title || 'task'}”${n ? ' · next copy scheduled' : ''}`, { undoable: true });
}
async function doPlan() {
  const d = day(); const { day: ts, evening } = V.today(d);
  const tasks = [...ts, ...evening]; if (!tasks.length) return toast('Nothing in Today to plan.');
  ui.plan = { day: d, status: 'busy' }; render(true);
  try {
    const events = rosterEventsFor(d).map(e => ({ time: e.start ? `${e.start}–${e.end}` : 'all day', title: e.title }));
    const deadlines = all('task').filter(t => V.isOpen(t) && t.deadline && daysBetween(d, t.deadline) <= 7 && daysBetween(d, t.deadline) > 0);
    const r = await planDay({ dayLabel: fmtLong(d), events, tasks, deadlines });
    ui.plan = { day: d, status: 'ok', ...r }; localStorage.setItem('plan', JSON.stringify(ui.plan));
  } catch (e) { ui.plan = { day: d, status: 'error', error: e.message }; }
  render(true);
}
function applyPlan() {
  const ids = ui.plan.order; const rest = V.today(day()).day.map(t => t.id).filter(id => !ids.includes(id));
  const order = [...ids, ...rest];
  mutate('Use plan order', order, (...ts) => ts.forEach((t, i) => { t.todayOrder = i + 1; }), { history: null }); ui.plan = null; localStorage.removeItem('plan'); toast('Today reordered', { undoable: true });
}
async function doTriage() {
  const items = V.inbox().slice(0, 20); if (!items.length) return;
  ui.triage = { status: 'busy' }; render(true);
  try {
    const containers = [...V.projects().map(p => ({ id: p.id, kind: 'project', title: p.title, tasks: V.projectTasks(p.id).slice(0, 20) })), ...V.areas().map(a => ({ id: a.id, kind: 'area', title: a.title, tasks: V.areaTasks(a.id).slice(0, 10) }))];
    if (!containers.length) { ui.triage = { status: 'error', error: 'Create at least one project or area first.' }; return render(true); }
    ui.triage = { status: 'ok', items: await triage(items, containers) };
    if (!ui.triage.items.some(i => i.containerId || i.duplicateOfId)) toast('No confident suggestions — the AI wasn’t sure about any item.');
  } catch (e) { ui.triage = { status: 'error', error: e.message }; }
  render(true);
}
export const commands = {
  nav: () => document.body.classList.toggle('navopen'),
  askai: () => { E.commitEdits(); closeInline(false); openTaskAssistant(); },
  new: () => ui.route.view === 'shopping' ? Shopping.focusShoppingInput() : isPhone() ? D.quickEntry({ inCurrentList: true }) : newTaskHere(), quick: () => ui.route.view === 'shopping' ? Shopping.focusShoppingInput() : D.quickEntry(), find: () => D.quickFind(),
  when: () => { const s = selection(); if (s.length) D.whenPicker(s); else toast('Select a task first'); },
  deadline: () => { const s = selection(); if (s.length) D.deadlinePicker(s); },
  move: () => { const s = selection(); if (s.length) D.movePicker(s); else toast('Select a task first'); },
  tags: () => { const s = selection(); if (s.length) D.tagPicker(s); else openTagManager(); },
  managetags: () => openTagManager(),
  opennote: (el) => { E.commitEdits(); Notes.openNote(el.dataset.id); },
  listnote: () => { const view = ui.route.view; const id = 'list-note-' + view; if (!get(id)) create({id, kind:'listnote', title:(LISTS.find(x => x[0] === view)?.[2] || view) + ' notes', note:'', sources:[]}, 'Add list note'); Notes.openNote(id); },
  refreshnotionroster: () => refreshNotionRoster({ force:true }),
  theme: () => { E.commitEdits(); const dark = prefs().theme === 'dark' || (prefs().theme === 'auto' && matchMedia('(prefers-color-scheme:dark)').matches); setPrefs({theme: dark ? 'light' : 'dark'}); render(true); },
  complete: () => doComplete(selection()),
  trash: () => { const s = selection(); if (!s.length) return; closeInline(false); A.trashItems(s); ui.sel = []; toast(`Moved ${s.length > 1 ? s.length + ' items' : '1 item'} to Trash`, { undoable: true }); },
  clearsel: () => { ui.sel = []; render(true); },
  undo: doUndo, syncnow: () => sync({ reason: 'manual' }), newlist: () => D.newListMenu(),
  filtertag: (el) => { const tag = el.hasAttribute('data-all') ? null : el.dataset.tag; const key = el.dataset.key; closeInline(false); E.commitEdits(); ui.sel = []; ui.anchor = null; (ui.tagFilters ||= {})[filterKey()] = tag; render(true); if (key) $(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }); },
  plan: doPlan, planapply: applyPlan, planclose: () => { ui.plan = null; localStorage.removeItem('plan'); render(true); },
  triage: doTriage,
  triagemove: (el) => { const it = ui.triage.items.find(i => i.id === el.dataset.id); const c = get(it.containerId); A.moveTo([it.id], { type: c.kind, id: c.id }); it.dismissed = true; toast(`Moved to ${c.title}`, { undoable: true }); },
  triagedismiss: (el) => { const it = ui.triage.items.find(i => i.id === el.dataset.id); it.dismissed = true; render(true); },
  restore: (el) => { A.restore([el.dataset.id]); toast('Restored', { undoable: true }); },
  emptytrash: () => D.confirm('Empty Trash?', 'Everything in Trash will be deleted for good. This can’t be undone.', 'Delete for good', () => { const n = A.emptyTrash(); toast(`Deleted ${n} items`); }),
  roster: () => refreshRoster(true),
  projectnotes: () => {
    if (ui.editProjectNotes) void flush();
    ui.editProjectNotes = ui.editProjectNotes ? null : ui.route.id;
    render(true);
    $(ui.editProjectNotes ? '[data-pnote]' : '[data-act="projectnotes"]').focus();
  },
  projmenu: (el) => D.projectMenu(el.dataset.id), areamenu: (el) => D.areaMenu(el.dataset.id), headmenu: (el) => D.headingMenu(el.dataset.id, el.dataset.h),
};

// ---------------- events ----------------
document.addEventListener('click', (e) => {
  const el = e.target;
  if (el.closest('a.chip.proj, a.task-context-link')) return;
  const act = el.closest('[data-act]'); if (act && !act.disabled && commands[act.dataset.act] && !act.closest('.ed, .sheet, .dlg, .set')) { e.preventDefault(); commands[act.dataset.act](act); return; }
  if (el.closest('.ed, .sheet, .dlg, .set')) return; // handled by their own modules
  if (el.closest('summary')) return; // allow native details toggles without rebuilding them
  const op = el.closest('[data-open]'); if (op) { openInline(op.dataset.open); return; }
  if (el.matches('[data-done]')) { e.stopPropagation(); doComplete([el.dataset.done], (e.altKey) ? 'cancelled' : 'completed'); el.checked = get(el.dataset.done)?.status !== 'open'; return; }
  const title = el.closest('[data-title]');
  const r = el.closest('[data-row]');
  if (r && r.dataset.ctx === 'trash') { select(r.dataset.row, { toggle: e.metaKey || e.ctrlKey, extend: e.shiftKey }); return; }
  if (isPhone() && r) { if (ui.longPress) { ui.longPress = false; return; } if (ui.sel.length > 1) { select(r.dataset.row, { toggle: true }); return; } openSheet(r.dataset.row); return; }
  if (title && !e.shiftKey && !e.metaKey && !e.ctrlKey) { openInline(title.dataset.title); return; }
  if (r) { if (ui.openId) closeInline(false); select(r.dataset.row, { extend: e.shiftKey, toggle: e.metaKey || e.ctrlKey }); return; }
  if (el.closest('.list') && !el.closest('a,button,input,textarea') && ui.openId) closeInline();
  else if (el.closest('.list') && !el.closest('a,button,input,textarea,.row') && ui.sel.length) { ui.sel = []; render(true); }
});
document.addEventListener('dblclick', (e) => { const r = e.target.closest('[data-row]'); if (r && !e.target.closest('.ed') && r.dataset.ctx !== 'trash') openInline(r.dataset.row); });
// long-press to multi-select on touch
let lpTimer = null;
document.addEventListener('touchstart', (e) => { const r = e.target.closest('[data-row]'); if (!r || e.target.matches('[data-done]')) return; lpTimer = setTimeout(() => { ui.longPress = true; navigator.vibrate?.(15); if (!ui.sel.includes(r.dataset.row)) ui.sel = [...(ui.sel.length > 1 ? ui.sel : []), r.dataset.row]; if (ui.sel.length === 1) ui.sel.push(r.dataset.row); ui.sel = [...new Set(ui.sel)]; render(true); }, 450); }, { passive: true });
['touchend', 'touchmove', 'touchcancel'].forEach(ev => document.addEventListener(ev, () => clearTimeout(lpTimer), { passive: true }));
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.ptitle) { if (/[\r\n]/.test(el.value)) el.value = el.value.replace(/[\r\n]+/g, ' '); mutate(null, el.dataset.ptitle, p => { p.title = el.value; }, { history: null, silent: true, undoable: false }); autoGrow(); }
  if (el.dataset.atitle) { mutate(null, el.dataset.atitle, p => { p.title = el.value; }, { history: null, silent: true, undoable: false }); }
  if (el.dataset.pnote) { mutate(null, el.dataset.pnote, p => { p.note = el.value; }, { history: null, silent: true, undoable: false }); autoGrow(); }
});
document.addEventListener('focusout', (e) => { if (e.target.dataset?.ptitle || e.target.dataset?.atitle) render(); });

// drag and drop (desktop): reorder rows, drop on sidebar lists/projects, drop on Upcoming days
let dragIds = [];
document.addEventListener('dragstart', (e) => { const r = e.target.closest?.('[data-row]'); if (!r) return; dragIds = ui.sel.includes(r.dataset.row) ? ui.sel.slice() : [r.dataset.row]; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragIds.join(',')); setTimeout(() => dragIds.forEach(id => $(`[data-row="${id}"]`)?.classList.add('dragging')), 0); });
document.addEventListener('dragend', () => { $$('.dragging,.dropbefore,.dropafter').forEach(x => x.classList.remove('dragging', 'dropbefore', 'dropafter')); $$('[data-drop].on-drop').forEach(x => x.classList.remove('on-drop')); dragIds = []; });
document.addEventListener('dragover', (e) => {
  if (!dragIds.length) return; const r = e.target.closest('[data-row]'), s = e.target.closest('[data-drop],[data-dropday]');
  if (r || s) e.preventDefault();
  $$('.dropbefore,.dropafter').forEach(x => x.classList.remove('dropbefore', 'dropafter'));
  if (r && !dragIds.includes(r.dataset.row)) { const b = r.getBoundingClientRect(); r.classList.add(e.clientY < b.top + b.height / 2 ? 'dropbefore' : 'dropafter'); }
});
document.addEventListener('drop', (e) => {
  if (!dragIds.length) return; e.preventDefault(); const ids = dragIds.slice(); dragIds = [];
  const r = e.target.closest('[data-row]'), s = e.target.closest('[data-drop]'), dd = e.target.closest('[data-dropday]');
  if (dd) { A.setStart(ids, { kind: 'date', date: dd.dataset.dropday }); return toast(`Start ${fmtShort(dd.dataset.dropday, day())} · deadline unchanged`, { undoable: true }); }
  if (s) {
    const v = s.dataset.drop, d = day();
    if (v === 'today') A.setStart(ids, { kind: 'date', date: d }); else if (v === 'someday') A.setStart(ids, { kind: 'someday' }); else if (v === 'anytime') A.setStart(ids, { kind: 'anytime' }); else if (v === 'inbox') A.moveTo(ids, { type: 'inbox' });
    else if (v === 'trash') A.trashItems(ids); else if (v === 'logbook') A.complete(ids);
    else if (v.startsWith('project:')) A.moveTo(ids, { type: 'project', id: v.slice(8) }); else if (v.startsWith('area:')) A.moveTo(ids, { type: 'area', id: v.slice(5) });
    else return;
    return toast('Moved', { undoable: true });
  }
  if (r && !ids.includes(r.dataset.row)) {
    const v = visibleIds().filter(x => !ids.includes(x)); const i = v.indexOf(r.dataset.row); const b = r.getBoundingClientRect(); const before = e.clientY < b.top + b.height / 2;
    const prev = before ? v[i - 1] : v[i], next = before ? v[i] : v[i + 1];
    const key = ui.route.view === 'today' ? 'todayOrder' : 'order';
    const target = get(r.dataset.row);
    const pv = prev ? get(prev)[key] : null, nv = next ? get(next)[key] : null;
    const lo = pv ?? (nv != null ? nv - ids.length - 1 : 0), hi = nv ?? (lo + ids.length + 1);
    mutate('Reorder', ids, (...ts) => ts.forEach((t, k) => {
      t[key] = lo + (hi - lo) * (k + 1) / (ids.length + 1);
      if (ui.route.view === 'project' && target) t.headingId = target.headingId || null;
      if (ui.route.view === 'today' && target?.evening !== t.evening && target?.start?.date === day()) t.evening = !!target.evening;
    }), { history: null });
  }
});

// keyboard
document.addEventListener('keydown', (e) => {
  const typing = e.target.matches('input:not([type=checkbox]), textarea, select, [contenteditable]');
  const mod = e.metaKey || e.ctrlKey; const k = e.key;
  if (document.querySelector('.scrim')) return; // dialogs handle their own keys
  if (k === 'Enter' && !e.isComposing && e.target.dataset.ptitle) { e.preventDefault(); e.target.blur(); return; }
  if (k === 'Escape') {
    if (E.escape()) { e.preventDefault(); return; }
    if (ui.sheetId) { e.preventDefault(); closeSheet(); return; }
    if (ui.openId) { e.preventDefault(); closeInline(); return; }
    if (ui.sel.length) { ui.sel = []; render(true); return; }
    if (document.body.classList.contains('navopen')) { document.body.classList.remove('navopen'); return; }
    return;
  }
  if (mod && k === 'Enter' && (ui.openId || ui.sheetId)) { e.preventDefault(); ui.sheetId ? closeSheet() : closeInline(); return; }
  if (typing || (e.target.closest('button, a, summary') && ['Enter', ' '].includes(k))) return;
  // Shopping has native checkbox behavior and its own item input. Task shortcuts
  // must not create tasks, write completions, or undo unrelated task work here.
  if (ui.route.view === 'shopping' && !ui.sheetId && !ui.gPending && k.toLowerCase() !== 'g' && !(mod && k === '/')) {
    const checkbox = e.target.matches('[data-shopping-check]');
    if (!mod && !e.altKey && (['n', 'N', 'q', 'Q'].includes(k) || (k === ' ' && !checkbox))) { e.preventDefault(); Shopping.focusShoppingInput(); }
    else if (k === 'Enter' && checkbox) { e.preventDefault(); e.target.click(); }
    else if ((mod && ['z', 'k'].includes(k.toLowerCase())) || ['Delete', 'Backspace'].includes(k)) e.preventDefault();
    return;
  }
  if (!mod && !e.altKey && e.shiftKey && k.toLowerCase() === 'a') { e.preventDefault(); commands.askai(); return; }
  if (mod && k.toLowerCase() === 'z') { e.preventDefault(); doUndo(); return; }
  if (mod && k.toLowerCase() === 'k') { e.preventDefault(); doComplete(selection(), e.altKey ? 'cancelled' : 'completed'); return; }
  if (mod && k === '/') { e.preventDefault(); document.body.classList.toggle('noside'); $('.side').style.display = document.body.classList.contains('noside') ? 'none' : ''; autoGrow(); return; }
  if (mod && (k === 'ArrowUp' || k === 'ArrowDown') && ui.sel.length === 1) { e.preventDefault(); const v = visibleIds(); const i = v.indexOf(ui.sel[0]); const j = k === 'ArrowUp' ? i - 1 : i + 1; if (j < 0 || j >= v.length) return; const key = ui.route.view === 'today' ? 'todayOrder' : 'order'; if (k === 'ArrowUp') A.reorder(ui.sel[0], v[j - 1], v[j], key); else A.reorder(ui.sel[0], v[j], v[j + 1], key); focusRow(ui.sel[0]); return; }
  if (mod || e.altKey) return;
  if (ui.gPending) { ui.gPending = false; const m = { t: 'today', u: 'upcoming', r: 'roster', a: 'anytime', s: 'someday', b: 'shopping' }[k.toLowerCase()]; if (m) { e.preventDefault(); go(m); } return; }
  const v = visibleIds(); const cur = ui.sel[ui.sel.length - 1]; const i = v.indexOf(cur);
  switch (k) {
    case 'ArrowDown': case 'ArrowUp': { e.preventDefault(); if (ui.openId) closeInline(false); if (!v.length) return; const j = i < 0 ? 0 : Math.max(0, Math.min(v.length - 1, i + (k === 'ArrowDown' ? 1 : -1))); select(v[j], { extend: e.shiftKey }); return; }
    case 'Enter': if (ui.sel.length === 1) { e.preventDefault(); openInline(ui.sel[0]); } return;
    case ' ': case 'n': case 'N': e.preventDefault(); newTaskHere(); return;
    case 'q': case 'Q': e.preventDefault(); commands.quick(); return;
    case '/': case 'f': e.preventDefault(); D.quickFind(); return;
    case 'x': commands.complete(); return;
    case 's': case 'S': e.preventDefault(); commands.when(); return;
    case 'd': case 'D': e.preventDefault(); commands.deadline(); return;
    case 'm': case 'M': e.preventDefault(); commands.move(); return;
    case '#': e.preventDefault(); commands.tags(); return;
    case 't': if (selection().length) { A.setStart(selection(), { kind: 'date', date: day() }); toast('Moved to Today', { undoable: true }); } return;
    case 'e': if (selection().length) { A.setStart(selection(), { kind: 'date', date: day() }, { evening: true }); toast('Moved to This Evening', { undoable: true }); } return;
    case 'r': if (selection().length) { A.setStart(selection(), { kind: 'anytime' }); toast('Moved to Anytime', { undoable: true }); } return;
    case 'o': if (selection().length) { A.setStart(selection(), { kind: 'someday' }); toast('Moved to Someday', { undoable: true }); } return;
    case ']': case '[': if (selection().length) { const t = get(selection()[0]); const base = t.start?.kind === 'date' ? t.start.date : day(); const nd = addDays(base, k === ']' ? 1 : -1); A.setStart(selection(), { kind: 'date', date: nd < day() ? day() : nd }); } return;
    case 'a': case 'A': if (selection().length === 1) { e.preventDefault(); if (isPhone()) openSheet(selection()[0]); else { openInline(selection()[0], { focusNote: false }); E.openAsk(selection()[0]); } } return;
    case 'Delete': case 'Backspace': if (ui.sel.length) { e.preventDefault(); commands.trash(); } return;
    case 'g': ui.gPending = true; setTimeout(() => ui.gPending = false, 1200); return;
    case '?': D.help(); return;
  }
});

// ---------------- time zone, reminders, lifecycle ----------------
function checkTimeZone() {
  const p = prefs(); const dev = deviceTz();
  if (dev === p.lastTzSeen) return;
  setPrefs({ lastTzSeen: dev });
  if (p.autoTz && dev !== p.tz) {
    const old = p.tz; setPrefs({ tz: dev }); A.recomputeFloatingReminders(); render(true);
    toast(`Time zone changed to ${dev.replace('_', ' ')} — Today and reminders follow local time. Deadlines keep their dates.`, { ms: 12000, action: { label: `Keep ${old.split('/').pop().replace('_', ' ')}`, fn: () => { setPrefs({ tz: old }); A.recomputeFloatingReminders(); render(true); } } });
  }
}
function fired() { try { return JSON.parse(localStorage.getItem('firedReminders') || '{}'); } catch { return {}; } }
function checkReminders() {
  const now = Date.now(); const f = fired(); let changed = false;
  for (const t of all('task')) {
    if (t.status !== 'open' || t.trashedAt || !t.reminder?.at) continue;
    const key = t.id + ':' + t.reminder.at;
    if (t.reminder.at <= now && t.reminder.at > now - 12 * 3600e3 && !f[key]) {
      f[key] = now; changed = true;
      const body = `${formatClockTime(t.reminder.time)}${t.deadline ? ' · deadline ' + fmtShort(t.deadline, day()) : ''}`;
      if (prefs().notify && 'Notification' in window && Notification.permission === 'granted') {
        navigator.serviceWorker?.ready.then(reg => reg.showNotification(t.title || 'Reminder', { body, tag: key, data: { url: location.pathname + '#/t/' + t.id } })).catch(() => new Notification(t.title, { body, tag: key }));
      }
      toast(`Reminder: ${t.title}`, { ms: 15000, action: { label: 'Open', fn: () => openSheet(t.id) } });
    }
  }
  if (changed) { for (const k of Object.keys(f)) if (f[k] < now - 7 * 864e5) delete f[k]; localStorage.setItem('firedReminders', JSON.stringify(f)); }
}
let lastDay = null;
function tick() {
  checkTimeZone(); checkReminders(); const d = day(); if (lastDay && d !== lastDay) { ui.plan = null; render(); } lastDay = d;
  // Optional automatic morning plan: at most once a day, only when Today is busy enough to need it.
  const p = prefs(); const h = +new Intl.DateTimeFormat('en-GB', { timeZone: p.tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date());
  if (p.autoPlan && aiCfg().provider !== 'demo' && ui.route.view === 'today' && !ui.plan && localStorage.getItem('autoPlanDay') !== d && h >= 5 && h < 12) {
    const td = V.today(d); if (td.day.length + td.evening.length >= 4) { localStorage.setItem('autoPlanDay', d); doPlan(); }
  }
}
function handleShare() {
  const q = new URLSearchParams(location.search); if (!q.has('title') && !q.has('text') && !q.has('url')) return;
  const title = q.get('title') || '', text = q.get('text') || '', url = q.get('url') || '';
  const found = (text.match(/https?:\/\/\S+/) || [])[0];
  history.replaceState(null, '', location.pathname + '#/anytime');
  D.quickEntry({ title: title || text.replace(found || '', '').trim() || 'Shared link', note: text && title ? text.replace(found || '', '').trim() : '', url: url || found || '' });
}

async function boot() {
  store.device = /Android/i.test(navigator.userAgent) ? 'Android phone' : /Mac/i.test(navigator.userAgent) ? 'Mac' : /Windows/i.test(navigator.userAgent) ? 'Windows PC' : 'this device';
  await init(); A.autoPurge();
  Shopping.initShopping({ render });
  try { const p = JSON.parse(localStorage.getItem('plan') || 'null'); if (p?.day === day()) ui.plan = p; } catch {}
  on(() => render()); onSync(() => render()); Notes.onNotes(() => render()); onRosterView(() => render()); await Notes.initDriveNotes();
  const syncSoon = debounce(() => { if (!editing()) sync(); else syncSoon(); }, 2500);
  store.onDirty = syncSoon;
  if (!all().length && !localStorage.getItem('seeded')) { (await import('./seed.js')).seed(); localStorage.setItem('seeded', '1'); }
  readRoute(); handleShare();
  sync(); refreshNotionRoster(); refreshRoster(false); tick();
  setInterval(tick, 30000);
  setInterval(() => { if (!editing() && document.visibilityState === 'visible') sync(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { tick(); sync(); refreshNotionRoster(); refreshRoster(false); } else { E.commitEdits(); flush(); } });
  addEventListener('online', () => { sync(); refreshNotionRoster(); render(); }); addEventListener('offline', () => { syncState.status = 'offline'; render(); });
  addEventListener('pagehide', () => { E.commitEdits(); flush(); });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    const checkUpdate = () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); };
    document.addEventListener('visibilitychange', checkUpdate);
    checkUpdate();
  }).catch(() => {});
  matchMedia('(max-width: 820px)').addEventListener('change', () => { ui.openId = null; render(true); });
}
boot();
