// Dialogs shared across panels:
//   ingredient (add / stack / edit), log stock, edit stack, update opened item, edit history record,
//   plus quick actions (discard stack, used up, discard opened item, return to storage).
import { api } from './api.js?v=2.19';
import { store, changed, ingredientOptions } from './store.js?v=2.19';
import { amountControl } from './amount.js?v=2.19';
import {
  $, $$, esc, qty, fmtWhen, fmtDate, fmtLongDate, toast, openDialog, closeDialog, icon,
  formValues, clearErrors, showErrors, withBusy, confirmAction, storageOptions, activity, pad2, parseDateTime, focusSoon, catColor,
} from './ui.js?v=2.19';

// Fill dialog seals and segmented-control icons once.
$$('[data-seal]').forEach((el) => (el.innerHTML = icon(el.dataset.seal)));
$$('[data-seg-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', icon(el.dataset.segIcon)));

const show = (el, on) => { if (el) el.hidden = !on; };
const round2 = (n) => Math.round(n * 100) / 100;

async function save(dlg, form, request) {
  clearErrors(form);
  let saved = false;
  await withBusy($('[data-submit]', dlg), async () => {
    try {
      const res = await request();
      closeDialog(dlg);
      toast(res.message);
      saved = true;
    } catch (err) {
      showErrors(form, err);
    }
  });
  // Refresh the page after the button is free again, so the dialog can be reopened right away.
  if (saved) await changed();
}

async function act(request) {
  try {
    const res = await request();
    toast(res.message);
    await changed();
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

/* ================================================================ ingredient: add, stack, edit */
const ingDlg = $('#dlg-ingredient');
const ingForm = $('form', ingDlg);
let ingMode = 'new';            // new | stack | edit

function setIngMode(mode, existing = null) {
  ingMode = mode;
  const editing = mode === 'edit';
  const stacking = mode === 'stack';
  $$('[data-catalog]', ingDlg).forEach((el) => show(el, !stacking));
  $$('[data-stock-field]', ingDlg).forEach((el) => show(el, !editing));
  $$('[data-stack-only]', ingDlg).forEach((el) => show(el, stacking));
  const notice = $('[data-stack-notice]', ingDlg);
  show(notice, stacking);
  if (stacking && existing) {
    notice.innerHTML = `<b>${esc(existing.name)}</b> already exists (${qty(existing.on_hand, existing.unit)} on hand in ${existing.lot_count} stack${existing.lot_count === 1 ? '' : 's'}). Saving adds this amount as another stack with its own expiry date.`;
    if (!ingForm.storage_location.dataset.touched) ingForm.storage_location.value = existing.default_storage;
  }
  paintIngUnit(stacking && existing ? existing.unit : ingForm.unit.value);
  $('[data-qty-label]', ingDlg).innerHTML = stacking ? 'Amount to add<span class="req">•</span>' : 'Starting amount';
  $('[data-qty-hint]', ingDlg).textContent = stacking
    ? 'How much of it you are adding now, in the same unit.'
    : 'How much you have right now. Leave empty if none yet.';
  $('[data-submit]', ingDlg).textContent = editing ? 'Save changes' : stacking ? 'Add stack' : 'Save ingredient';
}

function paintIngUnit(unit) {
  $$('[data-unit]', ingDlg).forEach((u) => (u.textContent = unit || ''));
}

function ensureUnitOption(unit) {
  if (unit && ![...ingForm.unit.options].some((o) => o.value === unit)) {
    ingForm.unit.insertAdjacentHTML('beforeend', `<option value="${esc(unit)}">${esc(unit)}</option>`);
  }
}

export async function openIngredient(id = null) {
  if (!store.categories.length) await store.loadCategories();
  if (!store.ingredients.length) await store.loadIngredients();
  const ing = id ? store.ingredient(id) : null;

  ingForm.reset();
  clearErrors(ingForm);
  delete ingForm.storage_location.dataset.touched;
  ingForm.dataset.id = ing ? ing.id : '';
  ingForm.category_id.innerHTML = '<option value="" disabled selected hidden>Choose a category</option>' +
    store.categories.map((c) => `<option value="${c.id}" data-color="${catColor(c.id) || ''}">${esc(c.name)}</option>`).join('');
  ingForm.default_storage.innerHTML = storageOptions(ing ? ing.default_storage : 'Chiller');
  ingForm.storage_location.innerHTML = storageOptions('Chiller');

  $('[data-title]', ingDlg).textContent = ing ? `Edit ${ing.name}` : 'Add ingredient';
  $('[data-subtitle]', ingDlg).textContent = ing
    ? 'Change the details. Stock is changed through its stacks or Log stock.'
    : 'Type a name that already exists to add another stack of it.';

  if (ing) {
    ingForm.name.value = ing.name;
    ingForm.category_id.value = ing.category_id;
    ensureUnitOption(ing.unit);
    ingForm.unit.value = ing.unit;
    ingForm.reorder_point.value = ing.reorder_point;
    ingForm.target_stock.value = ing.target_stock;
    ingForm.notes.value = ing.notes || '';
  } else {
    // Left empty (grey 0 placeholder) so typing a number doesn't land next to a 0.
    ingForm.expiry_date.min = store.today;
  }
  setIngMode(ing ? 'edit' : 'new');
  $('[data-remove-ing]', ingDlg).hidden = !(ing && store.isAdmin());
  openDialog(ingDlg);
}

$('[data-remove-ing]', ingDlg).addEventListener('click', () => {
  const id = Number(ingForm.dataset.id);
  closeDialog(ingDlg);
  removeIngredient(id);
});

// Name suggestions: a styled list of existing ingredients (replaces the browser's own dropdown).
const suggest = $('#ing-suggest');
let suggestIndex = -1;
function closeSuggest() {
  suggest.hidden = true;
  suggestIndex = -1;
  ingForm.name.setAttribute('aria-expanded', 'false');
}
function renderSuggest() {
  const q = ingForm.name.value.trim().toLowerCase();
  const hits = ingMode === 'edit' || !q ? [] : store.ingredients.filter((i) => i.name.toLowerCase().includes(q)).slice(0, 6);
  if (!hits.length || (hits.length === 1 && hits[0].name.toLowerCase() === q)) { closeSuggest(); return; }
  suggest.innerHTML = '<div class="suggest-head">Already in the kitchen: pick one to add another stack</div>' +
    hits.map((i, n) => `<button type="button" role="option" data-name="${esc(i.name)}" class="${n === suggestIndex ? 'active' : ''}">
      <b>${esc(i.name)}</b><small>${qty(i.on_hand, i.unit)} on hand, ${i.lot_count} stack${i.lot_count === 1 ? '' : 's'}</small></button>`).join('');
  suggest.hidden = false;
  ingForm.name.setAttribute('aria-expanded', 'true');
}
function checkName() {
  if (ingMode === 'edit') return;
  const match = store.ingredientByName(ingForm.name.value);
  setIngMode(match ? 'stack' : 'new', match);
}
ingForm.name.addEventListener('input', () => { suggestIndex = -1; checkName(); renderSuggest(); });
ingForm.name.addEventListener('focus', renderSuggest);
ingForm.name.addEventListener('blur', () => setTimeout(closeSuggest, 150));
ingForm.name.addEventListener('keydown', (e) => {
  if (suggest.hidden) return;
  const items = $$('button', suggest);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    suggestIndex = (suggestIndex + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((b, n) => b.classList.toggle('active', n === suggestIndex));
  } else if (e.key === 'Enter' && suggestIndex >= 0) {
    e.preventDefault();
    items[suggestIndex].click();
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    e.preventDefault();
    closeSuggest();
  }
});
suggest.addEventListener('mousedown', (e) => e.preventDefault());
suggest.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-name]');
  if (!b) return;
  ingForm.name.value = b.dataset.name;
  closeSuggest();
  checkName();
  setTimeout(() => ingForm.quantity.focus(), 0);
});
ingForm.unit.addEventListener('change', () => { if (ingMode !== 'stack') paintIngUnit(ingForm.unit.value); });
ingForm.storage_location.addEventListener('change', () => { ingForm.storage_location.dataset.touched = '1'; });

ingForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const id = ingForm.dataset.id;
  const data = formValues(ingForm);
  // "Storage place" only shows when adding a stack to an existing ingredient. For a new one,
  // the starting amount goes to the "Usual storage place" chosen in the form.
  if (ingMode !== 'stack') delete data.storage_location;
  if (ingMode === 'stack' && !data.quantity) {
    showErrors(ingForm, { message: '', fields: { quantity: 'Enter the amount to add.' } });
    return;
  }
  save(ingDlg, ingForm, () => (id ? api.put(`ingredients.php?id=${id}`, data) : api.post('ingredients.php', data)));
});

export async function removeIngredient(id) {
  const ing = store.ingredient(id);
  if (!ing) return;
  const ok = await confirmAction({
    title: `Remove ${ing.name}?`,
    message: `This deletes the ingredient with its ${ing.lot_count} stack(s) and ${ing.in_use_count} opened item(s). Its history stays in Reports.`,
    confirmLabel: 'Remove ingredient', danger: true, seal: 'trash',
  });
  if (ok) act(() => api.del(`ingredients.php?id=${id}`));
}

/* ================================================================ log stock */
const stockDlg = $('#dlg-stock');
const stockForm = $('form', stockDlg);
const QTY_LABEL = { usage: 'Amount used', restock: 'Amount received', waste: 'Amount thrown out', opened: 'Amount to open' };
// Short notes under the Log stock fields, changing with "What happened?".
const TYPE_HINT = {
  usage: 'Used: taken out for cooking or service. It is subtracted from stock.',
  restock: 'Restocked: new stock from a delivery or purchase. It is added as a stack.',
  waste: 'Wasted: thrown out because it spoiled, expired or was dropped. It is subtracted and counted as waste.',
  opened: 'Opened: a pack was opened but not finished. It moves to In-use stock; the total stays the same until it is used.',
};
const AMOUNT_HINT = {
  usage: 'Drag the slider or type the amount. You cannot use more than what is available.',
  restock: 'How much came in. "Fill to target" adds just enough to reach the target stock.',
  waste: 'Drag the slider or type how much was thrown out.',
  opened: 'How much of the stack you opened, e.g. 1 bottle or 0.5 kg.',
};

const stockIng = () => store.ingredient(stockForm.ingredient_id.value);
const stockAmt = amountControl($('[data-amount]', stockDlg));
const lotText = (l, unit) => `${qty(l.quantity, unit)} in ${l.storage_location}, ${l.expiry_date ? `expires ${fmtDate(l.expiry_date)}` : 'no expiry date'}`;
const useText = (u, unit) => `Opened: ${qty(u.quantity_left, unit)} left in ${u.storage_location}${u.good_until ? `, good until ${fmtDate(u.good_until)}` : ''}`;

function fillSources(preset = null) {
  const ing = stockIng();
  const type = stockForm.type.value;
  const sel = stockForm.source;
  if (!ing || type === 'restock') { sel.innerHTML = '<option value="auto">Automatic</option>'; return; }
  let html;
  if (type === 'opened') {
    html = '<option value="auto">The stack that expires first</option>';
  } else {
    html = '<option value="auto">Automatic: opened items first, then the stack that expires first</option>';
    if (ing.in_use.length) {
      html += `<optgroup label="Opened items">${ing.in_use.map((u) => `<option value="use:${u.id}">${esc(useText(u, ing.unit))}</option>`).join('')}</optgroup>`;
    }
  }
  if (ing.lots.length) {
    html += `<optgroup label="Stacks">${ing.lots.map((l) => `<option value="lot:${l.id}">${esc(lotText(l, ing.unit))}</option>`).join('')}</optgroup>`;
  }
  sel.innerHTML = html;
  if (preset && [...sel.options].some((o) => o.value === preset)) sel.value = preset;
}

function sourceAmount(ing, type, source) {
  if (source.startsWith('lot:')) return ing.lots.find((l) => `lot:${l.id}` === source)?.quantity ?? 0;
  if (source.startsWith('use:')) return ing.in_use.find((u) => `use:${u.id}` === source)?.quantity_left ?? 0;
  if (type === 'opened') return ing.lots[0]?.quantity ?? 0;
  return ing.on_hand;
}

/** Set the slider's range to what is actually available for this entry. */
function configureAmount() {
  const type = stockForm.type.value;
  const ing = stockIng();
  if (!ing) { stockAmt.set({ max: 0, maxText: 'Choose an ingredient first' }); return; }
  const source = stockForm.source.value || 'auto';
  if (type === 'restock') {
    const toTarget = Math.max(0, Math.round((ing.target_stock - ing.on_hand) * 100) / 100);
    const max = Math.max(ing.target_stock, toTarget, 1);
    stockAmt.set({
      max, unit: ing.unit, value: '',
      maxText: ing.target_stock ? `Target ${qty(ing.target_stock, ing.unit)}` : '',
      quick: toTarget > 0 ? [{ label: `Fill to target (${qty(toTarget, ing.unit)})`, value: toTarget }] : [],
    });
    return;
  }
  const avail = Math.round(sourceAmount(ing, type, source) * 100) / 100;
  const where = type === 'opened' ? 'in this stack' : source === 'auto' ? 'on hand' : source.startsWith('use:') ? 'left in this opened item' : 'in this stack';
  stockAmt.set({ max: avail, unit: ing.unit, value: '', maxText: avail > 0 ? `${qty(avail, ing.unit)} ${where}` : 'Nothing available' });
}

function updateStockForm() {
  const type = stockForm.type.value;
  const ing = stockIng();
  $('[data-qty-label]', stockDlg).innerHTML = `${QTY_LABEL[type]}<span class="req">•</span>`;
  show($('[data-source-field]', stockDlg), type !== 'restock');
  $('[data-source-label]', stockDlg).textContent = type === 'opened' ? 'Open from' : 'Take from';
  show($('[data-storage-field]', stockDlg), type === 'restock' || type === 'opened');
  $('[data-storage-label]', stockDlg).innerHTML = (type === 'opened' ? 'Keep it in' : 'Put in') + '<span class="req">•</span>';
  show($('[data-restock-only]', stockDlg), type === 'restock');
  show($('[data-opened-only]', stockDlg), type === 'opened');
  $('[data-type-hint]', stockDlg).textContent = TYPE_HINT[type];
  $('[data-amount-hint]', stockDlg).textContent = AMOUNT_HINT[type];
  $('[data-source-hint]', stockDlg).textContent = type === 'opened'
    ? 'The stack the opened pack comes from. Automatic picks the one that expires first.'
    : 'Automatic takes from opened items first, then from the stack that expires first. Pick one to choose yourself.';
  $('[data-storage-hint]', stockDlg).textContent = type === 'opened'
    ? 'Where the opened pack is kept until it is finished.'
    : 'Where the new stock is put away.';

  const preview = $('[data-preview]', stockDlg);
  const n = parseFloat(stockForm.quantity.value);
  if (!ing || !Number.isFinite(n) || n <= 0) { preview.hidden = true; return; }
  preview.hidden = false;
  const source = stockForm.source.value || 'auto';
  const avail = sourceAmount(ing, type, source);
  let html; let warn = false;
  if (type === 'restock') {
    html = `On hand goes from <b>${qty(ing.on_hand, ing.unit)}</b> to <b>${qty(round2(ing.on_hand + n), ing.unit)}</b>.`;
  } else if (n > avail) {
    warn = true;
    html = `Only <b>${qty(avail, ing.unit)}</b> ${source === 'auto' && type !== 'opened' ? 'on hand' : 'in that source'}, so this is more than you have.`;
  } else if (type === 'opened') {
    html = `Moves <b>${qty(n, ing.unit)}</b> into In-use stock. The total stays <b>${qty(ing.on_hand, ing.unit)}</b> until it's used.`;
  } else {
    const after = round2(ing.on_hand - n);
    html = `On hand goes from <b>${qty(ing.on_hand, ing.unit)}</b> to <b>${qty(after, ing.unit)}</b>.` +
      (after <= ing.reorder_point && ing.on_hand > ing.reorder_point ? ' That is at or below the reorder point.' : '');
  }
  preview.classList.toggle('warn', warn);
  preview.innerHTML = html;
}

function defaultStorageFor(type, ing) {
  if (!ing) return 'Chiller';
  if (type === 'opened') return ing.default_storage === 'Freezer' ? 'Chiller' : ing.default_storage;
  return ing.default_storage;
}

async function showMoves(id) {
  const box = $('[data-moves]', stockDlg);
  box.hidden = true;
  if (!id) return;
  try {
    const res = await api.get(`stock.php?ingredient_id=${id}`);
    const ing = store.ingredient(id);
    const rows = res.records.slice(0, 5);
    if (!rows.length || Number(stockForm.ingredient_id.value) !== Number(id)) return;
    $('.moves', box).innerHTML = rows.map((m) => {
      const a = activity(m.type);
      const moved = m.type === 'opened' || m.type === 'returned';
      return `<li><span>${esc(fmtWhen(m.created_at, new Date()))}</span>
        <span>${esc(a.label)}${m.recorded_by ? ` by ${esc(m.recorded_by)}` : ''}${m.note ? `. ${esc(m.note)}` : ''}</span>
        <b class="${moved ? '' : m.quantity < 0 ? 'change-neg' : 'change-pos'}">${moved ? '' : m.quantity > 0 ? '+' : '−'}${qty(Math.abs(m.quantity), ing?.unit)}</b></li>`;
    }).join('');
    box.hidden = false;
  } catch { /* history is a nice-to-have here */ }
}

/** @param {number|null} id  ingredient id, or null to pick one in the dialog */
export async function openStock(id = null, type = 'usage', { source = null, expiry = null } = {}) {
  if (!store.ingredients.length) await store.loadIngredients();
  stockForm.reset();
  clearErrors(stockForm);
  stockForm.ingredient_id.innerHTML = ingredientOptions(id);
  const ing = id ? store.ingredient(id) : null;
  show($('[data-pick-ingredient]', stockDlg), !ing);
  const target = $('[data-stock-target]', stockDlg);
  show(target, !!ing);
  if (ing) {
    target.innerHTML = `<div><b>${esc(ing.name)}</b><br><small>${esc(ing.category)}, ${ing.lot_count} stack${ing.lot_count === 1 ? '' : 's'}${ing.in_use_count ? `, ${ing.in_use_count} opened` : ''}</small></div>
      <div style="text-align:right"><b>${qty(ing.on_hand, ing.unit)}</b><br><small>on hand</small></div>`;
  }
  $(`#t-${type}`).checked = true;
  stockForm.storage_location.innerHTML = storageOptions(defaultStorageFor(type, ing));
  stockForm.expiry_date.min = store.today;
  stockForm.good_until.min = store.today;
  if (expiry) stockForm.expiry_date.value = expiry;
  fillSources(source);
  configureAmount();
  updateStockForm();
  showMoves(id);
  openDialog(stockDlg);
  if (ing) focusSoon(stockDlg, stockForm.quantity);
}

stockForm.addEventListener('change', (e) => {
  if (e.target.name === 'type' || e.target.name === 'ingredient_id') {
    fillSources();
    stockForm.storage_location.value = defaultStorageFor(stockForm.type.value, stockIng());
  }
  if (['type', 'ingredient_id', 'source'].includes(e.target.name)) configureAmount();
  if (e.target.name === 'ingredient_id') showMoves(stockForm.ingredient_id.value);
  updateStockForm();
});
stockForm.addEventListener('input', updateStockForm);
stockForm.addEventListener('submit', (e) => {
  e.preventDefault();
  save(stockDlg, stockForm, () => api.post('stock.php', formValues(stockForm)));
});

/* ================================================================ edit stack */
const lotDlg = $('#dlg-lot');
const lotForm = $('form', lotDlg);
let currentLot = null;
const lotAmt = amountControl($('[data-amount]', lotDlg));

/** @param {object} lot  { id, quantity, storage_location, expiry_date, notes, ingredient, unit } */
export function openLot(lot) {
  currentLot = lot;
  lotForm.reset();
  clearErrors(lotForm);
  $('[data-title]', lotDlg).textContent = `Edit stack: ${lot.ingredient}`;
  $('[data-subtitle]', lotDlg).textContent = `${qty(lot.quantity, lot.unit)} in ${lot.storage_location}, ${lot.expiry_date ? `expires ${fmtLongDate(lot.expiry_date)}` : 'no expiry date'}.`;
  lotAmt.set({ max: lot.quantity, unit: lot.unit, value: lot.quantity, maxText: `${qty(lot.quantity, lot.unit)} in the stack now` });
  lotForm.storage_location.innerHTML = storageOptions(lot.storage_location);
  lotForm.expiry_date.value = lot.expiry_date || '';
  lotForm.notes.value = lot.notes || '';
  openDialog(lotDlg);
}
lotForm.addEventListener('submit', (e) => {
  e.preventDefault();
  save(lotDlg, lotForm, () => api.put(`lots.php?id=${currentLot.id}`, formValues(lotForm)));
});
$('[data-discard]', lotDlg).addEventListener('click', async () => {
  closeDialog(lotDlg);
  await discardLot(currentLot);
});

export async function discardLot(lot) {
  const ok = await confirmAction({
    title: `Discard ${qty(lot.quantity, lot.unit)} of ${lot.ingredient}?`,
    message: `This throws out the whole ${lot.storage_location} stack${lot.expiry_date ? ` expiring ${fmtLongDate(lot.expiry_date)}` : ''} and logs it as waste.`,
    confirmLabel: 'Discard stack', danger: true, seal: 'trash',
  });
  return ok ? act(() => api.post(`lots.php?id=${lot.id}&action=discard`)) : false;
}

/* ================================================================ opened items */
const iuDlg = $('#dlg-inuse');
const iuForm = $('form', iuDlg);
let currentItem = null;
const iuAmt = amountControl($('[data-amount]', iuDlg));

/** @param {object} item  { id, quantity_left, quantity_opened, storage_location, good_until, notes, ingredient, unit } */
export function openInUse(item) {
  currentItem = item;
  iuForm.reset();
  clearErrors(iuForm);
  $('[data-title]', iuDlg).textContent = `Update opened ${item.ingredient}`;
  $('[data-subtitle]', iuDlg).textContent = `Opened ${qty(item.quantity_opened, item.unit)}, ${qty(item.quantity_left, item.unit)} left.`;
  $('[data-left-hint]', iuDlg).textContent = 'Slide to what is left now. The difference is logged as used.';
  const left = item.quantity_left;
  iuAmt.set({
    max: left, unit: item.unit, value: left, maxText: `${qty(left, item.unit)} left now`,
    quick: [
      { label: 'Empty', value: 0 },
      { label: '¼', value: Math.round(left * 25) / 100 },
      { label: '½', value: Math.round(left * 50) / 100 },
      { label: '¾', value: Math.round(left * 75) / 100 },
    ],
  });
  iuForm.storage_location.innerHTML = storageOptions(item.storage_location);
  iuForm.good_until.value = item.good_until || '';
  iuForm.notes.value = item.notes || '';
  updateIuPreview();
  openDialog(iuDlg);
  focusSoon(iuDlg, iuForm.quantity_left, true);
}
function updateIuPreview() {
  const p = $('[data-preview]', iuDlg);
  const n = parseFloat(iuForm.quantity_left.value);
  if (!currentItem || !Number.isFinite(n) || n === currentItem.quantity_left) { p.hidden = true; return; }
  p.hidden = false;
  const used = round2(currentItem.quantity_left - n);
  p.classList.toggle('warn', used < 0);
  p.innerHTML = used < 0
    ? `Only <b>${qty(currentItem.quantity_left, currentItem.unit)}</b> was left. To add more, open more stock.`
    : `Logs <b>${qty(used, currentItem.unit)}</b> as used.${n === 0 ? ' The item is then used up.' : ''}`;
}
iuForm.addEventListener('input', updateIuPreview);
iuForm.addEventListener('submit', (e) => {
  e.preventDefault();
  save(iuDlg, iuForm, () => api.put(`inuse.php?id=${currentItem.id}`, formValues(iuForm)));
});
$('[data-return]', iuDlg).addEventListener('click', async () => {
  closeDialog(iuDlg);
  await returnInUse(currentItem);
});

export async function usedUp(item) {
  const ok = await confirmAction({
    title: `Mark ${item.ingredient} as used up?`,
    message: `The ${qty(item.quantity_left, item.unit)} left is logged as used and taken off the stock.`,
    confirmLabel: 'Mark used up', seal: 'check',
  });
  return ok ? act(() => api.post(`inuse.php?id=${item.id}&action=used-up`)) : false;
}
export async function discardInUse(item) {
  const ok = await confirmAction({
    title: `Discard the opened ${item.ingredient}?`,
    message: `The ${qty(item.quantity_left, item.unit)} left is thrown out and logged as waste.`,
    confirmLabel: 'Discard', danger: true, seal: 'trash',
  });
  return ok ? act(() => api.post(`inuse.php?id=${item.id}&action=discard`)) : false;
}
export async function returnInUse(item) {
  const ok = await confirmAction({
    title: `Put ${item.ingredient} back into storage?`,
    message: `The ${qty(item.quantity_left, item.unit)} left goes back onto its stack. Use this when it was opened by mistake or not needed.`,
    confirmLabel: 'Return to storage', seal: 'undo',
  });
  return ok ? act(() => api.post(`inuse.php?id=${item.id}&action=return`)) : false;
}

/* ================================================================ edit history record (admins) */
const recDlg = $('#dlg-record');
const recForm = $('form', recDlg);
let currentRec = null;
const AMOUNT_LABEL = { usage: 'Amount used', waste: 'Amount thrown out', restock: 'Amount received', adjustment: 'Change' };

function toLocalInput(sqlDateTime) {
  const d = parseDateTime(sqlDateTime);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** @param {object} rec  a row from reports.php?view=history */
export function openRecord(rec) {
  currentRec = rec;
  recForm.reset();
  clearErrors(recForm);
  $('[data-title]', recDlg).textContent = `Edit record: ${rec.label}`;
  $('[data-subtitle]', recDlg).textContent = `${rec.ingredient_name ? `${rec.ingredient_name}, ` : ''}recorded by ${rec.recorded_by || 'a removed user'}.`;
  const info = $('[data-record-info]', recDlg);
  info.hidden = true;

  const amountField = $('[data-amount-field]', recDlg);
  show(amountField, rec.is_stock);
  recForm.amount.disabled = !rec.amount_editable;
  if (rec.is_stock) {
    $('[data-amount-label]', recDlg).textContent = AMOUNT_LABEL[rec.action] || 'Amount';
    $('[data-unit]', recDlg).textContent = rec.unit || '';
    const adj = rec.action === 'adjustment';
    recForm.amount.value = adj ? rec.quantity_change : Math.abs(rec.quantity_change);
    recForm.amount.min = adj ? '' : '0';
    $('[data-amount-hint]', recDlg).textContent = adj
      ? 'Use a minus sign for a decrease. The stack is corrected to match.'
      : 'The stack or opened item it came from is corrected to match.';
    if (!rec.amount_editable) {
      info.hidden = false;
      info.textContent = 'The stock this record changed has been removed, so only the note and date can change.';
    }
  }
  if (rec.is_transfer) {
    info.hidden = false;
    info.textContent = 'This record moved stock between storage and In-use stock. You can change its note and date. To undo it, use Return to storage on the In-use stock page.';
  }
  show($('[data-delete]', recDlg), true);
  recForm.created_at.value = toLocalInput(rec.created_at);
  recForm.note.value = rec.details || '';
  openDialog(recDlg);
}

recForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const data = formValues(recForm);
  if (!currentRec.is_stock || !currentRec.amount_editable) delete data.amount;
  save(recDlg, recForm, () => api.put(`records.php?id=${currentRec.id}`, data));
});

$('[data-delete]', recDlg).addEventListener('click', async () => {
  closeDialog(recDlg);
  await deleteRecord(currentRec);
});

export async function deleteRecord(rec) {
  const what = `${rec.label}${rec.ingredient_name ? `: ${rec.ingredient_name}` : ''}, ${fmtWhen(rec.created_at, new Date())}.`;
  const amount = rec.quantity_change !== null ? qty(Math.abs(rec.quantity_change), rec.unit) : '';
  const canUndo = rec.is_stock && rec.amount_editable;
  let message = `${what} The line is removed from the history.`;
  if (rec.is_stock && !rec.amount_editable) message += ' The stock it changed no longer exists, so nothing else changes.';
  if (rec.is_transfer) message += ' Stock stays where it is now.';
  const res = await confirmAction({
    title: 'Delete this record?',
    message,
    confirmLabel: 'Delete record', danger: true, seal: 'trash',
    option: canUndo ? {
      label: `Also undo its stock change (${rec.quantity_change < 0 ? `put ${amount} back onto` : `take ${amount} off`} the stack or opened item it changed)`,
      checked: true,
    } : null,
  });
  if (!res) return false;
  const keep = canUndo && !res.option;
  return act(() => api.del(`records.php?id=${rec.id}${keep ? '&stock=keep' : ''}`));
}
