// A synced tag catalog and a small, keyboard-accessible manager. Tasks remain
// ordinary records; a catalog edit and every affected task form one Undo step.
import { store, get, all, create, mutate, on, undo } from './store.js';
import { esc } from './util.js';
import { icon } from './icons.js';

const CATALOG_ID = 'tasks-tag-catalog';
const DEFAULT_TAGS = ['Important', 'Critical'];
export const tagKey = name => typeof name === 'string' ? name.trim().toLocaleLowerCase() : '';
const names = values => {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).filter(name => {
    const key = tagKey(name);
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  });
};
const taskTags = task => Array.isArray(task.tags) ? task.tags : [];

export function tagCatalog() {
  const catalog = get(CATALOG_ID);
  return names([
    ...(catalog ? (Array.isArray(catalog.tags) ? catalog.tags : []) : DEFAULT_TAGS),
    ...all('task').flatMap(taskTags)
  ]).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export function validateTagName(value) {
  if (typeof value !== 'string') throw new Error('Enter a tag name.');
  if (/[\u0000-\u001f\u007f]/u.test(value)) throw new Error('Keep the tag name on one line.');
  const name = value.trim().replace(/^#\s*/, '').trim();
  if (!name) throw new Error('Enter a tag name.');
  if ([...name].length > 60) throw new Error('Use 60 characters or fewer.');
  return name;
}

// Only the renamed/removed tag and its merge target are changed. Unrelated
// tags, including legacy high/planned tags, keep their spelling and order.
export function rewriteTagAssignments(values, oldName, newName = null) {
  const oldKey = tagKey(oldName), newKey = tagKey(newName);
  let inserted = false;
  return (Array.isArray(values) ? values : []).flatMap(name => {
    const key = tagKey(name);
    if (key !== oldKey && (!newKey || key !== newKey)) return [name];
    if (!newKey || inserted) return [];
    inserted = true; return [newName];
  });
}

function ensureCatalog() {
  let catalog = get(CATALOG_ID);
  if (!catalog) catalog = create({ id: CATALOG_ID, kind: 'settings', tags: tagCatalog() }, null, { undoable: false });
  return catalog;
}

export function addTag(value) {
  const name = validateTagName(value);
  const existing = tagCatalog().find(tag => tagKey(tag) === tagKey(name));
  if (existing) return { changed: false, name: existing, taskCount: 0 };
  const catalog = ensureCatalog();
  const changed = mutate('Add tag', [catalog.id], record => { record.tags = names([...(Array.isArray(record.tags) ? record.tags : []), name]); });
  return { changed, name, taskCount: 0 };
}

export function renameTag(oldName, value) {
  const requested = validateTagName(value), oldKey = tagKey(oldName);
  const current = tagCatalog();
  const previous = current.find(tag => tagKey(tag) === oldKey);
  if (!previous) throw new Error('This tag is no longer available.');
  const target = current.find(tag => tagKey(tag) === tagKey(requested));
  const name = target && tagKey(target) !== oldKey ? target : requested;
  const tasks = all('task').filter(task => taskTags(task).some(tag => tagKey(tag) === oldKey));
  const catalog = ensureCatalog();
  const changed = mutate('Rename tag', [catalog.id, ...tasks.map(task => task.id)], (record, ...affected) => {
    // An existing task tag might not yet be in the saved catalog.
    record.tags = names([...rewriteTagAssignments(record.tags, oldName, name), name]);
    affected.forEach(task => { task.tags = rewriteTagAssignments(task.tags, oldName, name); });
  }, { history: `Renamed tag “${previous}” to “${name}”` });
  return { changed, name, previous, taskCount: tasks.length, merged: !!target && tagKey(target) !== oldKey };
}

export function removeTag(oldName) {
  const oldKey = tagKey(oldName), name = tagCatalog().find(tag => tagKey(tag) === oldKey);
  if (!name) return { changed: false, name: oldName, taskCount: 0 };
  const tasks = all('task').filter(task => taskTags(task).some(tag => tagKey(tag) === oldKey));
  const catalog = ensureCatalog();
  const changed = mutate('Remove tag', [catalog.id, ...tasks.map(task => task.id)], (record, ...affected) => {
    record.tags = rewriteTagAssignments(record.tags, oldName);
    affected.forEach(task => { task.tags = rewriteTagAssignments(task.tags, oldName); });
  }, { history: `Removed tag “${name}”` });
  return { changed, name, taskCount: tasks.length };
}

let closeManager = null;
export async function openTagManager() {
  // Load app UI only when opening the manager so the catalog and mutation
  // helpers remain usable without a DOM (and avoid module initialization cycles).
  const [{ toast }, dialogs] = await Promise.all([import('./app.js'), import('./dialogs.js')]);
  closeManager?.(); dialogs.close();
  const previousFocus = document.activeElement, app = document.getElementById('app');
  const previousInert = app?.inert;
  const scrim = document.createElement('div'); scrim.className = 'scrim';
  scrim.innerHTML = `<section class="dlg tag-manager" role="dialog" aria-modal="true" aria-labelledby="tag-manager-title">
    <h4 id="tag-manager-title">${icon('tag')}Manage tags</h4>
    <p class="hint" style="margin:0 0 14px">Rename tags across tasks. Removing a tag keeps your tasks.</p>
    <form data-tag-add style="display:flex;gap:8px;align-items:end;margin-bottom:12px">
      <label style="flex:1;min-width:0;font-size:13px">New tag<input class="field" name="name" placeholder="e.g. Important" autocomplete="off" style="display:block;margin-top:4px" autofocus></label>
      <button class="btn" type="submit">Add</button>
    </form>
    <div data-tag-message role="status" aria-live="polite" style="min-height:20px;font-size:13px;margin-bottom:4px"></div>
    <div data-tag-list></div>
    <div style="display:flex;gap:8px;justify-content:space-between;margin-top:16px">
      <button class="btn sec" type="button" data-tag-action="undo" disabled>${icon('undo')}Undo</button>
      <button class="btn" type="button" data-tag-action="done">Done</button>
    </div>
  </section>`;
  document.body.appendChild(scrim);
  if (app) app.inert = true;
  const dialog = scrim.firstElementChild, list = dialog.querySelector('[data-tag-list]');
  const message = dialog.querySelector('[data-tag-message]');
  const addInput = dialog.querySelector('[name="name"]');
  let editing = null, lastUndo = null, closed = false;
  const say = (text, error = false) => { message.textContent = text; message.style.color = error ? 'var(--red)' : 'var(--sec)'; };
  const focusables = () => [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),a[href]')].filter(el => el.getClientRects().length);
  const close = () => {
    if (closed) return;
    closed = true; unsubscribe(); document.removeEventListener('keydown', keydown, true);
    scrim.remove(); if (app) app.inert = previousInert;
    closeManager = null;
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    else document.querySelector('#app button, #app input')?.focus({ preventScroll: true });
  };
  closeManager = close;

  function draw() {
    const active = document.activeElement, draft = dialog.querySelector('[data-tag-edit]');
    const sameEdit = draft && tagKey(draft.dataset.tagEditName) === tagKey(editing);
    const draftValue = sameEdit ? draft.value : null, selection = sameEdit && active === draft ? [draft.selectionStart, draft.selectionEnd] : null;
    const focusedAction = active?.dataset?.tagAction, focusedName = active?.dataset?.tagName;
    const catalog = tagCatalog();
    if (editing && !catalog.some(name => tagKey(name) === tagKey(editing))) editing = null;
    const counts = new Map();
    all('task').forEach(task => new Set(taskTags(task).map(tagKey)).forEach(key => counts.set(key, (counts.get(key) || 0) + 1)));
    list.innerHTML = catalog.length ? catalog.map(name => {
      const count = counts.get(tagKey(name)) || 0;
      if (editing && tagKey(name) === tagKey(editing)) return `<form data-tag-rename style="padding:8px 0;border-top:1px solid var(--line)">
        <label style="display:block;font-size:13px">Rename ${esc(name)}<input class="field" data-tag-edit data-tag-edit-name="${esc(name)}" value="${esc(draftValue ?? name)}" autocomplete="off" style="margin-top:4px"></label>
        <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:6px"><button class="btn ghost" type="button" data-tag-action="cancel">Cancel</button><button class="btn" type="submit">Save</button></div>
      </form>`;
      return `<div style="display:flex;gap:6px;align-items:center;padding:8px 0;border-top:1px solid var(--line)">
        <div style="flex:1;min-width:0;overflow-wrap:anywhere"><span>${esc(name)}</span><span class="hint" style="display:block;font-size:12px">${count} ${count === 1 ? 'task' : 'tasks'}</span></div>
        <button class="btn ghost" type="button" data-tag-action="rename" data-tag-name="${esc(name)}" aria-label="Rename ${esc(name)}">Rename</button>
        <button class="btn ghost" type="button" data-tag-action="remove" data-tag-name="${esc(name)}" aria-label="Remove tag ${esc(name)}">Remove</button>
      </div>`;
    }).join('') : '<p class="hint">No tags yet.</p>';
    dialog.querySelector('[data-tag-action="undo"]').disabled = !lastUndo || store.undo.at(-1) !== lastUndo;
    if (selection) {
      const field = dialog.querySelector('[data-tag-edit]'); field?.focus({ preventScroll: true }); field?.setSelectionRange(...selection);
    } else if (active && !active.isConnected && focusedAction) {
      [...dialog.querySelectorAll('[data-tag-action]')].find(el => el.dataset.tagAction === focusedAction && el.dataset.tagName === focusedName)?.focus({ preventScroll: true });
    }
  }
  const unsubscribe = on(draw);
  const report = (result, text) => {
    if (result.changed) { lastUndo = store.undo.at(-1); toast(text, { undoable: true }); }
    say(text); draw();
  };
  function keydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (editing) { editing = null; draw(); addInput.focus(); } else close();
    } else if (event.key === 'Tab') {
      const items = focusables(), index = items.indexOf(document.activeElement);
      if (!items.length) return;
      if (event.shiftKey && index <= 0) { event.preventDefault(); items.at(-1).focus(); }
      else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0].focus(); }
    }
  }
  document.addEventListener('keydown', keydown, true);
  scrim.addEventListener('mousedown', event => { if (event.target === scrim) close(); });
  dialog.addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (event.target.matches('[data-tag-add]')) {
        const result = addTag(addInput.value);
        report(result, result.changed ? `Added “${result.name}”.` : `“${result.name}” already exists.`);
        if (result.changed) addInput.value = '';
        addInput.focus();
      } else if (event.target.matches('[data-tag-rename]')) {
        const result = renameTag(editing, dialog.querySelector('[data-tag-edit]').value);
        editing = null;
        report(result, result.merged ? `Merged into “${result.name}”.` : `Renamed to “${result.name}”.`);
        addInput.focus();
      }
    } catch (error) { say(error.message || 'Could not update this tag.', true); }
  });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('[data-tag-action]'); if (!button) return;
    const { tagAction: action, tagName: name } = button.dataset;
    if (action === 'done') { close(); return; }
    if (action === 'rename') {
      editing = name; say(''); draw();
      const input = dialog.querySelector('[data-tag-edit]'); input?.focus(); input?.select();
    } else if (action === 'cancel') { editing = null; draw(); addInput.focus(); }
    else if (action === 'remove') {
      const result = removeTag(name);
      report(result, `Removed “${name}”${result.taskCount ? ` from ${result.taskCount} ${result.taskCount === 1 ? 'task' : 'tasks'}` : ''}.`);
      addInput.focus();
    } else if (action === 'undo' && lastUndo && store.undo.at(-1) === lastUndo) {
      const label = undo(); lastUndo = null; editing = null;
      say(`Undone: ${label}.`); draw(); addInput.focus();
    }
  });
  draw(); requestAnimationFrame(() => { if (!closed) addInput.focus(); });
  return { close };
}
