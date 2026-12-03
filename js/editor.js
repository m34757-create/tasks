// Task editor: one component, two sizes (inline in the list, or the full note sheet),
// plus the AI panel. Both sizes edit the same record.
import { store, get, mutate, beginEdit, endEdit } from './store.js';
import * as A from './actions.js';
import * as V from './views.js';
import { ui, prefs } from './state.js';
import { icon, pie } from './icons.js';
import { esc, debounce, similarity } from './util.js';
import { todayStr, fmtShort, fmtLong, daysBetween } from './tz.js';
import { describe as describeRepeat } from './repeat.js';
import { render, toast, openSheet, closeSheet, openInline, closeInline, focusRow, isPhone, autoGrow } from './app.js';
import * as D from './dialogs.js';
import { suggestSteps, chatgptPacket, parseImported, aiCfg, PROVIDERS } from './ai.js';
import { callScript, cfg as syncCfg } from './sync.js';
import { openNote, chooseNoteFiles, noteSummary } from './drive-notes.js';
import { stripManagedLinks } from './markdown.js';
import { formatClockTime } from './task-title.js';

const $ = (s, r = document) => r.querySelector(s);
const day = () => todayStr(prefs().tz);
const link = (id) => `${location.origin}${location.pathname}#/t/${id}`;

function pills(t, big) {
  const d = day(); let h = '';
  if (t.start?.kind === 'date') h += `<button class="pill" data-ed="when">${t.start.date <= d ? (t.evening ? icon('moon') + 'This Evening' : `<span style="color:var(--c-today)">${icon('star')}</span>Today`) : icon('cal') + 'Start ' + fmtShort(t.start.date, d)}</button>`;
  else if (t.start?.kind === 'someday') h += `<button class="pill" data-ed="when"><span style="color:var(--c-some)">${icon('box')}</span>Someday</button>`;
  if (t.deadline) { const L = V.deadlineLabel(t.deadline, d); h += `<button class="pill red" data-ed="deadline">${icon('flag')}${L.text && L.cls === 'over' ? L.text : 'Deadline ' + fmtShort(t.deadline, d)}</button>`; }
  if (t.reminder) h += `<button class="pill" data-ed="reminder">${icon('clock')}${fmtShort(t.reminder.date, d)} ${esc(formatClockTime(t.reminder.time))}${t.reminder.mode === 'anchored' ? ' ' + esc(t.reminder.tz.split('/').pop()) : ''}</button>`;
  if (t.repeat) h += `<button class="pill" data-ed="repeat">${icon('repeat')}${esc(describeRepeat(t.repeat))}</button>`;
  (t.tags || []).forEach(g => h += `<button class="tagp" data-ed="tags">${esc(g)}</button>`);
  return h;
}
function tools(t) {
  return `<span class="edicons">
    <button class="iconbtn" data-ed="when" title="When (S)" aria-label="When">${icon('cal')}</button>
    <button class="iconbtn" data-ed="deadline" title="Deadline (D)" aria-label="Deadline">${icon('flag')}</button>
    <button class="iconbtn" data-ed="reminder" title="Reminder" aria-label="Reminder">${icon('clock')}</button>
    <button class="iconbtn" data-ed="tags" title="Tags (#)" aria-label="Tags">${icon('tag')}</button>
    <button class="iconbtn" data-ed="addcheck" title="Add checklist step" aria-label="Add checklist step">${icon('list')}</button>
    <button class="iconbtn" data-ed="source" title="Attach source" aria-label="Attach source">${icon('link')}</button>
    <button class="iconbtn" data-ed="more" title="More" aria-label="More">${icon('more')}</button>
    <button class="iconbtn ai" data-ed="ask" title="Ask AI (A)" aria-label="Ask AI">${icon('ask')}<span class="hide-phone">Ask</span></button></span>`;
}
function checklist(t, big) {
  let h = '';
  for (const c of t.checklist || []) {
    const src = c.sourceId ? (t.sources || []).find(s => s.id === c.sourceId) : null;
    const done = V.checklistDone(c);
    h += `<div class="ci ${done ? 'done' : ''} ${c.fresh ? 'fresh' : ''}" data-cid="${c.id}"><input type="checkbox" ${done ? 'checked' : ''} aria-label="${esc(c.text)}" data-ck="${c.id}"><input class="ct" data-key="ct-${c.id}" data-ctext="${c.id}" value="${esc(c.text)}" aria-label="Step">${src ? `<span class="src" title="${esc(c.quote || '')}">${icon('doc')}${esc(src.title || 'source')}</span>` : ''}${c.by === 'ai' ? `<span class="meta2" title="Suggested by AI, accepted by you">AI</span>` : ''}${c.promotedTo && get(c.promotedTo) ? `<button class="src" data-open="${c.promotedTo}">${icon('arrow')}task</button>` : ''}<button class="iconbtn step-note ${noteSummary(t.id, c.id).enabled ? 'has-note' : ''}" data-ed="cknote" data-cid="${c.id}" aria-label="Note for ${esc(c.text)}" title="Step note">${icon('note')}</button><button class="iconbtn x" data-ed="ckmenu" data-cid="${c.id}" aria-label="Step options">${icon('more')}</button></div>`;
  }
  h += `<div class="ci add"><span style="width:14px"></span><input class="ct" data-key="newck-${t.id}" data-newck="${t.id}" placeholder="Add a step…" aria-label="Add a checklist step"></div>`;
  return `<div class="ck">${h}</div>`;
}
function sourcesBlock(t, big) {
  const ss = t.sources || []; if (!ss.length) return '';
  if (!big) return `<div style="margin:6px 0 0 26px;display:flex;gap:6px;flex-wrap:wrap">${ss.map(s => s.url ? `<a class="src" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${icon(s.text ? 'doc' : 'link')}${esc(s.title || s.url)}</a>` : `<span class="src">${icon('doc')}${esc(s.title)}</span>`).join('')}</div>`;
  return `<h3>Sources</h3>${ss.map(s => `<div class="srcrow">${icon(s.text ? 'doc' : 'link')}<span class="s">${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a>` : esc(s.title)}<span class="meta2"> · ${s.text ? `${Math.round(s.text.length / 100) / 10}k characters available to AI` : 'link only — AI can’t read it'}</span></span><button class="iconbtn" data-ed="rmsrc" data-sid="${s.id}" aria-label="Remove source">${icon('x')}</button></div>`).join('')}`;
}
function compactNote(t) {
  const summary = noteSummary(t.id), text = stripManagedLinks(t.note || '').replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim();
  const problem = ['conflict', 'missing', 'error'].includes(summary.status);
  return `<div class="compact-note">${text ? `<span class="note-summary">${esc(text.slice(0, 150))}</span>` : ''}<button data-ed="note" class="${problem ? 'note-warning' : ''}">${icon('note')}${problem ? 'Review note' : summary.enabled ? 'Open note' : 'Add note'}</button><button data-ed="file">${icon('plus')}Attach file</button></div>`;
}
export function inline(t) {
  return `<div class="ed" id="ed-${t.id}" data-ed-id="${t.id}" role="group" aria-label="Edit ${esc(t.title)}">
    <div class="head"><input type="checkbox" class="cb" aria-label="Complete" data-eddone="${t.id}" ${t.status !== 'open' ? 'checked' : ''}>
    <textarea class="ttl" rows="1" data-key="ttl-${t.id}" data-ttl="${t.id}" placeholder="New task" aria-label="Title">${esc(t.title)}</textarea>
    <button class="iconbtn" data-ed="expand" title="Open full note" aria-label="Open full note">${icon('expand')}</button></div>
    ${compactNote(t)}
    ${(t.checklist || []).length || ui.ai[t.id]?.addingCheck ? checklist(t) : ''}
    <div class="edfoot">${pills(t)}${tools(t)}</div>${askPanel(t)}</div>`;
}
export function sheet(id) {
  const t = get(id) || store.recs.get(id);
  if (!t || t.deleted) return `<aside class="sheet"><div class="crumb"><button class="iconbtn" data-ed="close">${icon('back')}Back</button></div><div class="empty">${icon('warn')}<b>Task not found</b><div class="hint">It may have been deleted, or this device hasn’t synced yet.</div></div></aside>`;
  const d = day(); const c = t.container || { type: 'inbox' };
  const where = c.type === 'inbox' ? `<a href="#/anytime">Anytime</a>` : (() => { const p = get(c.id); if (!p) return 'Anytime'; const a = p.areaId && get(p.areaId); const hd = (p.headings || []).find(h => h.id === t.headingId); return `${a ? `<a href="#/area/${a.id}">${esc(a.title)}</a> ${icon('chev')} ` : ''}<a href="#/${p.kind}/${p.id}">${esc(p.title)}</a>${hd ? ` ${icon('chev')} ${esc(hd.title)}` : ''}`; })();
  const parent = t.parentId && get(t.parentId);
  const hist = (t.history || []).slice().reverse().slice(0, 30);
  return `<aside class="sheet" data-ed-id="${t.id}" role="dialog" aria-label="${esc(t.title)}">
    <div class="crumb"><button class="iconbtn hide-desk" data-ed="close" aria-label="Back">${icon('back')}</button>${where}<span class="sp"><button class="iconbtn" data-ed="copylink" title="Copy link" aria-label="Copy link">${icon('link')}</button><button class="iconbtn" data-ed="more" aria-label="More">${icon('more')}</button><button class="iconbtn hide-phone" data-ed="close" title="Close (Esc)" aria-label="Close">${icon('collapse')}</button></span></div>
    ${t.trashedAt ? `<div class="banner warn">${icon('trash')}In Trash <button class="btn sec" data-ed="restore">Restore</button></div>` : ''}
    ${parent ? `<div class="hint">Subtask of <a href="#/t/${parent.id}">${esc(parent.title)}</a></div>` : ''}
    <div style="display:flex;gap:10px;align-items:flex-start"><input type="checkbox" class="cb" style="margin-top:6px" aria-label="Complete" data-eddone="${t.id}" ${t.status !== 'open' ? 'checked' : ''}><textarea class="ttl" rows="1" data-key="sttl-${t.id}" data-ttl="${t.id}" placeholder="New task" aria-label="Title">${esc(t.title)}</textarea></div>
    <div class="edfoot" style="margin-left:0">${pills(t, true)}</div>
    <div class="edfoot hide-phone" style="margin-left:0">${tools(t)}</div>
    ${askPanel(t, true)}
    ${compactNote(t)}
    <h3>Checklist${(t.checklist || []).length ? ` <span class="meta2">${(t.checklist || []).filter(V.checklistDone).length}/${t.checklist.length}</span>` : ''}</h3>${checklist(t, true)}
    ${(t.sources || []).length ? `<details class="note-history"><summary>Manage source links</summary>${sourcesBlock(t, true)}</details>` : ''}
    <details class="note-history"><summary>History</summary><div class="hist">${hist.map(h => `<div><time>${new Date(h.t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}</time><span>${esc(h.what)} <span class="meta2">· ${esc(h.who)}${h.device ? ' · ' + esc(h.device) : ''}</span></span></div>`).join('') || '<div class="hint">No history yet</div>'}</div></details>
    <div class="edtools">${tools(t)}</div></aside>`;
}

// ---------------- AI panel ----------------
function aiState(id) { return ui.ai[id] || (ui.ai[id] = { status: 'closed', question: '', chips: null }); }
export function openAsk(id) { const s = aiState(id); s.status = s.result ? 'shown' : 'open'; if (!s.chips) s.chips = new Set((get(id).sources || []).filter(x => x.text).map(x => x.id)); ui.renderNow = true; render(true); requestAnimationFrame(() => $(`[data-ed-id="${id}"] .askrow input`)?.focus()); }
export function closeAsk(id) { if (id && ui.ai[id]) ui.ai[id].status = 'closed'; }
function askPanel(t, big) {
  const s = ui.ai[t.id]; if (!s || s.status === 'closed') return '';
  const c = aiCfg(); const prov = PROVIDERS[c.provider]?.name || c.provider;
  const chips = (t.sources || []).map(x => `<button class="cchip ${s.chips?.has(x.id) ? 'on' : ''}" data-ed="chip" data-sid="${x.id}" ${x.text ? '' : 'disabled title="Link only — paste its text to let AI read it"'}>${s.chips?.has(x.id) ? icon('check') : icon('doc')}${esc(x.title || x.url)}</button>`).join('');
  let h = `<div class="ask" ${big ? 'style="margin-left:0"' : ''}><div class="ctx">Shared with ${esc(c.provider === 'demo' ? 'Demo AI' : prov)}:<span class="cchip on">${icon('check')}This task</span>${t.container?.type === 'project' ? `<button class="cchip ${s.withProject ? 'on' : ''}" data-ed="chipproj">${s.withProject ? icon('check') : icon('plus')}Project note</button>` : ''}${chips}<button class="cchip" data-ed="source">${icon('plus')}Source</button><button class="iconbtn" style="margin-left:auto" data-ed="askclose" aria-label="Close AI panel">${icon('x')}</button></div>`;
  h += `<form class="askrow" data-askform="${t.id}"><input data-key="ask-${t.id}" value="${esc(s.question || 'What do I still need to do?')}" aria-label="Ask about this task"><button class="btn ai" type="submit" ${s.status === 'busy' ? 'disabled' : ''}>${icon('ask')}Ask</button></form>`;
  h += `<div class="meta2" style="margin-top:6px;display:flex;gap:10px;flex-wrap:wrap"><button class="btn ghost" style="height:24px;padding:0" data-ed="copygpt">${icon('copy')}Copy for ChatGPT</button><button class="btn ghost" style="height:24px;padding:0" data-ed="pastegpt">${icon('note')}Paste ChatGPT’s reply</button></div>`;
  if (s.status === 'busy') h += `<div class="thinking" role="status">Reading this task${s.chips?.size ? ` and ${s.chips.size} source${s.chips.size > 1 ? 's' : ''}` : ''}…</div>`;
  if (s.error) h += `<div class="err">${esc(s.error)}</div>`;
  if (s.status === 'paste') h += `<div style="margin-top:8px"><textarea class="field" data-key="paste-${t.id}" data-paste="${t.id}" rows="5" placeholder="Paste ChatGPT’s answer here. Lines starting with “- ” become suggested steps."></textarea><div style="display:flex;gap:6px;margin-top:6px"><button class="btn ai" data-ed="importgpt">Show as suggestions</button><button class="btn ghost" data-ed="askclose">Cancel</button></div></div>`;
  if (s.result) {
    const r = s.result;
    if (r.answer) h += `<div class="answer">${esc(r.answer)}</div>`;
    if (r.missing) h += `<div class="banner warn" style="margin-top:6px">${icon('warn')}${esc(r.missing)}</div>`;
    const pending = r.steps.filter(x => !x.state);
    for (const st of pending) {
      const i = r.steps.indexOf(st);
      h += `<div class="sug" role="group" aria-label="Suggested step, not added"><div class="lab">Suggested step · not added</div><div class="txt">${esc(st.text)}</div>${st.support === 'source' ? `<div class="evd">${icon('doc')} <b>${esc(st.sourceTitle)}:</b> “${esc(st.quote)}”</div>` : st.support === 'claimed' ? `<div class="evd">${icon('doc')} ChatGPT cited <b>${esc(st.sourceTitle)}</b> (not checked)</div>` : `<div class="evd none">Not backed by a source — check before relying on it.</div>`}<div class="acts"><button class="btn ai" data-ed="accept" data-i="${i}">${icon('plus')}Add to checklist</button><button class="btn sec" data-ed="acceptedit" data-i="${i}">Edit</button><button class="btn ghost" data-ed="dismiss" data-i="${i}">Dismiss</button></div></div>`;
    }
    const acc = r.steps.filter(x => x.state === 'accepted').length;
    if (!pending.length) h += `<div class="meta2" style="margin-top:6px">${acc ? `${acc} step${acc > 1 ? 's' : ''} added.` : 'No suggestions left.'}${r.steps.length ? '' : ' The AI had nothing new to add.'}</div>`;
    h += `<div class="meta2" style="margin-top:4px">Based on the note as of ${new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })}${r.via ? ' · ' + esc(r.via) : ''}</div>`;
  }
  return h + '</div>';
}
function ctxFor(t, s) {
  const project = s.withProject && t.container?.type === 'project' ? get(t.container.id) : null;
  return { project, sources: (t.sources || []).filter(x => s.chips?.has(x.id) && x.text), existing: t.checklist || [] };
}
async function runAsk(id) {
  const t = get(id); const s = aiState(id);
  const q = $(`[data-askform="${id}"] input`)?.value || s.question; s.question = q;
  const ctx = ctxFor(t, s);
  if (/\b(NHI|[A-HJ-NP-Z]{3}\d{4}|[A-HJ-NP-Z]{3}\d{2}[A-HJ-NP-Z]{2})\b/.test(t.note + ' ' + ctx.sources.map(x => x.text).join(' ')) && !s.nhiOk) {
    return D.confirm('Possible patient identifier', 'This note or a selected source looks like it contains an NHI number. Keep patient-identifiable information out of AI requests. Send anyway?', 'Send anyway', () => { s.nhiOk = true; runAsk(id); });
  }
  s.status = 'busy'; s.error = null; render(true);
  try { const r = await suggestSteps(t, ctx, q); s.result = { ...r, at: Date.now(), baseNote: t.note, via: aiCfg().provider === 'demo' ? 'demo mode' : aiCfg().model }; s.status = 'shown'; }
  catch (e) { s.error = e.message; s.status = 'open'; }
  ui.renderNow = true; render(true);
  requestAnimationFrame(() => $(`[data-ed-id="${id}"] [data-ed="accept"]`)?.focus());
}
function accept(id, i, text) {
  const s = aiState(id); const st = s.result.steps[i]; if (!st || st.state) return; // accepting twice does nothing
  const t = get(id);
  if ((t.checklist || []).some(c => similarity(c.text, text || st.text) >= 0.85)) { st.state = 'dup'; toast('That step is already in the checklist'); return render(true); }
  st.state = 'accepted';
  const item = A.addCheck(id, text || st.text, { by: 'ai', sourceId: st.sourceId, quote: st.quote, fresh: true }, 'Add AI step');
  toast(`Added 1 step to “${t.title}”`, { undoable: true });
  setTimeout(() => { const x = get(id); if (x) mutate(null, id, r => { r.checklist = r.checklist.map(c => c.id === item.id ? { ...c, fresh: undefined } : c); }, { history: null, undoable: false, silent: true }); }, 4000);
  ui.renderNow = true; render(true);
  requestAnimationFrame(() => ($(`[data-ed-id="${id}"] [data-ed="accept"]`) || $(`[data-ed-id="${id}"] .notes`))?.focus());
}

// ---------------- edits ----------------
const editingIds = new Set();
export function commitEdits() { for (const id of editingIds) endEdit(id); editingIds.clear(); }
document.addEventListener('focusin', (e) => { const id = e.target.dataset?.ttl || e.target.dataset?.note; if (id) { beginEdit(id); editingIds.add(id); } });
document.addEventListener('focusout', (e) => { const id = e.target.dataset?.ttl || e.target.dataset?.note; if (id) { endEdit(id); editingIds.delete(id); } });
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.ttl) { A.setTitle(el.dataset.ttl, el.value.replace(/\n/g, ' ')); autoGrow(); }
  else if (el.dataset.note) { A.setNote(el.dataset.note, el.value); autoGrow(); }
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.ctext) { const id = el.closest('[data-ed-id]').dataset.edId; const v = el.value.trim(); if (v || noteSummary(id, el.dataset.ctext).enabled) A.editCheck(id, el.dataset.ctext, v); else A.removeCheck(id, el.dataset.ctext); }
});
document.addEventListener('keydown', (e) => {
  const el = e.target;
  if (el.dataset?.ttl && e.key === 'Enter') { e.preventDefault(); el.closest('[data-ed-id]').querySelector('.notes')?.focus(); }
  if (el.dataset?.newck && e.key === 'Enter') { e.preventDefault(); const v = el.value.trim(); if (!v) return; const id = el.dataset.newck; A.addCheck(id, v); el.value = ''; ui.renderNow = true; render(true); requestAnimationFrame(() => $(`[data-newck="${id}"]`)?.focus()); }
  if (el.dataset?.ctext && e.key === 'Enter') { e.preventDefault(); el.blur(); }
  if (el.dataset?.ctext && e.key === 'Backspace' && !el.value) { e.preventDefault(); const id = el.closest('[data-ed-id]').dataset.edId; if (noteSummary(id, el.dataset.ctext).enabled) return; A.removeCheck(id, el.dataset.ctext); ui.renderNow = true; render(true); }
}, true);
document.addEventListener('submit', (e) => { const f = e.target.closest('[data-askform]'); if (f) { e.preventDefault(); runAsk(f.dataset.askform); } });
document.addEventListener('click', async (e) => {
  const root = e.target.closest('[data-ed-id]'); if (!root) return;
  const id = root.dataset.edId; const t = get(id) || store.recs.get(id);
  const done = e.target.closest('[data-eddone]');
  if (done) { if (t.status === 'open') { V.keep.add(id); const n = A.complete([id]); toast(`Completed “${t.title}”${n ? ' · next copy scheduled' : ''}`, { undoable: true }); } else { A.reopen([id]); toast('Reopened', { undoable: true }); } return; }
  const ck = e.target.closest('[data-ck]'); if (ck) { A.toggleCheck(id, ck.dataset.ck); return; }
  const op = e.target.closest('[data-open]'); if (op) { openSheet(op.dataset.open); return; }
  const b = e.target.closest('[data-ed]'); if (!b || b.disabled) return;
  e.preventDefault();
  const s = aiState(id);
  switch (b.dataset.ed) {
    case 'expand': commitEdits(); ui.openId = null; openSheet(id); break;
    case 'close': commitEdits(); closeSheet(); break;
    case 'when': D.whenPicker([id]); break;
    case 'deadline': D.deadlinePicker([id]); break;
    case 'reminder': D.reminderPicker(id); break;
    case 'repeat': D.repeatPicker(id); break;
    case 'tags': D.tagPicker([id]); break;
    case 'addcheck': ui.ai[id] = { ...s, addingCheck: true }; ui.renderNow = true; render(true); requestAnimationFrame(() => $(`[data-newck="${id}"]`)?.focus()); break;
    case 'ckmenu': D.checkMenu(id, b.dataset.cid); break;
    case 'cknote': commitEdits(); openNote(id, b.dataset.cid); break;
    case 'note': commitEdits(); openNote(id); break;
    case 'file': { commitEdits(); const result = await chooseNoteFiles(id); if (result?.error) toast(result.error); break; }
    case 'source': D.sourceDialog(id); break;
    case 'rmsrc': A.removeSource(id, b.dataset.sid); toast('Source removed', { undoable: true }); break;
    case 'more': D.taskMenu(id); break;
    case 'restore': A.restore([id]); toast('Restored', { undoable: true }); break;
    case 'copylink': navigator.clipboard?.writeText(link(id)).then(() => toast('Link copied — it only works on your signed-in devices')); break;
    case 'ask': if (s.status === 'closed') openAsk(id); else { s.status = 'closed'; render(true); } break;
    case 'askclose': s.status = 'closed'; s.error = null; ui.renderNow = true; render(true); break;
    case 'chip': s.chips.has(b.dataset.sid) ? s.chips.delete(b.dataset.sid) : s.chips.add(b.dataset.sid); ui.renderNow = true; render(true); break;
    case 'chipproj': s.withProject = !s.withProject; ui.renderNow = true; render(true); break;
    case 'accept': accept(id, +b.dataset.i); break;
    case 'acceptedit': D.prompt('Edit step before adding', s.result.steps[+b.dataset.i].text, (v) => v.trim() && accept(id, +b.dataset.i, v.trim())); break;
    case 'dismiss': s.result.steps[+b.dataset.i].state = 'dismissed'; ui.renderNow = true; render(true); break;
    case 'copygpt': { const txt = chatgptPacket(t, ctxFor(t, s), link(id)); try { await navigator.clipboard.writeText(txt); toast('Copied. Paste it into ChatGPT, then use “Paste ChatGPT’s reply”.', { ms: 9000 }); } catch { D.prompt('Copy this into ChatGPT', txt, () => {}); } break; }
    case 'pastegpt': s.status = 'paste'; ui.renderNow = true; render(true); requestAnimationFrame(() => $(`[data-paste="${id}"]`)?.focus()); break;
    case 'importgpt': { const v = $(`[data-paste="${id}"]`).value; const r = parseImported(v, t.sources || []); r.steps = r.steps.filter(x => !(t.checklist || []).some(c => similarity(c.text, x.text) >= 0.85)); s.result = { ...r, answer: r.steps.length ? 'Steps found in ChatGPT’s reply:' : 'No list items found. Make sure steps start with “- ”.', at: Date.now(), via: 'pasted from ChatGPT' }; s.status = 'shown'; ui.renderNow = true; render(true); break; }
  }
});
export function escape() {
  // Esc closes the topmost layer: AI panel → editor.
  const id = ui.openId || ui.sheetId; if (!id) return false;
  const s = ui.ai[id]; if (s && s.status !== 'closed') { s.status = 'closed'; ui.renderNow = true; render(true); const n = document.querySelector(`[data-ed-id="${id}"] .notes`); n?.focus(); return true; }
  return false;
}
export function afterRender() {}
