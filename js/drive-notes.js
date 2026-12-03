// Optional Markdown notes and files backed by the same private Google script as
// task sync. Edits and attachment bytes are saved locally before upload.
import { all, get, mutate, on, flush, beginEdit, endEdit } from './store.js';
import { getMeta, setMeta, getLocalFile, putLocalFile, localFiles, hasPersistentStorage } from './db.js';
import { callScript, cfg, syncState, addSyncExtension } from './sync.js';
import { uid, esc, deepEqual } from './util.js';
import { merge3 } from './merge.js';
import { composeNoteMarkdown, stripManagedLinks, preserveRemoteMarkdown, renderMarkdown, safeMarkdownUrl } from './markdown.js';

export const noteState = { status: 'off', pending: 0, last: null, error: null, running: false, persistent: null };
const listeners = new Set();
export const onNotes = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => { listeners.forEach(fn => fn(noteState)); updateOpenDialog(); };
let metadata = {}, initialized = false, timer, capabilityAt = 0, capability = null, dialog = null, nextCleanRefreshAt = 0;
const KEY = 'driveNotesV1';
const CLEAN_REFRESH_MS = 5 * 60 * 1000;
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;
export function workspaceConfig() { try { return JSON.parse(localStorage.getItem('tasksWorkspace') || '{}'); } catch { return {}; } }
export function setWorkspaceConfig(value) { localStorage.setItem('tasksWorkspace', JSON.stringify({ ...workspaceConfig(), ...value })); }
const saveMetadata = () => setMeta(KEY, metadata);

function target(recordId, checklistId) {
  let record = get(recordId);
  if (!record) return null;
  let item = checklistId ? record.checklist?.find(c => c.id === checklistId) : record;
  if (item?.promotedTo && get(item.promotedTo)) { record = get(item.promotedTo); item = record; checklistId = null; }
  if (!item) return null;
  return { record, item, recordId: record.id, checklistId: checklistId || null, key: record.id + (checklistId ? ':' + checklistId : ''), title: item.title || item.text || 'Untitled', kind: checklistId ? 'subtask' : record.kind };
}
function change(t, label, fn, opts = {}) { return mutate(label, t.recordId, r => { const item = t.checklistId ? r.checklist?.find(c => c.id === t.checklistId) : r; if (item) fn(item); }, opts); }
function markdown(t) { return composeNoteMarkdown(t.item.note || '', t.item.sources || [], t.item.attachments || []); }
function enabled(t) { return !!(t.item.driveNote?.enabled || String(t.item.note || '').trim() || t.item.sources?.length || t.item.attachments?.length); }
function candidates() {
  const out = [];
  for (const record of all()) {
    const t = target(record.id); if (t && enabled(t)) out.push(t);
    for (const c of record.checklist || []) { if (c.promotedTo) continue; const ct = target(record.id, c.id); if (ct && enabled(ct)) out.push(ct); }
  }
  return out;
}
export function noteSummary(recordId, checklistId) {
  const t = target(recordId, checklistId); if (!t) return { enabled: false, status: 'missing' };
  const meta = metadata[t.key] || {}, ref = t.item.driveNote || {};
  const dirty = enabled(t) && (meta.baseMarkdown === undefined || markdown(t) !== meta.baseMarkdown || !ref.fileId || (t.item.attachments || []).some(file => !file.fileId));
  return { enabled: enabled(t), status: meta.conflict ? 'conflict' : meta.missing ? 'missing' : meta.error ? 'error' : dirty ? 'pending' : ref.fileId ? 'synced' : 'local', fileId: ref.fileId || meta.fileId, url: ref.url || meta.url, error: meta.error, modifiedTime: meta.modifiedTime };
}
export function enableNote(recordId, checklistId) {
  const t = target(recordId, checklistId); if (!t) return false;
  change(t, 'Add note', item => { item.driveNote = { ...item.driveNote, enabled: true }; item.note ||= ''; });
  schedule(); return true;
}
export function setNoteMarkdown(recordId, value, checklistId, displayedBase) {
  const t = target(recordId, checklistId); if (!t) return;
  let next = stripManagedLinks(value);
  // The focused textarea can lag behind a remote task merge. Apply this input
  // against the text the user actually saw so that typing cannot erase it.
  if (displayedBase !== undefined && (t.item.note || '') !== displayedBase) next = merge3({ note: displayedBase }, { note: next }, { note: t.item.note || '' }).merged.note;
  change(t, null, item => { item.note = next; if (item.note.trim()) item.driveNote = { ...item.driveNote, enabled: true }; }, { history: null, undoable: false, silent: true });
  countPending(); if (!noteState.running && noteState.status === 'ok' && noteState.pending) noteState.status = online() ? 'queued' : 'offline';
  schedule(); emit(); return next;
}
function schedule(delay = 2500) { clearTimeout(timer); timer = setTimeout(() => syncDriveNotes(), delay); }

export async function initDriveNotes() {
  if (initialized) return; initialized = true;
  metadata = (await getMeta(KEY)) || {};
  noteState.persistent = await hasPersistentStorage();
  on(() => { countPending(); schedule(); });
  addSyncExtension(() => syncDriveNotes({ fromSync: true }));
  addEventListener('online', () => { nextCleanRefreshAt = 0; schedule(100); });
  addEventListener('offline', () => { noteState.status = 'offline'; countPending(); emit(); });
  if (typeof document !== 'undefined' && !document.querySelector('[data-note-css]')) {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = new URL('./drive-notes.css', import.meta.url).href; css.dataset.noteCss = ''; document.head.appendChild(css);
  }
  countPending(); schedule(800);
}
function countPending() { noteState.pending = candidates().filter(t => { const s = noteSummary(t.recordId, t.checklistId); return s.status !== 'synced'; }).length; }

export async function refreshWorkspaceStatus() {
  if (!cfg().url) { capability = null; return null; }
  const result = await callScript('workspaceStatus');
  if (!result.driveNotes) throw new Error('Update the Google script to enable Drive notes.');
  capability = result; capabilityAt = Date.now();
  if (result.configured) setWorkspaceConfig({ rootFolderId: result.rootFolderId, rootFolderUrl: result.rootFolderUrl, lastBackup: result.lastBackup || null, rosterAvailable: result.rosterAvailable });
  return result;
}
export async function connectWorkspace(rootFolderId, extra = {}) {
  const result = await callScript('workspaceSetup', { rootFolderId: rootFolderId || workspaceConfig().rootFolderId || undefined, ...extra });
  capability = result; capabilityAt = Date.now();
  setWorkspaceConfig({ rootFolderId: result.rootFolderId, rootFolderUrl: result.rootFolderUrl, lastBackup: result.lastBackup || null });
  countPending(); noteState.error = null;
  noteState.status = noteState.running ? 'syncing' : online() ? 'queued' : 'offline';
  schedule(100); emit(); return result;
}

async function digest(buffer) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map(n => n.toString(16).padStart(2, '0')).join(''); }
function base64(buffer) { const bytes = new Uint8Array(buffer); let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); }
export async function attachFile(recordId, file, checklistId) {
  const t = target(recordId, checklistId); if (!t) throw new Error('This task or list no longer exists.');
  if (!file || typeof file.arrayBuffer !== 'function') throw new Error('Choose a file to attach.');
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a file of 10 MB or smaller, or add its Drive link to the note.');
  if (!(await hasPersistentStorage())) throw new Error('Browser storage is unavailable. Enable storage before adding an offline attachment.');
  const id = uid('f'), descriptor = { id, name: file.name || 'Attachment', mimeType: file.type || 'application/octet-stream', size: file.size };
  await putLocalFile({ ...descriptor, recordId: t.recordId, checklistId: t.checklistId, blob: file, uploaded: false });
  if (!target(t.recordId, t.checklistId)) throw new Error('The task was removed before the attachment could be added.');
  change(t, 'Attach file', item => { item.attachments = [...(item.attachments || []), descriptor]; item.driveNote = { ...item.driveNote, enabled: true }; });
  await flush(); countPending(); schedule(50); emit(); return descriptor;
}
export function detachFile(recordId, fileId, checklistId) {
  const t = target(recordId, checklistId); if (!t) return;
  // Unlink only. Keep the Drive file and local bytes available for Undo and
  // recovery snapshots instead of turning a simple UI edit into deletion.
  change(t, 'Remove file link', item => { item.attachments = (item.attachments || []).filter(file => file.id !== fileId); });
  countPending(); schedule(50); emit();
}
export function chooseNoteFiles(recordId, checklistId) {
  return new Promise(resolve => {
    const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.hidden = true; document.body.appendChild(input);
    input.addEventListener('change', async () => {
      try { const results = []; for (const file of input.files || []) results.push(await attachFile(recordId, file, checklistId)); resolve(results); }
      catch (error) { if (dialog) showDialogError(error.message); resolve({ error: error.message }); }
      finally { input.remove(); }
    }, { once: true });
    input.addEventListener('cancel', () => { input.remove(); resolve([]); }, { once: true }); input.click();
  });
}
async function uploadFiles() {
  for (const local of await localFiles()) {
    const uses = () => candidates().filter(t => t.item.attachments?.some(a => a.id === local.id));
    const targets = uses(); if (!targets.length) continue;
    const t = target(local.recordId, local.checklistId) || targets[0];
    // Undo or a delayed record merge can bring back the pre-upload descriptor.
    // Reattach the verified result without uploading a second copy.
    if (local.uploaded && local.fileId) {
      for (const linked of targets) if (linked.item.attachments.some(a => a.id === local.id && !a.fileId)) change(linked, null, item => { item.attachments = item.attachments.map(a => a.id === local.id && !a.fileId ? { ...a, fileId: local.fileId, url: local.url, sha256: local.sha256 } : a); }, { history: null, undoable: false });
      continue;
    }
    if (!local.blob) continue;
    const bytes = await local.blob.arrayBuffer(), sha256 = await digest(bytes);
    const result = await callScript('noteAttach', { id: local.id, recordId: t.recordId, name: local.name, mimeType: local.mimeType, size: bytes.byteLength, sha256, dataBase64: base64(bytes) }, { timeout: 120000 });
    if (result.sha256 !== sha256 || result.size !== bytes.byteLength) throw new Error('Attachment upload could not be verified. The local copy was kept.');
    for (const linked of uses()) change(linked, null, item => { item.attachments = (item.attachments || []).map(a => a.id === local.id && !a.fileId ? { ...a, fileId: result.fileId, url: result.url, sha256 } : a); }, { history: null, undoable: false });
    await putLocalFile({ ...local, uploaded: true, fileId: result.fileId, url: result.url, sha256 });
  }
}

export async function syncDriveNotes({ fromSync = false, force = false } = {}) {
  if (!initialized) return;
  if (noteState.running) return;
  if (syncState.running && !fromSync) { schedule(1500); return; }
  countPending();
  if (!cfg().url) { noteState.status = 'off'; noteState.error = null; emit(); return; }
  if (!online()) { noteState.status = 'offline'; emit(); return; }
  noteState.running = true; noteState.status = 'syncing'; noteState.error = null; emit();
  try {
    if (!capability || force || Date.now() - capabilityAt > 60000) await refreshWorkspaceStatus();
    if (!capability?.configured) { noteState.status = 'setup'; noteState.error = 'Connect a Drive folder in Settings to sync notes and attachments.'; return; }
    await uploadFiles();
    const refreshClean = force || Date.now() >= nextCleanRefreshAt;
    const docs = candidates().filter(t => refreshClean || !metadata[t.key]?.checkedAt || markdown(t) !== metadata[t.key]?.baseMarkdown || metadata[t.key]?.restore);
    for (let start = 0; start < docs.length; start += 10) {
      const batch = docs.slice(start, start + 10).filter(t => !metadata[t.key]?.conflict && (!metadata[t.key]?.missing || metadata[t.key]?.restore));
      if (!batch.length) continue;
      const sent = new Map(batch.map(t => [t.key, { t, content: markdown(t) }]));
      const result = await callScript('noteSync', { entries: batch.map(t => ({ key: t.key, kind: t.kind, title: t.title, markdown: sent.get(t.key).content, baseHash: metadata[t.key]?.baseHash || t.item.driveNote?.hash || null, restore: !!metadata[t.key]?.restore, backupBeforeWrite: !!metadata[t.key]?.backupBeforeWrite })) }, { timeout: 120000 });
      if (!Array.isArray(result.results)) throw new Error('Google script does not support Drive notes yet.');
      for (const answer of result.results) {
        const request = sent.get(answer.key); if (!request) continue;
        const t = target(request.t.recordId, request.t.checklistId); if (!t) continue;
        const previous = metadata[t.key] || {}, current = markdown(t);
        if (answer.conflict) {
          // A clean local copy can adopt a Drive edit. Concurrent edits are held
          // for explicit review; neither version is overwritten.
          if (previous.baseMarkdown !== undefined && current === previous.baseMarkdown) {
            change(t, null, item => { item.note = preserveRemoteMarkdown(answer.remoteMarkdown); item.driveNote = { enabled: true, fileId: answer.fileId, url: answer.url, hash: answer.remoteHash }; }, { history: 'Updated note from Drive', who: 'Drive', undoable: false });
            metadata[t.key] = { baseMarkdown: answer.remoteMarkdown, baseHash: answer.remoteHash, fileId: answer.fileId, url: answer.url, modifiedTime: answer.modifiedTime, checkedAt: Date.now() };
          } else metadata[t.key] = { ...previous, missing: false, error: null, restore: false, conflict: { remoteMarkdown: answer.remoteMarkdown, remoteHash: answer.remoteHash, modifiedTime: answer.modifiedTime }, fileId: answer.fileId, url: answer.url, checkedAt: Date.now() };
        } else if (answer.missing || answer.error) metadata[t.key] = { ...previous, missing: !!answer.missing, error: answer.error, checkedAt: Date.now() };
        else if (answer.fileId && answer.hash) {
          metadata[t.key] = { baseMarkdown: request.content, baseHash: answer.hash, fileId: answer.fileId, url: answer.url, modifiedTime: answer.modifiedTime, checkedAt: Date.now() };
          const next = { enabled: true, fileId: answer.fileId, url: answer.url, hash: answer.hash };
          if (!deepEqual(t.item.driveNote, next)) change(t, null, item => { item.driveNote = next; }, { history: null, undoable: false });
          if (current !== request.content) schedule();
        }
      }
      await saveMetadata(); await flush();
    }
    // Start the quiet period after the entire sweep finishes. With many notes,
    // early batches may already be minutes old when the final batch returns;
    // using each note's age would immediately queue them again. Local changes,
    // new files, reconnects and an explicit Sync still bypass this interval.
    if (refreshClean) nextCleanRefreshAt = Date.now() + CLEAN_REFRESH_MS;
    const problems = candidates().map(t => metadata[t.key]).filter(m => m?.conflict || m?.missing || m?.error);
    countPending(); noteState.status = problems.length ? 'attention' : noteState.pending ? 'queued' : 'ok';
    noteState.error = problems.length ? 'Some notes need review. Open their note to resolve a conflict or restore a deleted file.' : null; noteState.lastAttempt = Date.now(); if (noteState.status === 'ok') noteState.last = Date.now();
  } catch (error) {
    const message = String(error.message || error);
    noteState.status = /Unknown action|does not support|Update the Google script/.test(message) ? 'setup' : online() ? 'error' : 'offline';
    noteState.error = noteState.status === 'setup' ? 'Update the Google script to enable Drive notes. Your notes and files remain saved on this device.' : message;
  } finally { noteState.running = false; emit(); }
}

function resolveConflict(t, choice) {
  if (!t) return;
  const meta = metadata[t.key], conflict = meta?.conflict; if (!conflict) return;
  if (choice === 'drive') change(t, 'Use Drive note', item => { item.note = preserveRemoteMarkdown(conflict.remoteMarkdown); });
  if (choice === 'both') change(t, 'Keep both note versions', item => { item.note = stripManagedLinks(item.note) + '\n\n## Recovered Drive version\n\n' + preserveRemoteMarkdown(conflict.remoteMarkdown); });
  metadata[t.key] = { ...meta, baseHash: conflict.remoteHash, baseMarkdown: conflict.remoteMarkdown, conflict: null, missing: false, error: null, backupBeforeWrite: true };
  void saveMetadata(); schedule(50); updateOpenDialog(true);
}
function showDialogError(message) { if (dialog) { dialog.error = message; updateOpenDialog(); } }
export async function restoreDriveNote(recordId, checklistId) {
  const t = target(recordId, checklistId); if (!t) return;
  metadata[t.key] = { ...metadata[t.key], restore: true, missing: false, error: null };
  await saveMetadata(); await syncDriveNotes({ force: true });
}

export function openNote(recordId, checklistId) {
  const t = target(recordId, checklistId); if (!t) return;
  closeNote();
  const previous = document.activeElement, overlay = document.createElement('div'); overlay.className = 'note-overlay';
  overlay.innerHTML = `<section class="note-dialog" role="dialog" aria-modal="true" aria-labelledby="linked-note-title"><header><div><h2 id="linked-note-title">${esc(t.title)}</h2><span data-note-status></span></div><button type="button" class="iconbtn" data-note-close aria-label="Close note">×</button></header><div class="note-toolbar"><div role="tablist" aria-label="Note view"><button type="button" role="tab" aria-selected="true" data-note-tab="read">Read</button><button type="button" role="tab" aria-selected="false" data-note-tab="edit">Edit</button></div><button type="button" data-note-attach>Attach file</button><button type="button" data-note-refresh>Sync</button><a data-note-drive target="_blank" rel="noopener noreferrer" hidden>Open in Drive</a></div><div class="note-message" data-note-message role="status"></div><div class="note-conflict" data-note-conflict hidden></div><div class="note-preview" data-note-preview></div><textarea class="note-edit" data-note-edit aria-label="Markdown note" placeholder="Add instructions, details, email links, or image links…" hidden></textarea><div class="note-attachments" data-note-attachments></div><footer>Notes save on this device while offline and sync when connected.</footer></section>`;
  const app = document.querySelector('#app'), wasInert = app?.inert;
  if (app) app.inert = true;
  document.body.appendChild(overlay);
  dialog = { recordId: t.recordId, checklistId: t.checklistId, overlay, previous, app, wasInert, tab: t.item.note ? 'read' : 'edit', error: null };
  overlay.addEventListener('click', async event => {
    const button = event.target.closest('button, a');
    if (event.target === overlay || button?.hasAttribute('data-note-close')) return closeNote();
    if (button?.dataset.noteTab) { dialog.tab = button.dataset.noteTab; updateOpenDialog(true); return; }
    if (button?.hasAttribute('data-note-attach')) { await chooseNoteFiles(t.recordId, t.checklistId); updateOpenDialog(true); return; }
    if (button?.hasAttribute('data-note-refresh')) { dialog.error = null; await syncDriveNotes({ force: true }); return; }
    if (button?.dataset.noteResolve) { resolveConflict(target(t.recordId, t.checklistId), button.dataset.noteResolve); return; }
    if (button?.hasAttribute('data-note-restore')) { await restoreDriveNote(t.recordId, t.checklistId); return; }
    if (button?.dataset.noteDetach) { detachFile(t.recordId, button.dataset.noteDetach, t.checklistId); return; }
    if (button?.dataset.noteFile) { event.preventDefault(); try { await openAttachment(button.dataset.noteFile); } catch (e) { showDialogError(e.message); } }
  });
  overlay.querySelector('[data-note-edit]').addEventListener('input', event => {
    if (!dialog.edited) { beginEdit(t.recordId); dialog.edited = true; }
    const editor = event.target, start = editor.selectionStart, end = editor.selectionEnd;
    const saved = setNoteMarkdown(t.recordId, editor.value, t.checklistId, dialog.editorBase);
    if (saved !== editor.value) { editor.value = saved; editor.setSelectionRange(start, end); }
    dialog.editorBase = saved; dialog.error = null;
    overlay.querySelector('[data-note-status]').textContent = noteState.persistent ? 'Saved on this device · waiting to sync' : 'Kept in this session · browser storage unavailable';
  });
  overlay.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeNote(); }
    if (event.key === 'Tab') {
      const focusable = [...overlay.querySelectorAll('button,a,textarea')].filter(el => !el.hidden && el.offsetParent && !el.disabled), index = focusable.indexOf(document.activeElement);
      if (event.shiftKey && index <= 0) { event.preventDefault(); focusable.at(-1)?.focus(); }
      else if (!event.shiftKey && index === focusable.length - 1) { event.preventDefault(); focusable[0]?.focus(); }
    }
  });
  updateOpenDialog(true);
  overlay.querySelector(dialog.tab === 'edit' ? '[data-note-edit]' : '[data-note-close]').focus();
  schedule(100);
}
export function closeNote() {
  if (!dialog) return;
  const { overlay, previous, app, wasInert, recordId, checklistId, edited } = dialog; dialog = null;
  if (edited) endEdit(recordId, { fields: checklistId ? ['checklist'] : ['note'] });
  overlay.remove(); if (app) app.inert = wasInert;
  if (previous?.isConnected) previous.focus({ preventScroll: true }); void flush();
}
function updateOpenDialog(refreshEditor = false) {
  if (!dialog) return;
  const t = target(dialog.recordId, dialog.checklistId); if (!t) return closeNote();
  const root = dialog.overlay, summary = noteSummary(t.recordId, t.checklistId), meta = metadata[t.key] || {}, editor = root.querySelector('[data-note-edit]');
  root.querySelector('#linked-note-title').textContent = t.title;
  const status = !summary.enabled ? 'Optional note' : summary.status === 'synced' ? 'Saved to Drive' : !noteState.persistent ? 'Kept in this session · browser storage unavailable' : !online() ? 'Offline · saved on this device' : summary.status === 'conflict' ? 'Drive has another version' : summary.status === 'missing' ? 'Drive note was deleted' : noteState.status === 'syncing' ? 'Syncing with Drive…' : 'Saved on this device · waiting to sync';
  root.querySelector('[data-note-status]').textContent = status;
  root.querySelectorAll('[data-note-tab]').forEach(el => el.setAttribute('aria-selected', String(el.dataset.noteTab === dialog.tab)));
  editor.hidden = dialog.tab !== 'edit';
  if (refreshEditor || document.activeElement !== editor) { editor.value = stripManagedLinks(t.item.note || ''); dialog.editorBase = editor.value; }
  const preview = root.querySelector('[data-note-preview]'); preview.hidden = dialog.tab !== 'read'; preview.innerHTML = renderMarkdown(markdown(t));
  const link = root.querySelector('[data-note-drive]'), url = safeMarkdownUrl(summary.url); link.hidden = !url; if (url) link.href = url;
  root.querySelector('[data-note-message]').textContent = dialog.error || summary.error || (summary.enabled && ['setup', 'error', 'off'].includes(noteState.status) ? noteState.error || 'Connect sync in Settings to save this note to Drive.' : '');
  const conflict = root.querySelector('[data-note-conflict]'); conflict.hidden = !meta.conflict && !meta.missing;
  conflict.innerHTML = meta.conflict ? `<p>Both this device and Drive changed. Review the Drive copy before choosing which version to keep.</p><details><summary>View Drive version</summary><div class="note-preview">${renderMarkdown(meta.conflict.remoteMarkdown)}</div></details><div class="note-resolve"><button data-note-resolve="both">Keep both</button><button data-note-resolve="local">Keep this device</button><button data-note-resolve="drive">Use Drive</button></div>` : meta.missing ? '<p>The local copy is still available.</p><button data-note-restore>Restore note to Drive</button>' : '';
  root.querySelector('[data-note-attachments]').innerHTML = (t.item.attachments || []).map(file => `<span><button type="button" data-note-file="${esc(file.id)}">${esc(file.name)} <small>${file.fileId ? 'Open' : 'Waiting to upload'}</small></button><button type="button" data-note-detach="${esc(file.id)}" aria-label="Remove link to ${esc(file.name)}" title="Remove file link">×</button></span>`).join('');
  root.querySelector('footer').textContent = noteState.persistent ? 'Notes save on this device while offline and sync when connected.' : 'Browser storage is unavailable. Keep this tab open until your note has synced to Drive.';
}
async function openAttachment(id) {
  const openedDialog = dialog; if (!openedDialog) return;
  const t = target(dialog.recordId, dialog.checklistId), descriptor = t.item.attachments?.find(f => f.id === id);
  if (!descriptor) throw new Error('This attachment is no longer linked to the note.');
  let local = await getLocalFile(id), blob = local?.blob;
  if (!blob) {
    if (!descriptor.fileId) throw new Error('This file is waiting for upload on the device where it was added.');
    if (!online()) throw new Error('This attachment has not been downloaded on this device yet. Connect once to open it.');
    const result = await callScript('noteReadAttachment', { fileId: descriptor.fileId }, { timeout: 120000 });
    const bytes = Uint8Array.from(atob(result.dataBase64), c => c.charCodeAt(0));
    if (bytes.byteLength !== result.size || await digest(bytes) !== result.sha256) throw new Error('The attachment could not be verified. Try downloading it again.');
    blob = new Blob([bytes], { type: descriptor.mimeType || result.mimeType });
    await putLocalFile({ ...descriptor, recordId: t.recordId, checklistId: t.checklistId, blob, uploaded: true });
  }
  if (dialog !== openedDialog) return;
  const url = URL.createObjectURL(blob), panel = document.createElement('div'); panel.className = 'note-file-overlay';
  const image = /^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type), text = /^(text\/(plain|markdown|csv)|application\/json)$/.test(blob.type), pdf = blob.type === 'application/pdf';
  panel.innerHTML = `<section role="dialog" aria-modal="true" aria-label="${esc(descriptor.name)}"><header><strong>${esc(descriptor.name)}</strong><button class="iconbtn" aria-label="Close attachment">×</button></header>${image ? `<img src="${url}" alt="${esc(descriptor.name)}">` : text ? `<pre>${esc((await blob.text()).slice(0, 500000))}</pre>` : pdf ? `<iframe src="${url}" title="${esc(descriptor.name)}" sandbox="allow-same-origin"></iframe>` : '<p>Download this file to open it with its usual app.</p>'}<a href="${url}" download="${esc(descriptor.name)}">Download file</a></section>`;
  if (dialog !== openedDialog) { URL.revokeObjectURL(url); return; }
  document.body.appendChild(panel); const prev = document.activeElement, noteOverlay = openedDialog.overlay; noteOverlay.inert = true;
  const close = () => { panel.remove(); URL.revokeObjectURL(url); if (noteOverlay.isConnected) noteOverlay.inert = false; if (prev?.isConnected) prev.focus(); };
  panel.querySelector('button').onclick = close;
  panel.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') close(); if (e.key === 'Tab') { const f = [...panel.querySelectorAll('button,a')]; if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); } } };
  panel.querySelector('button').focus();
}
