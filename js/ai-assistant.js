// A conversational command surface for the same task store used by the rest of the app.
// Keep the dialog outside #app so sync and list renders cannot erase a message being typed.
import { aiCfg, PROVIDERS } from './ai.js';
import { requestTaskPlan, applyTaskPlan, canUndoTaskPlan } from './ai-task-actions.js';
import { get, on, undo, flush } from './store.js';
import { sync, syncState, onSync, cfg as syncCfg } from './sync.js';
import { ui } from './state.js';
import { icon } from './icons.js';
import { esc } from './util.js';
import { render, go, openSheet } from './app.js';
import { commitEdits } from './editor.js';
import { close as closeDialog } from './dialogs.js';

const messages = [];
let overlay = null, returnFocus = null, context = null, draft = '';
let busy = false, requestId = 0, serial = 0, stopListening = null;
const $ = selector => overlay?.querySelector(selector);
const examples = ['Add meditation to today', 'Move a task to tomorrow', 'Remove a task I no longer need'];

function providerLabel() {
  const c = aiCfg();
  return `${PROVIDERS[c.provider]?.name.split(' (')[0] || c.provider}${c.model ? ' · ' + c.model : ''}`;
}

function contextLabel() {
  const selected = (context?.selectedIds || []).map(get).filter(Boolean);
  if (selected.length === 1) return `Selected: ${selected[0].title || 'Untitled task'}`;
  if (selected.length) return `${selected.length} selected tasks`;
  const route = context?.route || {};
  if (route.id && ['project', 'area'].includes(route.view)) return get(route.id)?.title || 'All tasks';
  return { today: 'Today', inbox: 'Anytime', upcoming: 'Upcoming', anytime: 'Anytime', someday: 'Someday', roster: 'Roster', trash: 'Trash' }[route.view] || 'All tasks';
}

function messageHTML(m) {
  const results = m.results || [];
  return `<article class="assistant-message ${m.role === 'user' ? 'from-user' : 'from-ai'}${m.error ? ' assistant-error' : ''}" aria-label="${m.role === 'user' ? 'You' : 'AI'}">
    <div class="assistant-message-text">${esc(m.text)}</div>
    ${results.length ? `<ul class="assistant-results">${results.map(r => `<li><span class="assistant-result-icon">${icon('check')}</span><div><button type="button" data-assistant-task="${esc(r.id)}">${esc(r.title || 'Untitled task')}</button><span>${esc(r.summary)}</span></div></li>`).join('')}</ul>` : ''}
    ${m.undoEntry ? `<div class="assistant-message-tools"><button type="button" class="assistant-undo" data-assistant-undo="${m.id}">${icon('undo')}Undo changes</button><span data-assistant-undo-state="${m.id}"></span></div>` : ''}
    ${m.noChanges ? '<div class="assistant-message-meta">No task changes made</div>' : ''}
    ${m.error ? '<button type="button" class="assistant-text-button" data-assistant-settings>AI settings</button>' : ''}
  </article>`;
}

function paintMessages() {
  const log = $('[data-assistant-log]');
  if (!log) return;
  const welcome = `<div class="assistant-welcome"><div class="assistant-welcome-icon">${icon('ask')}</div><h3>What would you like to do?</h3><p>Add, edit, move, or remove tasks.<br>Just tell me in your own words.</p><div class="assistant-examples">${examples.map((example, i) => `<button type="button" data-assistant-example="${i}">${icon(i === 0 ? 'plus' : i === 1 ? 'cal' : 'trash')}<span>${esc(example)}</span></button>`).join('')}</div></div>`;
  log.innerHTML = messages.length ? messages.map(messageHTML).join('') : welcome;
  if (busy) log.insertAdjacentHTML('beforeend', '<div class="assistant-thinking" role="status"><span></span>Working on your request…</div>');
  refreshUndo();
  log.scrollTop = log.scrollHeight;
}

function refreshUndo() {
  if (!overlay) return;
  for (const m of messages) {
    if (!m.undoEntry) continue;
    const button = $(`[data-assistant-undo="${m.id}"]`);
    const label = $(`[data-assistant-undo-state="${m.id}"]`);
    if (!button) continue;
    const available = !busy && !m.undone && canUndoTaskPlan(m.undoEntry);
    button.disabled = !available;
    button.hidden = !!m.undone;
    label.textContent = m.undone ? 'Changes undone' : available || busy ? '' : 'Use the latest change to undo';
    button.title = available ? 'Undo this request' : 'This is no longer the latest unchanged task action';
  }
}

function paintControls() {
  if (!overlay) return;
  const send = $('[data-assistant-send]');
  send.textContent = busy ? 'Stop' : 'Send';
  send.disabled = !busy && !($('[data-assistant-input]')?.value.trim());
  $('[data-assistant-input]').readOnly = busy;
  $('[data-assistant-new]').disabled = busy;
  $('[data-assistant-settings]').disabled = busy;
  $('[data-assistant-context]').textContent = contextLabel();
  $('[data-assistant-provider]').textContent = providerLabel();
  refreshUndo();
  paintSync();
}

function paintSync() {
  const el = $('[data-assistant-sync]');
  if (!el) return;
  if (syncState.status === 'error') el.textContent = 'Sync needs attention. Changes are saved on this device.';
  else if (syncState.status === 'syncing') el.textContent = 'Syncing your tasks…';
  else if (!syncCfg().url) el.textContent = 'Tasks are saved on this device.';
  else if (syncState.status === 'offline') el.textContent = 'Saved on this device. Sync resumes when you’re online.';
  else el.textContent = 'Changes apply immediately. You can undo them.';
}
onSync(paintSync);

function announce(text) {
  const el = $('[data-assistant-announcement]');
  if (el) el.textContent = text;
}

function resizeInput() {
  const input = $('[data-assistant-input]');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 136) + 'px';
}

function stopRequest() {
  if (!busy) return;
  requestId++; // The outstanding provider reply may arrive, but can no longer change tasks.
  busy = false;
  messages.push({ id: ++serial, role: 'assistant', text: 'Stopped. You can change your request and try again.', noChanges: true });
  paintMessages(); paintControls();
  announce('Request stopped. No task changes made.');
}

export function closeTaskAssistant() {
  if (!overlay) return;
  stopRequest();
  draft = $('[data-assistant-input]')?.value || '';
  overlay.remove(); overlay = null;
  document.querySelector('#app')?.removeAttribute('inert');
  document.querySelector('#toasts')?.removeAttribute('inert');
  document.removeEventListener('keydown', handleKeys, true);
  stopListening?.(); stopListening = null;
  const target = returnFocus?.isConnected && returnFocus.getClientRects().length ? returnFocus : [...document.querySelectorAll('[data-act="askai"]')].find(button => button.getClientRects().length);
  target?.focus({ preventScroll: true });
}

function openSettings() {
  closeTaskAssistant();
  go('settings');
  requestAnimationFrame(() => [...document.querySelectorAll('.set h2')].find(h => h.textContent === 'AI')?.scrollIntoView({ block: 'start' }));
}

function reconcileTaskSelection() {
  const available = id => { const task = get(id); return task && !task.trashedAt; };
  ui.sel = ui.sel.filter(available);
  if (ui.openId && !available(ui.openId)) ui.openId = null;
  if (ui.sheetId && !available(ui.sheetId)) {
    go(ui.route.view === 't' ? 'today' : ui.route.view, ui.route.id, { replace: true });
    ui.sel = ui.sel.filter(available);
  }
  if (ui.anchor && !available(ui.anchor)) ui.anchor = null;
  if (context) context.selectedIds = context.selectedIds.filter(available);
}

async function submit() {
  if (busy) { stopRequest(); return; }
  const input = $('[data-assistant-input]');
  const message = input?.value.trim();
  if (!message) return;
  if (message.length > 4000) { announce('Keep your request under 4,000 characters.'); return; }
  const history = messages.slice(-16).map(m => ({ role: m.role, content: m.text + (m.results?.length ? '\n' + m.results.map(r => `${r.summary}: ${r.title} [task id=${r.id}]`).join('\n') : '') + (m.undone ? '\nThese changes have been undone.' : '') }));
  messages.push({ id: ++serial, role: 'user', text: message });
  input.value = ''; draft = ''; resizeInput();
  busy = true;
  const token = ++requestId;
  paintMessages(); paintControls();
  let timeout, didApply = false;
  try {
    const plan = await Promise.race([
      requestTaskPlan(message, { ...context, history }),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('The AI took too long to reply. Try a shorter request or check AI settings.')), 125000); }),
    ]);
    if (token !== requestId || !overlay) return;
    const result = applyTaskPlan(plan);
    const changed = result.changedCount > 0;
    didApply = changed;
    const reply = {
      id: ++serial, role: 'assistant',
      text: changed ? 'Done.' : plan.reply || 'Tell me which task you’d like to change.',
      results: result.results, undoEntry: result.undoEntry, noChanges: !changed,
    };
    messages.push(reply);
    busy = false;
    reconcileTaskSelection();
    paintMessages(); paintControls();
    // Record success before persistence so a storage error cannot be mistaken for no changes.
    render(true);
    try { await flush(); }
    catch { messages.push({ id: ++serial, role: 'assistant', error: true, text: 'Your changes are visible in this app, but this device could not save them. Keep this tab open and check your browser storage.' }); }
    if (changed) void sync({ reason: 'AI task changes' });
    announce(changed ? result.results.map(r => `${r.summary}: ${r.title}`).join('. ') : reply.text);
  } catch (error) {
    if (token !== requestId || !overlay) return;
    messages.push({ id: ++serial, role: 'assistant', error: true, noChanges: !didApply, text: (didApply ? 'Your task changes were applied, but the app could not finish updating. ' : '') + (error.message || 'The AI could not finish that request. Please try again.') });
    announce((didApply ? 'Task changes applied. ' : 'No task changes made. ') + (error.message || 'Please try again.'));
  } finally {
    clearTimeout(timeout);
    if (token === requestId) {
      busy = false;
      paintMessages(); paintControls();
      $('[data-assistant-input]')?.focus({ preventScroll: true });
    }
  }
}

async function undoMessage(id) {
  const message = messages.find(m => m.id === id);
  if (busy || !message?.undoEntry || message.undone || !canUndoTaskPlan(message.undoEntry)) { refreshUndo(); return; }
  undo();
  message.undone = true;
  reconcileTaskSelection();
  render(true); paintMessages();
  announce('Changes undone.');
  try { await flush(); void sync({ reason: 'Undo AI task changes' }); }
  catch { announce('Changes undone in this app, but saving on this device failed. Keep this tab open.'); }
  $('[data-assistant-input]')?.focus({ preventScroll: true });
}

function handleKeys(event) {
  if (!overlay) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeTaskAssistant(); return; }
  if (event.key === 'Enter' && event.target.matches('[data-assistant-input]') && !event.shiftKey && !event.isComposing) { event.preventDefault(); event.stopPropagation(); if (!busy) void submit(); return; }
  if (event.key !== 'Tab') return;
  const focusables = [...overlay.querySelectorAll('button:not(:disabled),textarea,a[href]')].filter(el => !el.hidden && el.offsetParent);
  const first = focusables[0], last = focusables.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}

export function openTaskAssistant() {
  if (overlay) { $('[data-assistant-input]')?.focus(); return; }
  closeDialog(); commitEdits();
  returnFocus = document.activeElement;
  context = { route: { ...ui.route }, selectedIds: [...new Set([...(ui.sel || []), ui.sheetId, ui.openId].filter(id => get(id)?.kind === 'task'))] };
  overlay = document.createElement('div');
  overlay.className = 'scrim assistant-scrim';
  overlay.innerHTML = `<section class="assistant-dialog" role="dialog" aria-modal="true" aria-labelledby="assistant-title">
    <header class="assistant-header"><span class="assistant-header-icon">${icon('ask')}</span><div class="assistant-heading"><h2 id="assistant-title">Ask AI</h2><span data-assistant-provider></span></div><button class="iconbtn" type="button" data-assistant-new aria-label="New conversation" title="New conversation">${icon('plus')}</button><button class="iconbtn" type="button" data-assistant-settings aria-label="AI settings" title="AI settings">${icon('gear')}</button><button class="iconbtn" type="button" data-assistant-close aria-label="Close AI assistant" title="Close (Esc)">${icon('x')}</button></header>
    <div class="assistant-context">${icon('list')}<span data-assistant-context></span><span class="assistant-context-hint">All tasks available</span></div>
    <div class="assistant-log" data-assistant-log role="log" aria-label="AI conversation" aria-live="off"></div>
    <form class="assistant-composer"><label class="sr" for="assistant-input">Tell AI what to do</label><div class="assistant-input-row"><textarea id="assistant-input" data-assistant-input rows="2" maxlength="4000" placeholder="Add a task, change a date, or tell me what to remove…">${esc(draft)}</textarea><button type="submit" data-assistant-send>Send</button></div><div class="assistant-composer-foot"><span data-assistant-sync></span><span class="assistant-key-hint">Enter to send</span></div></form>
    <div class="sr" data-assistant-announcement role="status" aria-live="polite" aria-atomic="true"></div>
  </section>`;
  document.body.appendChild(overlay);
  document.querySelector('#app')?.setAttribute('inert', '');
  document.querySelector('#toasts')?.setAttribute('inert', '');
  overlay.addEventListener('click', event => {
    const target = event.target;
    if (target === overlay || target.closest('[data-assistant-close]')) { closeTaskAssistant(); return; }
    if (target.closest('[data-assistant-settings]')) { openSettings(); return; }
    if (target.closest('[data-assistant-new]') && !busy) { messages.length = 0; paintMessages(); $('[data-assistant-input]').focus(); return; }
    const example = target.closest('[data-assistant-example]');
    if (example) { const input = $('[data-assistant-input]'); input.value = examples[Number(example.dataset.assistantExample)]; input.focus(); resizeInput(); paintControls(); return; }
    const undoButton = target.closest('[data-assistant-undo]');
    if (undoButton) { void undoMessage(Number(undoButton.dataset.assistantUndo)); return; }
    const taskButton = target.closest('[data-assistant-task]');
    if (taskButton) {
      const t = get(taskButton.dataset.assistantTask);
      if (!t) { announce('This task is no longer available.'); return; }
      closeTaskAssistant();
      if (t.trashedAt) go('trash'); else openSheet(t.id);
    }
  });
  $('[data-assistant-input]').addEventListener('input', () => { draft = $('[data-assistant-input]').value; resizeInput(); paintControls(); });
  $('.assistant-composer').addEventListener('submit', event => { event.preventDefault(); void submit(); });
  document.addEventListener('keydown', handleKeys, true);
  stopListening = on(refreshUndo);
  paintMessages(); paintControls(); resizeInput();
  requestAnimationFrame(() => $('[data-assistant-input]')?.focus({ preventScroll: true }));
}
