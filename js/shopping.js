// A separate shopping list: purchases remove item content instead of creating
// task completions, history, Trash entries, or Undo snapshots.
import { store, all, get, create, mutate, flush } from './store.js';
import { shoppingTombstone } from './merge.js';
import { uid, esc } from './util.js';
import { icon } from './icons.js';

export function shoppingItems() {
  return all('shopping').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id));
}
export function shoppingItemName(value) {
  if (typeof value !== 'string') throw new Error('Enter an item to buy.');
  const name = value.replace(/[\r\n\t]+/g, ' ').trim();
  if (!name) throw new Error('Enter an item to buy.');
  if (/[\u0000-\u001f\u007f]/u.test(name)) throw new Error('Use a plain item name.');
  if ([...name].length > 200) throw new Error('Use 200 characters or fewer.');
  return name;
}
export function addShoppingItem(value) {
  return create({ id: uid('sh'), kind: 'shopping', title: shoppingItemName(value) }, null, { undoable: false, history: null });
}
export function editShoppingItem(id, value) {
  const item = get(id); if (item?.kind !== 'shopping') return false;
  const title = shoppingItemName(value);
  return mutate(null, id, record => { record.title = title; delete record.history; }, { history: null, undoable: false });
}
export function purchaseShoppingItem(id) {
  const item = get(id); if (item?.kind !== 'shopping') return false;
  const changed = mutate(null, id, record => {
    const marker = shoppingTombstone(record);
    for (const key of Object.keys(record)) delete record[key];
    Object.assign(record, marker);
  }, { history: null, undoable: false });
  // Normally empty because shopping writes never join task Undo. This also
  // prevents an old imported/editor snapshot from retaining a purchased name.
  for (let index = store.undo.length - 1; index >= 0; index--) {
    if (store.undo[index].snaps?.some(([recordId]) => recordId === id)) store.undo.splice(index, 1);
  }
  void flush();
  return changed;
}

let draft = '', error = '', initialized = false;
export function renderShoppingView() {
  const items = shoppingItems();
  return `<section class="shopping-view" aria-labelledby="shopping-title">
    <h1 class="lt" id="shopping-title"><span style="color:var(--accent)">${icon('shopping')}</span>Shopping</h1>
    <p class="shopping-description">Tick an item to remove it. Purchased items aren’t logged.</p>
    <form class="shopping-add" data-shopping-form>
      <label class="sr" for="shopping-new">Add a shopping item</label>
      <input id="shopping-new" class="field" data-shopping-new data-key="shopping-new" value="${esc(draft)}" placeholder="Add an item…" autocomplete="off" maxlength="200" required>
      <button class="btn" type="submit">${icon('plus')}Add</button>
    </form>
    <p class="shopping-error" data-shopping-error role="status">${esc(error)}</p>
    <p class="shopping-count" role="status">${items.length} ${items.length === 1 ? 'item' : 'items'} remaining</p>
    ${items.length ? `<ul class="shopping-items" aria-label="Shopping items">${items.map(item => `<li class="shopping-item">
      <input type="checkbox" class="cb" data-shopping-check="${esc(item.id)}" data-key="shopping-check-${esc(item.id)}" aria-label="Bought ${esc(item.title)}">
      <input class="shopping-name" data-shopping-title="${esc(item.id)}" data-key="shopping-name-${esc(item.id)}" aria-label="Item name: ${esc(item.title)}" value="${esc(item.title)}" autocomplete="off" maxlength="200">
    </li>`).join('')}</ul>` : '<p class="shopping-empty">Your shopping list is clear.</p>'}
  </section>`;
}
export function focusShoppingInput() {
  document.querySelector('[data-shopping-new]')?.focus();
}
export function commitShoppingEdits() {
  const input = document.activeElement;
  if (!input?.matches('[data-shopping-title]')) return;
  try { editShoppingItem(input.dataset.shoppingTitle, input.value); }
  catch { input.value = get(input.dataset.shoppingTitle)?.title || ''; }
}

export function initShopping({ render } = {}) {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;
  const redraw = () => render?.(true);
  addEventListener('pagehide', commitShoppingEdits);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') commitShoppingEdits(); });
  if (!document.querySelector('[data-shopping-css]')) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = new URL('./shopping.css', import.meta.url).href; link.dataset.shoppingCss = ''; document.head.appendChild(link);
  }
  const showError = message => { error = message; const element = document.querySelector('[data-shopping-error]'); if (element) element.textContent = message; };
  const commitName = input => {
    const item = get(input.dataset.shoppingTitle);
    if (!item || input.value === item.title) return;
    try { editShoppingItem(item.id, input.value); input.value = get(item.id)?.title || ''; showError(''); }
    catch (problem) { input.value = get(item.id)?.title || ''; showError(problem.message); }
  };
  document.addEventListener('input', event => { if (event.target.matches('[data-shopping-new]')) { draft = event.target.value; showError(''); } });
  document.addEventListener('submit', event => {
    if (!event.target.matches('[data-shopping-form]')) return;
    event.preventDefault();
    try { addShoppingItem(event.target.querySelector('[data-shopping-new]').value); draft = ''; error = ''; redraw(); focusShoppingInput(); }
    catch (problem) { showError(problem.message); focusShoppingInput(); }
  });
  document.addEventListener('change', event => {
    const input = event.target;
    if (input.matches('[data-shopping-title]')) {
      commitName(input);
      // Names save when editing ends; an empty name never implicitly deletes.
      return;
    }
    if (!input.matches('[data-shopping-check]') || !input.checked) return;
    const ids = shoppingItems().map(item => item.id), index = ids.indexOf(input.dataset.shoppingCheck);
    const next = ids[index + 1] || ids[index - 1];
    purchaseShoppingItem(input.dataset.shoppingCheck); error = ''; redraw();
    const focus = next && document.querySelector(`[data-shopping-check="${CSS.escape(next)}"]`);
    (focus || document.querySelector('[data-shopping-new]'))?.focus();
  });
  document.addEventListener('focusout', event => {
    if (event.target.matches('[data-shopping-title]')) commitName(event.target);
  });
  document.addEventListener('keydown', event => {
    const input = event.target;
    if (input.matches('[data-shopping-title]')) {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); commitName(input); input.blur(); }
      else if (event.key === 'Escape') { event.preventDefault(); input.value = get(input.dataset.shoppingTitle)?.title || ''; showError(''); input.blur(); }
    } else if (input.matches('[data-shopping-new]') && event.key === 'Escape') {
      event.preventDefault(); input.value = ''; draft = ''; showError(''); input.blur();
    }
  });
}
