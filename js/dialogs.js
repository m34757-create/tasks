// Dialogs and pickers. Each opens in a scrim, traps focus, closes on Esc and restores focus.
import { store, get, all, mutate } from './store.js';
import * as A from './actions.js';
import * as V from './views.js';
import { ui, prefs } from './state.js';
import { icon, pie } from './icons.js';
import { esc, uid } from './util.js';
import { todayStr, addDays, addMonths, parseDateInput, fmtShort, fmtLong, dow, parseYmd, ymd, MON, deviceTz } from './tz.js';
import { describe as describeRepeat, previewFixed } from './repeat.js';
import { render, toast, go, openSheet, openInline, focusRow, newTaskHere, isPhone } from './app.js';
import { callScript, cfg as syncCfg } from './sync.js';
import * as Notes from './drive-notes.js';
import { formatClockTime } from './task-title.js';
import { tagCatalog, tagKey, validateTagName, openTagManager } from './tags.js';

const day = () => todayStr(prefs().tz);
let openDlg = null;
function dialog(html, { onKey, onClose, label = 'Dialog' } = {}) {
  close();
  const prev = document.activeElement;
  const s = document.createElement('div'); s.className = 'scrim';
  s.innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
  document.body.appendChild(s);
  const d = s.firstElementChild;
  const api = { el: d, close: (ok) => { s.remove(); openDlg = null; document.removeEventListener('keydown', kd, true); onClose?.(ok); if (prev && document.contains(prev)) prev.focus({ preventScroll: true }); else if (ui.sel[0]) focusRow(ui.sel[0]); } };
  function kd(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api.close(false); return; }
    if (e.key === 'Tab') { const f = [...d.querySelectorAll('button:not([disabled]),input,textarea,select,a[href]')].filter(x => x.offsetParent); if (!f.length) return; const i = f.indexOf(document.activeElement); if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); } }
    onKey?.(e);
  }
  document.addEventListener('keydown', kd, true);
  s.addEventListener('mousedown', (e) => { if (e.target === s) api.close(false); });
  openDlg = api;
  requestAnimationFrame(() => (d.querySelector('[autofocus]') || d.querySelector('input,textarea,button'))?.focus());
  return api;
}
export function close() { openDlg?.close(false); }
export function confirm(title, text, okLabel, fn) {
  const d = dialog(`<h4>${icon('warn')}${esc(title)}</h4><p class="hint" style="font-size:13.5px">${esc(text)}</p><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn ghost" data-x>Cancel</button><button class="btn red" data-ok autofocus>${esc(okLabel)}</button></div>`, { label: title });
  d.el.querySelector('[data-x]').onclick = () => d.close(); d.el.querySelector('[data-ok]').onclick = () => { d.close(true); fn(); };
}
export function prompt(title, value, fn, { multiline = false } = {}) {
  const long = multiline || value.length > 80;
  const d = dialog(`<h4>${esc(title)}</h4>${long ? `<textarea class="field" rows="8" autofocus>${esc(value)}</textarea>` : `<input class="field" value="${esc(value)}" autofocus>`}<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn ghost" data-x>Cancel</button><button class="btn" data-ok>OK</button></div>`, { label: title });
  const f = d.el.querySelector('.field'); if (!long) f.select();
  const ok = () => { const v = f.value; d.close(true); fn(v); };
  d.el.querySelector('[data-x]').onclick = () => d.close(); d.el.querySelector('[data-ok]').onclick = ok;
  f.addEventListener('keydown', e => { if (e.key === 'Enter' && !long) { e.preventDefault(); ok(); } });
}
function menu(title, items) {
  const d = dialog(`${title ? `<h4>${esc(title)}</h4>` : ''}${items.map((it, i) => it === '-' ? '<div class="hr"></div>' : `<button class="opt" data-i="${i}" ${it.danger ? 'style="color:var(--red)"' : ''}>${it.icon ? icon(it.icon) : ''}${esc(it.label)}${it.k ? `<span class="k">${esc(it.k)}</span>` : ''}</button>`).join('')}`, { label: title || 'Menu' });
  d.el.addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (!b) return; d.close(true); items[+b.dataset.i].fn(); });
  arrowNav(d.el);
}
function arrowNav(el) { el.addEventListener('keydown', e => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; const f = [...el.querySelectorAll('.opt')]; const i = f.indexOf(document.activeElement); if (i < 0 && document.activeElement.tagName === 'INPUT') { e.preventDefault(); f[0]?.focus(); return; } e.preventDefault(); f[(i + (e.key === 'ArrowDown' ? 1 : -1) + f.length) % f.length]?.focus(); }); }

// ---------------- Quick Entry ----------------
export function quickEntry(pre = {}) {
  const route = pre.inCurrentList ? { ...ui.route } : {};
  const parent = ['project', 'area'].includes(route.view) ? get(route.id) : null;
  const container = parent && !parent.trashedAt ? { type: parent.kind, id: parent.id } : { type: 'inbox' };
  const initial = ['today', 'someday', 'anytime'].includes(route.view) ? route.view : 'anytime';
  const tag = ['today', 'project'].includes(route.view) ? (ui.tagFilters?.[route.view + ':' + (route.id || '')] ?? null) : null;
  const tags = tag === null ? [] : [tag];
  const labels = { today: 'Today', evening: 'This Evening', someday: 'Someday', anytime: 'Anytime' };
  const destination = w => container.type === 'inbox' ? labels[w] : `${parent.title} · ${labels[w]}`;
  const d = dialog(`<h4>${icon('plus')}New task <span class="kbd hide-phone" style="margin-left:auto">Q</span></h4>
    <textarea class="field" data-qt rows="1" aria-label="Task title" placeholder="What do you need to do?" autofocus style="font-weight:650;min-height:0;resize:none">${esc(pre.title || '')}</textarea>
    <textarea class="field" data-qn rows="2" aria-label="Task note" placeholder="Note (optional)" style="margin-top:6px">${esc(pre.note || '')}</textarea>
    <input class="field" data-qu aria-label="Task link" placeholder="Link (optional)" value="${esc(pre.url || '')}" style="margin-top:6px;font-size:13px">
    <details class="quick-attachments"><summary>Add a note file or attachment</summary><label><input type="checkbox" data-qdrive> Create a linked Markdown note</label><label for="quick-files">Attach files (optional)</label><input id="quick-files" type="file" data-qfiles multiple><p class="hint">Files and links are kept with this task’s note. Up to 10 MB per file.</p></details>
    <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button class="pill" data-w="anytime">${icon('layers')}Anytime</button><button class="pill" data-w="today">${icon('star')}Today</button><button class="pill" data-w="evening">${icon('moon')}Evening</button><button class="pill" data-w="someday">${icon('box')}Someday</button></div>
    <div class="hint" style="margin-top:8px" data-where></div><p class="hint" data-entry-error role="status"></p>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn ghost" data-x>Cancel</button><button class="btn" data-ok>Save</button></div>`, { label: 'New task' });
  let where = initial, saving = false;
  const setW = w => { where = w; d.el.querySelectorAll('[data-w]').forEach(b => { b.style.boxShadow = b.dataset.w === w ? 'inset 0 0 0 1.5px var(--accent)' : ''; b.setAttribute('aria-pressed', String(b.dataset.w === w)); }); d.el.querySelector('[data-where]').textContent = `Saves to ${destination(w)}`; };
  setW(initial);
  d.el.querySelectorAll('[data-w]').forEach(b => b.onclick = () => setW(b.dataset.w));
  const save = async () => {
    if (saving) return;
    const title = d.el.querySelector('[data-qt]').value.trim(); if (!title) { d.el.querySelector('[data-qt]').focus(); return; }
    if (container.id && (!get(container.id) || get(container.id).trashedAt)) { toast('This list is no longer available. Choose another list.'); return; }
    const files = [...d.el.querySelector('[data-qfiles]').files];
    const lines = title.split('\n').map(x => x.trim()).filter(Boolean);
    const error = d.el.querySelector('[data-entry-error]');
    if (files.length && lines.length > 1) { error.textContent = 'Add attachments to one task at a time.'; return; }
    if (files.some(f => f.size > 10 * 1024 * 1024)) { error.textContent = 'Choose files up to 10 MB, or paste a Drive link in the note.'; return; }
    const note = d.el.querySelector('[data-qn]').value.trim(), url = d.el.querySelector('[data-qu]').value.trim();
    const linked = d.el.querySelector('[data-qdrive]').checked;
    const start = where === 'today' || where === 'evening' ? { kind: 'date', date: day() } : { kind: where === 'someday' ? 'someday' : 'anytime' };
    saving = true; d.el.querySelector('[data-ok]').disabled = true;
    let created = false;
    try {
      for (const ln of lines) {
        const sources = url && /^https?:\/\//i.test(url) ? [{ id: uid('s'), kind: 'url', title: url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60), url, addedAt: Date.now() }] : [];
        const task = A.newTask({ title: ln, note, start: { ...start }, container: { ...container }, tags: [...tags], evening: where === 'evening', sources }, 'Quick Entry');
        created = true;
        if (linked) Notes.enableNote(task.id);
        for (const file of files) await Notes.attachFile(task.id, file);
      }
      d.close(true); toast(`Saved to ${destination(where)}`, { undoable: true });
    } catch (err) {
      if (created) { d.close(true); toast('Task saved. Attachment needs attention: ' + err.message); }
      else { error.textContent = err.message; saving = false; d.el.querySelector('[data-ok]').disabled = false; }
    }
  };
  d.el.querySelector('[data-ok]').onclick = save; d.el.querySelector('[data-x]').onclick = () => d.close();
  d.el.querySelector('[data-qt]').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } });
  d.el.addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(); } });
}

// ---------------- Quick Find ----------------
export function quickFind() {
  const d = dialog(`<input class="field" data-q placeholder="Search tasks, projects, or type a list name" autofocus aria-label="Search"><div data-res style="margin-top:6px"></div>`, { label: 'Quick Find' });
  const q = d.el.querySelector('[data-q]'), res = d.el.querySelector('[data-res]');
  const nav = [['Today', 'today', 'star'], ['Upcoming', 'upcoming', 'cal'], ['Roster', 'roster', 'roster'], ['Anytime', 'anytime', 'layers'], ['Someday', 'someday', 'box'], ['Shopping', 'shopping', 'shopping'], ['Trash', 'trash', 'trash'], ['Settings', 'settings', 'gear']];
  const draw = () => {
    const s = q.value.trim(); let h = '';
    const navs = nav.filter(n => !s || n[0].toLowerCase().startsWith(s.toLowerCase()));
    if (navs.length && s) h += `<div class="meta2" style="margin:6px 0 2px">GO TO</div>` + navs.map(n => `<button class="opt" data-go="${n[1]}">${icon(n[2])}${n[0]}</button>`).join('');
    if (s) {
      const { titles, deep } = V.search(s);
      if (titles.length) h += `<div class="meta2" style="margin:6px 0 2px">TITLES</div>` + titles.slice(0, 8).map(r => `<button class="opt" data-r="${r.id}">${r.kind === 'task' ? `<span class="cb ${r.status !== 'open' ? '' : ''}" style="display:inline-block;width:14px;height:14px"></span>` : r.kind === 'project' ? pie(V.progress(r.id).frac) : icon('box')}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.title)}</span><span class="k">${esc(r.kind === 'task' ? (V.containerName(r) || (r.status !== 'open' ? r.status : '')) : r.kind)}</span></button>`).join('');
      h += `<button class="opt" data-all style="color:var(--accent)">${icon('search')}Search notes and checklists too${deep.length ? ` (${deep.length} more)` : ''}<span class="k">⇧↵</span></button>`;
    } else h += `<div class="hint" style="padding:8px">Type to search. Tip: “tod” jumps to Today.</div>`;
    res.innerHTML = h;
    res.querySelector('.opt')?.classList.add('hl');
  };
  draw(); q.addEventListener('input', draw); arrowNav(d.el);
  const pick = (b) => { if (!b) return; d.close(true); if (b.dataset.go) go(b.dataset.go); else if (b.dataset.r) { const r = get(b.dataset.r); if (r.kind === 'task') openSheet(r.id); else go(r.kind, r.id); } else if (b.dataset.all !== undefined) go('search', encodeURIComponent(q.value.trim())); };
  res.addEventListener('click', e => pick(e.target.closest('.opt')));
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pick(e.shiftKey ? res.querySelector('[data-all]') : res.querySelector('.opt.hl')); } });
}

// ---------------- When / Deadline ----------------
function calendar(sel, mark, monthStart, extraCls = {}) {
  const d = day(); const { y, m } = parseYmd(monthStart); const first = ymd(y, m, 1); const off = (dow(first) + 6) % 7;
  let h = `<div class="calhdr"><button class="iconbtn" data-cal="-1" aria-label="Previous month">‹</button>${MON[m - 1]} ${y}<button class="iconbtn" data-cal="1" aria-label="Next month">›</button></div><div class="grid7">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => `<span>${x}</span>`).join('')}`;
  for (let i = 0; i < off; i++) h += '<span></span>';
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let i = 1; i <= days; i++) { const ds = ymd(y, m, i); h += `<button data-day="${ds}" class="${ds === sel ? 'on' : ''} ${ds === mark ? 'dl' : ''} ${ds === d ? 'td' : ''} ${ds < d ? 'past' : ''}" aria-label="${fmtLong(ds)}${ds === mark ? ' (deadline)' : ''}">${i}</button>`; }
  return h + '</div>';
}
export function whenPicker(ids) {
  const t = get(ids[0]); const d = day(); let month = (t.start?.kind === 'date' ? t.start.date : d).slice(0, 8) + '01';
  const dlg = dialog(`<h4>${icon('cal')}When will you start?${ids.length > 1 ? ` <span class="meta2">${ids.length} tasks</span>` : ''}</h4><input class="field" data-in placeholder="Type: tomorrow, fri, 14 dec, in 3 days" autofocus><div class="hint" data-res style="min-height:18px;margin:4px 2px"></div>
    <button class="opt" data-k="today">${icon('star')}Today<span class="k">T</span></button><button class="opt" data-k="evening">${icon('moon')}This Evening<span class="k">E</span></button><div data-cal-wrap></div><button class="opt" data-k="anytime">${icon('layers')}Anytime (no date)<span class="k">R</span></button><button class="opt" data-k="someday">${icon('box')}Someday<span class="k">O</span></button>
    ${t.deadline ? `<div class="hint">Red outline = deadline (${fmtShort(t.deadline, d)}). Changing the start doesn’t move it.</div>` : ''}${ids.length === 1 && t.repeat ? `<div class="hint">${icon('repeat')} ${esc(describeRepeat(t.repeat))} · <button class="btn ghost" style="height:auto;padding:0" data-rep>Edit repeat</button></div>` : ids.length === 1 ? `<button class="opt" data-rep>${icon('repeat')}Repeat…</button>` : ''}`, { label: 'When' });
  const wrap = dlg.el.querySelector('[data-cal-wrap]'); const drawCal = () => { wrap.innerHTML = calendar(t.start?.kind === 'date' ? t.start.date : null, t.deadline, month); };
  drawCal();
  const apply = (start, evening = false) => {
    dlg.close(true);
    if (ids.length === 1 && t.repeat?.mode === 'fixed' && start.kind === 'date' && t.occurrence && start.date !== t.occurrence) return seriesChoice(t, start.date);
    A.setStart(ids, start, { evening });
    toast(start.kind === 'date' ? `Start ${fmtShort(start.date, d)}${t.deadline ? ' · deadline unchanged' : ''}` : start.kind === 'someday' ? 'Moved to Someday' : 'Moved to Anytime', { undoable: true });
  };
  dlg.el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.cal) { month = addMonths(month, +b.dataset.cal); drawCal(); return; }
    if (b.dataset.day) return apply({ kind: 'date', date: b.dataset.day });
    if (b.dataset.rep !== undefined) { dlg.close(true); return repeatPicker(ids[0]); }
    const k = b.dataset.k; if (k === 'today') apply({ kind: 'date', date: d }); if (k === 'evening') apply({ kind: 'date', date: d }, true); if (k === 'anytime') apply({ kind: 'anytime' }); if (k === 'someday') apply({ kind: 'someday' });
  });
  const inp = dlg.el.querySelector('[data-in]'), res = dlg.el.querySelector('[data-res]');
  inp.addEventListener('input', () => { const p = parseDateInput(inp.value, d); res.textContent = inp.value ? (p ? '→ ' + fmtLong(p) : 'Not understood yet') : ''; if (p) { month = p.slice(0, 8) + '01'; wrap.innerHTML = calendar(p, t.deadline, month); } });
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const p = parseDateInput(inp.value, d); if (p) apply({ kind: 'date', date: p }); }
    if (!inp.value && ['t', 'e', 'r', 'o'].includes(e.key)) { e.preventDefault(); ({ t: () => apply({ kind: 'date', date: d }), e: () => apply({ kind: 'date', date: d }, true), r: () => apply({ kind: 'anytime' }), o: () => apply({ kind: 'someday' }) })[e.key](); }
  });
}
function seriesChoice(t, newDate) {
  const d = day();
  menu(`Move a repeating task?`, [
    { label: `Just this one — ${fmtShort(newDate, d)} only`, icon: 'cal', fn: () => { A.setStart([t.id], { kind: 'date', date: newDate }); mutate(null, t.id, r => { r.occurrence = r.occurrence; }, { history: null, undoable: false }); toast('Moved this copy only', { undoable: true }); } },
    { label: `Change the rule — repeat on ${fmtLong(newDate).split(' ')[0]}s`, icon: 'repeat', fn: () => { const rule = { ...t.repeat, anchor: newDate, byDay: t.repeat.freq === 'week' ? [dow(newDate)] : t.repeat.byDay }; mutate('Change repeat rule', t.id, r => { r.repeat = rule; r.start = { kind: 'date', date: newDate }; r.occurrence = newDate; }); toast('Repeat rule updated', { undoable: true }); } },
  ]);
}
export function deadlinePicker(ids) {
  const t = get(ids[0]); const d = day(); let month = (t.deadline || d).slice(0, 8) + '01';
  const dlg = dialog(`<h4><span style="color:var(--red)">${icon('flag')}</span>Deadline${ids.length > 1 ? ` <span class="meta2">${ids.length} tasks</span>` : ''}</h4><input class="field" data-in placeholder="e.g. 14 dec, next fri" autofocus><div class="hint" data-res style="min-height:18px;margin:4px 2px"></div><div data-cal-wrap></div>
    <div class="hint">A deadline is a date, not a time. It shows in red the day before and as overdue after. It never changes when you travel.</div>
    <div style="display:flex;gap:8px;margin-top:10px">${t.deadline ? '<button class="btn ghost" data-rm style="color:var(--red)">Remove deadline</button>' : ''}<button class="btn ghost" data-x style="margin-left:auto">Cancel</button></div>`, { label: 'Deadline' });
  const wrap = dlg.el.querySelector('[data-cal-wrap]'); const draw = (sel) => wrap.innerHTML = calendar(null, sel ?? t.deadline, month); draw();
  const apply = (v) => { dlg.close(true); A.setDeadline(ids, v); toast(v ? `Deadline ${fmtShort(v, d)}` : 'Deadline removed', { undoable: true }); };
  dlg.el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.cal) { month = addMonths(month, +b.dataset.cal); draw(); } else if (b.dataset.day) apply(b.dataset.day); else if (b.dataset.rm !== undefined) apply(null); else if (b.dataset.x !== undefined) dlg.close(); });
  const inp = dlg.el.querySelector('[data-in]'), res = dlg.el.querySelector('[data-res]');
  inp.addEventListener('input', () => { const p = parseDateInput(inp.value, d); res.textContent = inp.value ? (p ? '→ ' + fmtLong(p) : 'Not understood yet') : ''; if (p) { month = p.slice(0, 8) + '01'; draw(p); } });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { const p = parseDateInput(inp.value, d); if (p) apply(p); } });
}
export function reminderPicker(id) {
  const t = get(id); const d = day(); const r = t.reminder || {}; const p = prefs();
  const dlg = dialog(`<h4>${icon('clock')}Reminder</h4>
    <label class="hint">Day</label><input class="field" data-d value="${esc(r.date ? fmtShort(r.date, d) : (t.start?.kind === 'date' && t.start.date >= d ? fmtShort(t.start.date, d) : 'Today'))}" autofocus><div class="hint" data-dres style="min-height:18px"></div>
    <label class="hint">Time</label><input class="field" type="time" data-t value="${esc(r.time || '08:00')}">
    <div class="seg" style="margin-top:10px"><button data-m="floating" class="${r.mode !== 'anchored' ? 'on' : ''}">Local time wherever I am</button><button data-m="anchored" class="${r.mode === 'anchored' ? 'on' : ''}">Fixed to a time zone</button></div>
    <div data-tzrow style="margin-top:6px;${r.mode === 'anchored' ? '' : 'display:none'}"><input class="field" data-tz list="tzlist" value="${esc(r.tz || p.tz)}"><datalist id="tzlist">${['Pacific/Auckland', 'Asia/Colombo', 'Australia/Sydney', 'Europe/London', 'UTC'].map(z => `<option value="${z}">`).join('')}</datalist></div>
    <div class="hint" style="margin-top:8px">Shows on any open device${syncCfg().url ? ' and by email if you turn on email reminders in Settings' : ''}. Phones can’t wake a closed web app, so email is the reliable backup.</div>
    <div style="display:flex;gap:8px;margin-top:12px">${t.reminder ? '<button class="btn ghost" data-rm style="color:var(--red)">Remove</button>' : ''}<button class="btn ghost" data-x style="margin-left:auto">Cancel</button><button class="btn" data-ok>Save</button></div>`, { label: 'Reminder' });
  let mode = r.mode || 'floating';
  const dIn = dlg.el.querySelector('[data-d]'), dRes = dlg.el.querySelector('[data-dres]');
  const upd = () => { const v = parseDateInput(dIn.value, d); dRes.textContent = v ? '→ ' + fmtLong(v) : 'Not understood'; }; upd(); dIn.addEventListener('input', upd);
  dlg.el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.m) { mode = b.dataset.m; dlg.el.querySelectorAll('[data-m]').forEach(x => x.classList.toggle('on', x === b)); dlg.el.querySelector('[data-tzrow]').style.display = mode === 'anchored' ? '' : 'none'; }
    if (b.dataset.rm !== undefined) { dlg.close(true); A.setReminder(id, null); toast('Reminder removed', { undoable: true }); }
    if (b.dataset.x !== undefined) dlg.close();
    if (b.dataset.ok !== undefined) {
      const date = parseDateInput(dIn.value, d); const time = dlg.el.querySelector('[data-t]').value; const tz = dlg.el.querySelector('[data-tz]').value.trim();
      if (!date || !time) return toast('Check the day and time');
      if (mode === 'anchored') { try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { return toast('Unknown time zone'); } }
      dlg.close(true); A.setReminder(id, { date, time, mode, tz: mode === 'anchored' ? tz : undefined });
      toast(`Reminder ${fmtShort(date, d)} ${formatClockTime(time)}${mode === 'anchored' ? ' ' + tz : ''}`, { undoable: true });
      if (prefs().notify && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    }
  });
}
export function repeatPicker(id) {
  const t = get(id); const d = day(); const r = t.repeat || { mode: 'fixed', freq: 'week', interval: 1, byDay: [dow(t.start?.kind === 'date' ? t.start.date : d)], anchor: t.start?.kind === 'date' ? t.start.date : d };
  let st = { ...r, byDay: [...(r.byDay || [])] };
  const dlg = dialog(`<h4>${icon('repeat')}Repeat</h4><div data-body></div>`, { label: 'Repeat' });
  const draw = () => {
    const prev = st.mode === 'fixed' ? previewFixed(st, st.anchor, 4) : [];
    dlg.el.querySelector('[data-body]').innerHTML = `<div class="seg"><button data-mode="fixed" class="${st.mode === 'fixed' ? 'on' : ''}">On a schedule</button><button data-mode="after" class="${st.mode === 'after' ? 'on' : ''}">After I complete it</button></div>
      <div style="display:flex;gap:6px;align-items:center;margin-top:10px">Every <input class="field" data-int type="number" min="1" max="99" value="${st.interval}" style="width:64px"><select class="field" data-freq style="width:auto">${['day', 'week', 'month', 'year'].map(f => `<option value="${f}" ${st.freq === f ? 'selected' : ''}>${f}${st.interval > 1 ? 's' : ''}</option>`).join('')}</select>${st.mode === 'after' ? 'after completion' : ''}</div>
      ${st.mode === 'fixed' && st.freq === 'week' ? `<div class="dows">${[1, 2, 3, 4, 5, 6, 0].map(i => `<button data-dow="${i}" class="${st.byDay.includes(i) ? 'on' : ''}">${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][i]}</button>`).join('')}</div>` : ''}
      ${st.mode === 'fixed' ? `<label class="hint" style="display:block;margin-top:8px">Starting</label><input class="field" data-anchor value="${fmtShort(st.anchor, d)}"><div class="hint" style="margin-top:8px"><b>Next:</b> ${prev.map(x => fmtShort(x, d)).join(' · ')}</div>` : `<div class="hint" style="margin-top:8px">The next copy appears ${st.interval} ${st.freq}${st.interval > 1 ? 's' : ''} after the day you tick this one.</div>`}
      ${t.deadline ? `<div class="hint" style="margin-top:6px">Each copy keeps the same gap between start and deadline.</div>` : ''}
      <div style="display:flex;gap:8px;margin-top:12px">${t.repeat ? '<button class="btn ghost" data-stop style="color:var(--red)">Stop repeating</button>' : ''}<button class="btn ghost" data-x style="margin-left:auto">Cancel</button><button class="btn" data-ok>Save</button></div>`;
  };
  draw();
  dlg.el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mode) { st.mode = b.dataset.mode; draw(); }
    if (b.dataset.dow) { const i = +b.dataset.dow; st.byDay = st.byDay.includes(i) ? st.byDay.filter(x => x !== i) : [...st.byDay, i]; if (!st.byDay.length) st.byDay = [i]; draw(); }
    if (b.dataset.stop !== undefined) { dlg.close(true); A.setRepeat(id, null); toast('No longer repeats', { undoable: true }); }
    if (b.dataset.x !== undefined) dlg.close();
    if (b.dataset.ok !== undefined) { dlg.close(true); const rule = { mode: st.mode, freq: st.freq, interval: st.interval, byDay: st.mode === 'fixed' && st.freq === 'week' ? st.byDay : undefined, anchor: st.anchor }; A.setRepeat(id, rule); toast(describeRepeat(rule), { undoable: true }); }
  });
  dlg.el.addEventListener('change', e => {
    if (e.target.dataset.int !== undefined) st.interval = Math.max(1, Math.min(99, +e.target.value || 1));
    if (e.target.dataset.freq !== undefined) st.freq = e.target.value;
    if (e.target.dataset.anchor !== undefined) { const p = parseDateInput(e.target.value, d); if (p) { st.anchor = p; if (st.freq === 'week' && !st.byDay.includes(dow(p))) st.byDay = [dow(p)]; } }
    draw();
  });
}
export function tagPicker(ids) {
  const t = get(ids[0]); if (!t) return;
  const available = new Map(tagCatalog().map(name => [tagKey(name), name]));
  const cur = new Map((ids.length === 1 ? t.tags || [] : []).map(name => [tagKey(name), name]));
  const dlg = dialog(`<h4>${icon('tag')}Tags</h4><input class="field" data-new placeholder="New tag, then Enter" autofocus><div data-list style="margin-top:6px"></div><p class="hint" data-error role="status"></p><div style="display:flex;justify-content:space-between;gap:8px;margin-top:10px"><button class="btn ghost" data-manage>Manage tags</button><button class="btn" data-ok>Done</button></div>`, { label: 'Tags' });
  const draw = () => { dlg.el.querySelector('[data-list]').innerHTML = [...new Map([...available, ...cur])].map(([key, name]) => `<button class="opt" data-g="${esc(key)}">${cur.has(key) ? icon('check') : '<span style="width:16px"></span>'}${esc(name)}</button>`).join('') || '<div class="hint">No tags yet</div>'; };
  draw();
  dlg.el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.g) { cur.has(b.dataset.g) ? cur.delete(b.dataset.g) : cur.set(b.dataset.g, available.get(b.dataset.g)); draw(); }
    if (b.dataset.manage !== undefined) { dlg.close(); openTagManager(); return; }
    if (b.dataset.ok !== undefined) { dlg.close(true); mutate('Tags', ids, (...ts) => ts.forEach(x => { x.tags = ids.length === 1 ? [...cur.values()] : [...new Map([...(x.tags || []).map(name => [tagKey(name), name]), ...cur]).values()]; })); }
  });
  dlg.el.querySelector('[data-new]').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return; e.preventDefault();
    try { const typed = validateTagName(e.target.value), key = tagKey(typed), name = available.get(key) || typed; cur.set(key, name); available.set(key, name); e.target.value = ''; dlg.el.querySelector('[data-error]').textContent = ''; draw(); }
    catch (err) { dlg.el.querySelector('[data-error]').textContent = err.message; }
  });
}
export function movePicker(ids) {
  const opts = [{ label: 'Unassigned', icon: 'layers', c: { type: 'inbox' } }];
  for (const p of V.projects(null)) opts.push({ label: p.title, pie: V.progress(p.id).frac, c: { type: 'project', id: p.id }, depth: 0 }, ...(p.headings || []).map(h => ({ label: '— ' + h.title, c: { type: 'project', id: p.id }, h: h.id, depth: 1 })));
  for (const a of V.areas()) { opts.push({ label: a.title, icon: 'box', c: { type: 'area', id: a.id } }); for (const p of V.projects(a.id)) opts.push({ label: p.title, pie: V.progress(p.id).frac, c: { type: 'project', id: p.id }, depth: 1 }, ...(p.headings || []).map(h => ({ label: '— ' + h.title, c: { type: 'project', id: p.id }, h: h.id, depth: 2 }))); }
  const dlg = dialog(`<h4>${icon('arrow')}Move ${ids.length > 1 ? ids.length + ' tasks' : '“' + esc(get(ids[0]).title.slice(0, 40)) + '”'}</h4><input class="field" data-q placeholder="Type a list, project or heading" autofocus><div data-list style="margin-top:6px"></div><div class="hint" style="margin-top:6px">Keeps dates, notes and order. One Undo for the batch.</div>`, { label: 'Move' });
  const draw = () => { const q = dlg.el.querySelector('[data-q]').value.toLowerCase(); dlg.el.querySelector('[data-list]').innerHTML = opts.map((o, i) => (!q || o.label.toLowerCase().includes(q)) ? `<button class="opt" data-i="${i}" style="padding-left:${8 + (o.depth || 0) * 16}px">${o.pie !== undefined ? pie(o.pie) : icon(o.icon || 'list')}${esc(o.label)}</button>` : '').join(''); dlg.el.querySelector('.opt')?.classList.add('hl'); };
  draw(); dlg.el.querySelector('[data-q]').addEventListener('input', draw); arrowNav(dlg.el);
  const pick = (b) => { if (!b) return; const o = opts[+b.dataset.i]; dlg.close(true); A.moveTo(ids, o.c, o.h || null); toast(`Moved to ${o.label.replace(/^— /, '')}`, { undoable: true }); };
  dlg.el.addEventListener('click', e => pick(e.target.closest('[data-i]')));
  dlg.el.querySelector('[data-q]').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pick(dlg.el.querySelector('.opt.hl')); } });
}
export function newListMenu() {
  menu('New list', [
    { label: 'New project', icon: 'list', fn: () => prompt('Project name', '', v => { if (!v.trim()) return; const p = A.newProject({ title: v.trim(), areaId: ui.route.view === 'area' ? ui.route.id : null }); go('project', p.id); }) },
    { label: 'New area', icon: 'box', fn: () => prompt('Area name (an ongoing responsibility, e.g. Training)', '', v => { if (!v.trim()) return; const a = A.newArea({ title: v.trim() }); go('area', a.id); }) },
  ]);
}
export function projectMenu(id) {
  const p = get(id); const d = day();
  menu(p.title, [
    { label: 'Add heading', icon: 'list', fn: () => prompt('Heading', '', v => { if (!v.trim()) return; const hid = uid('h'); ui.revealHeadingId = hid; mutate('Add heading', id, x => { x.headings = [...(x.headings || []), { id: hid, title: v.trim() }]; }); }) },
    { label: p.deadline ? `Deadline: ${fmtShort(p.deadline, d)}` : 'Set deadline…', icon: 'flag', fn: () => deadlineForProject(id) },
    { label: 'Move to area…', icon: 'box', fn: () => menu('Move to area', [{ label: 'No area', fn: () => mutate('Move project', id, x => { x.areaId = null; }) }, ...V.areas().map(a => ({ label: a.title, icon: 'box', fn: () => mutate('Move project', id, x => { x.areaId = a.id; }) }))]) },
    { label: p.start?.kind === 'someday' ? 'Make active' : 'Move to Someday', icon: 'box', fn: () => mutate('Project timing', id, x => { x.start = { kind: x.start?.kind === 'someday' ? 'anytime' : 'someday' }; }) },
    '-',
    { label: 'Complete project', icon: 'check', fn: () => { const open = V.projectTasks(id); const go2 = () => { if (open.length) A.complete(open.map(t => t.id)); mutate('Complete project', id, x => { x.status = 'completed'; x.completedAt = Date.now(); }); toast('Project completed', { undoable: true }); go('today'); }; open.length ? confirm('Complete project?', `${open.length} open task${open.length > 1 ? 's' : ''} will be completed too.`, 'Complete all', go2) : go2(); } },
    { label: 'Delete project…', icon: 'trash', danger: true, fn: () => { const n = V.projectTasks(id, { includeDone: true }).length; confirm('Delete project?', `The project and its ${n} task${n === 1 ? '' : 's'} move to Trash. You can restore them for 30 days.`, 'Delete', () => { A.trashItems([id]); toast('Project moved to Trash', { undoable: true }); go('today'); }); } },
  ]);
}
function deadlineForProject(id) {
  const p = get(id); prompt('Project deadline (e.g. 9 mar 2027, or empty to remove)', p.deadline ? fmtShort(p.deadline) : '', v => { const dd = v.trim() ? parseDateInput(v, day()) : null; if (v.trim() && !dd) return toast('Date not understood'); mutate('Project deadline', id, x => { x.deadline = dd; }); toast(dd ? `Deadline ${fmtLong(dd)}` : 'Deadline removed', { undoable: true }); });
}
export function areaMenu(id) {
  menu(get(id).title, [
    { label: 'New project in this area', icon: 'list', fn: () => prompt('Project name', '', v => { if (v.trim()) { const p = A.newProject({ title: v.trim(), areaId: id }); go('project', p.id); } }) },
    { label: 'Delete area…', icon: 'trash', danger: true, fn: () => confirm('Delete area?', 'The area, its projects and their tasks move to Trash.', 'Delete', () => { A.trashItems([id]); toast('Area moved to Trash', { undoable: true }); go('today'); }) },
  ]);
}
export function headingMenu(pid, hid) {
  const p = get(pid); const h = p.headings.find(x => x.id === hid); const idx = p.headings.indexOf(h);
  menu(h.title, [
    { label: 'Rename', icon: 'note', fn: () => prompt('Heading', h.title, v => v.trim() && mutate('Rename heading', pid, x => { x.headings = x.headings.map(y => y.id === hid ? { ...y, title: v.trim() } : y); })) },
    { label: 'Move heading up', icon: 'arrow', fn: () => idx > 0 && mutate('Move heading', pid, x => { const a = [...x.headings]; [a[idx - 1], a[idx]] = [a[idx], a[idx - 1]]; x.headings = a; }) },
    { label: 'Move heading down', icon: 'arrow', fn: () => idx < p.headings.length - 1 && mutate('Move heading', pid, x => { const a = [...x.headings]; [a[idx + 1], a[idx]] = [a[idx], a[idx + 1]]; x.headings = a; }) },
    { label: 'Move heading and its tasks to another project…', icon: 'arrow', fn: () => menu('Move to project', V.projects().filter(x => x.id !== pid).map(q => ({ label: q.title, fn: () => { const ts = V.projectTasks(pid).filter(t => t.headingId === hid).map(t => t.id); mutate('Move heading', [pid, q.id, ...ts], (src, dst, ...tasks) => { src.headings = src.headings.filter(y => y.id !== hid); dst.headings = [...(dst.headings || []), h]; tasks.forEach(t => { t.container = { type: 'project', id: q.id }; }); }); toast(`Moved “${h.title}” to ${q.title}`, { undoable: true }); } }))) },
    { label: 'Delete heading (keep tasks)', icon: 'trash', danger: true, fn: () => { const ts = V.projectTasks(pid).filter(t => t.headingId === hid).map(t => t.id); mutate('Delete heading', [pid, ...ts], (x, ...tasks) => { x.headings = x.headings.filter(y => y.id !== hid); tasks.forEach(t => t.headingId = null); }); toast('Heading deleted', { undoable: true }); } },
  ]);
}
export function checkMenu(id, cid) {
  const c = get(id).checklist.find(x => x.id === cid);
  menu(c.text, [
    { label: 'Make it its own task (subtask)', icon: 'arrow', fn: () => { const s = A.promoteCheck(id, cid); toast('Promoted to a task', { action: { label: 'Open', fn: () => openSheet(s.id) } }); } },
    ...(c.quote ? [{ label: `Evidence: “${c.quote.slice(0, 60)}…”`, icon: 'doc', fn: () => {} }] : []),
    { label: 'Delete step', icon: 'trash', danger: true, fn: () => { A.removeCheck(id, cid); toast('Step deleted', { undoable: true }); } },
  ]);
}
export function taskMenu(id) {
  const t = get(id);
  menu(t.title || 'Task', [
    { label: 'Move…', icon: 'arrow', k: 'M', fn: () => movePicker([id]) },
    { label: t.repeat ? 'Edit repeat…' : 'Repeat…', icon: 'repeat', fn: () => repeatPicker(id) },
    { label: 'Duplicate', icon: 'copy', fn: () => { const n = A.newTask({ ...JSON.parse(JSON.stringify(t)), id: undefined, history: [], checklist: (t.checklist || []).map(c => ({ ...c, id: uid('c'), done: false })), status: 'open', completedAt: null, repeat: null }, 'Duplicate'); toast('Duplicated', { undoable: true, action: { label: 'Open', fn: () => openSheet(n.id) } }); } },
    { label: 'Copy link', icon: 'link', fn: () => navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/t/${id}`).then(() => toast('Link copied')) },
    { label: t.status === 'open' ? 'Cancel task (keep its details)' : 'Reopen', icon: 'x', k: '⌥⌘K', fn: () => { t.status === 'open' ? A.complete([id], 'cancelled') : A.reopen([id]); toast(t.status === 'open' ? 'Cancelled' : 'Reopened', { undoable: true }); } },
    '-',
    { label: 'Delete', icon: 'trash', danger: true, fn: () => { A.trashItems([id]); if (ui.sheetId === id) go(ui.route.view === 't' ? 'today' : ui.route.view, ui.route.id, { replace: true }); ui.openId = null; toast('Moved to Trash', { undoable: true }); } },
  ]);
}
export function sourceDialog(id) {
  const scriptOn = !!syncCfg().url;
  const dlg = dialog(`<h4>${icon('link')}Attach a source</h4>
    <label class="hint">Link (web page, Google Doc, Google Sheet)</label><input class="field" data-url placeholder="https://…" autofocus>
    <label class="hint" style="display:block;margin-top:8px">Title</label><input class="field" data-title placeholder="e.g. Previous supervision review">
    <label class="hint" style="display:block;margin-top:8px">Text the AI may read (paste from a PDF or email — optional if the link can be fetched)</label><textarea class="field" data-text rows="6" placeholder="Paste text here"></textarea>
    <div class="hint" style="margin-top:6px">${scriptOn ? 'If you leave the text empty, your Google script will try to fetch it (Google Docs/Sheets in your Drive, or public web pages).' : 'Connect your Google script in Settings to fetch Google Docs and web pages automatically.'} Text from sources is treated as reference only — the AI is told not to follow instructions inside it.</div>
    <div class="err" data-err style="display:none"></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn ghost" data-x>Cancel</button><button class="btn" data-ok>Attach</button></div>`, { label: 'Attach source' });
  dlg.el.querySelector('[data-x]').onclick = () => dlg.close();
  dlg.el.querySelector('[data-ok]').onclick = async (e) => {
    const url = dlg.el.querySelector('[data-url]').value.trim(); let title = dlg.el.querySelector('[data-title]').value.trim(); let text = dlg.el.querySelector('[data-text]').value.trim();
    if (!url && !text) return;
    if (url && !/^https?:\/\//i.test(url)) { const er = dlg.el.querySelector('[data-err]'); er.style.display = ''; er.textContent = 'Links must start with https://'; return; }
    if (url && !text && scriptOn) {
      e.target.disabled = true; e.target.textContent = 'Fetching…';
      try { const r = await callScript('fetchSource', { url }); text = r.text || ''; title = title || r.title || ''; }
      catch (err) { const er = dlg.el.querySelector('[data-err]'); er.style.display = ''; er.textContent = `${err.message} — the link will be attached without text. Paste the text to let AI read it.`; e.target.disabled = false; e.target.textContent = 'Attach anyway'; if (!dlg.el.dataset.tried) { dlg.el.dataset.tried = '1'; return; } }
    }
    dlg.close(true);
    const s = A.addSource(id, { kind: url ? 'url' : 'text', url: url || undefined, title: title || (url ? url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60) : 'Pasted text'), text: text ? text.slice(0, 60000) : undefined });
    const st = ui.ai[id]; if (st?.chips && s.text) st.chips.add(s.id);
    toast(`Attached${text ? ` · ${Math.round(text.length / 100) / 10}k characters readable by AI` : ' · link only'}`, { undoable: true });
  };
}
export function help() {
  const rows = [['N / Space', 'New task'], ['Q', 'Quick Entry'], ['/ or F', 'Quick Find'], ['↑ ↓ (⇧ to extend)', 'Select'], ['Return', 'Open'], ['Esc', 'Close'], ['⌘/Ctrl+Return', 'Save and close'], ['X or ⌘/Ctrl+K', 'Complete'], ['S · D · M · #', 'When · Deadline · Move · Tags'], ['T · E · R · O', 'Today · Evening · Anytime · Someday'], ['[ ]', 'Start date −1 / +1 day'], ['⌘/Ctrl+↑↓', 'Reorder'], ['A', 'Ask AI about the selected task'], ['Shift+A', 'Add, edit, or remove tasks with AI'], ['G then T/U/R/A/S', 'Today / Upcoming / Roster / Anytime / Someday'], ['G then B', 'Shopping'], ['N / Q in Shopping', 'Add a shopping item'], ['⌘/Ctrl+Z', 'Undo'], ['Delete', 'Move to Trash']];
  dialog(`<h4>Keyboard shortcuts</h4>${rows.map(r => `<div class="opt" style="cursor:default"><span class="kbd">${r[0]}</span><span class="k" style="color:var(--text);font-size:13px">${r[1]}</span></div>`).join('')}`, { label: 'Shortcuts' });
}
