// Ingredient tracking: everything in stock, shown three ways in one card.
//  - Ingredients: one row per ingredient, grouped by category. Open a row to see its stacks.
//  - Storage places: what is in the Freezer, Chiller, Pantry and Dry Storage right now.
//  - Categories: how ingredients are grouped and what needs attention in each (admins manage them here).
// The list and storage views share the same search and filters.
import { api } from '../api.js?v=2.19';
import { store, changed } from '../store.js?v=2.19';
import {
  openStock, openIngredient, removeIngredient, openLot, discardLot, openInUse, usedUp,
} from '../forms.js?v=2.19';
import {
  $, $$, esc, qty, fmtDate, fmtLongDate, dueText, urgency, panelHead, icon, STATUS_LABEL, STORAGE, storageTag, storageKey,
  toast, openDialog, closeDialog, formValues, clearErrors, showErrors, withBusy, confirmAction, lastsText, forecastTip, fadeIn,
  catColor, catDot, catStyle, CATEGORY_COLORS,
} from '../ui.js?v=2.19';

let el;
const filters = { q: '', category: '', status: '', storage: '' };
let catQ = '';                       // the search box in the Categories view
const expanded = new Set();          // ingredient ids open in the list
const openStacks = new Set();        // "Freezer|12": ingredient rows open in a storage place

const VIEWS = {
  list: {
    label: 'Ingredients', icon: 'list', title: 'Stock availability', search: 'Search ingredients',
    sub: 'The bar shows stock against the target; the dark tick is the reorder point. Open a row to see its stacks.',
  },
  storage: {
    label: 'Storage places', icon: 'storage', title: 'Storage places', search: 'Find an ingredient in storage',
    sub: 'What is in the Freezer, Chiller, Pantry and Dry Storage right now. Opened items are listed where they are kept. Click an ingredient to see its stacks, soonest first.',
  },
  categories: {
    label: 'Categories', icon: 'tag', title: 'Categories', search: 'Find a category',
    sub: 'How ingredients are grouped, where they are kept, and what needs attention in each. View in list shows a category’s ingredients.',
  },
};
let view = 'list';

const BLURB = {
  Freezer: 'Frozen meat, seafood, broth and noodles',
  Chiller: 'Fresh fish, produce, dairy and opened sauces',
  Pantry: 'Sauces, seasonings and drinks',
  'Dry Storage': 'Rice, dry noodles, nori and supplies',
};

const catDlg = document.getElementById('dlg-category');
const catForm = $('form', catDlg);

export default {
  id: 'ingredients',
  crumb: 'Ingredient tracking',

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'ingredients',
      icon: 'bowl',
      title: 'Ingredient tracking',
      sub: 'Everything in stock, by ingredient, storage place or category.',
      actions: `
        <span class="count-tag neutral" data-total></span>
        <button class="btn btn-outline" type="button" data-act="add">${icon('plus')} Add ingredient</button>`,
    }) + `
      <nav class="view-tabs" aria-label="Ingredient tracking views">
        ${Object.entries(VIEWS).map(([k, v]) => `<button type="button" data-ing-view="${k}" aria-pressed="false">${icon(v.icon)}<span>${v.label}</span></button>`).join('')}
      </nav>
      <section class="card ing-card">
        <div class="card-head">
          <h2 data-view-title></h2>
          <p class="sub" data-view-sub></p>
        </div>
        <div class="toolbar" role="search">
          <label class="search grow">
            <span class="sr-only" data-search-label>Search</span>
            ${icon('search')}
            <input class="input" type="search" data-filter="q">
          </label>
          <label data-for="list storage"><span class="sr-only">Category</span><select class="select" data-filter="category"></select></label>
          <label data-for="list storage"><span class="sr-only">Storage place</span>
            <select class="select" data-filter="storage">
              <option value="">All storage places</option>
              ${STORAGE.map((s) => `<option value="${s}">${s}</option>`).join('')}
            </select>
          </label>
          <label data-for="list storage"><span class="sr-only">Stock level</span>
            <select class="select" data-filter="status">
              <option value="">All stock levels</option>
              <option value="low">Low or out of stock</option>
              <option value="soon">Will run low soon</option>
              <option value="expiring">Expiring within 7 days</option>
              <option value="opened">Has opened items</option>
              <option value="over">Overstock</option>
              <option value="ok">In range</option>
            </select>
          </label>
          <span class="toolbar-acts">
            <button class="btn btn-outline" type="button" data-act="toggle-all" data-for="list storage">Show all stacks</button>
            <button class="btn btn-outline" type="button" data-act="new-cat" data-for="categories" data-admin-only hidden>${icon('plus')} Add category</button>
          </span>
        </div>
        <div class="filter-note" data-filter-note role="status" hidden></div>

        <div class="table-wrap" data-body="list">
          <table class="table ing-table">
            <colgroup><col><col class="c-onhand"><col class="c-stacks"><col class="c-reorder"><col class="c-target"><col class="c-expiry"><col class="c-status"><col class="c-acts"></colgroup>
            <thead><tr>
              <th scope="col">Ingredient</th>
              <th scope="col">On hand</th>
              <th scope="col">Stacks</th>
              <th scope="col"><span data-tip="Reorder point: restock when stock falls to this amount">Reorder</span></th>
              <th scope="col"><span data-tip="The amount to fill up to when restocking">Target</span></th>
              <th scope="col">Next expiry</th>
              <th scope="col">Availability</th>
              <th scope="col" class="actions"><span class="sr-only">Actions</span></th>
            </tr></thead>
            <tbody data-rows><tr><td colspan="8" class="loading">Loading ingredients…</td></tr></tbody>
          </table>
        </div>

        <div class="storage-grid" data-body="storage" data-grid hidden></div>

        <div class="table-wrap" data-body="categories" hidden>
          <table class="table cat-table">
            <thead><tr>
              <th scope="col">Category</th>
              <th scope="col">Kept in</th>
              <th scope="col" class="num">Ingredients</th>
              <th scope="col" class="num">Low or out</th>
              <th scope="col" class="num">Expiring within 7 days</th>
              <th scope="col" class="num">Opened</th>
              <th scope="col" class="actions"><span class="sr-only">Actions</span></th>
            </tr></thead>
            <tbody data-cats><tr><td colspan="7" class="loading">Loading categories…</td></tr></tbody>
          </table>
        </div>
      </section>`;

    el.addEventListener('input', (e) => {
      const f = e.target.dataset.filter;
      if (!f) return;
      if (f === 'q' && view === 'categories') catQ = e.target.value;
      else filters[f] = e.target.value;
      forgetLinkFilter();
      render();
    });
    el.addEventListener('click', (e) => {
      const v = e.target.closest('[data-ing-view]');
      if (v) { setView(v.dataset.ingView, true); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = b.dataset.id ? Number(b.dataset.id) : null;
      const ing = id ? store.ingredient(id) : null;
      switch (b.dataset.act) {
        case 'stock': openStock(id); break;
        case 'add': openIngredient(); break;
        case 'edit': openIngredient(id); break;
        case 'remove': removeIngredient(id); break;
        case 'expand':
          expanded.has(id) ? expanded.delete(id) : expanded.add(id);
          render();
          break;
        case 'stacks': {                       // a row in a storage place
          const key = b.dataset.key;
          openStacks.has(key) ? openStacks.delete(key) : openStacks.add(key);
          render();
          $(`[data-key="${CSS.escape(key)}"]`, el)?.focus();
          break;
        }
        case 'toggle-all': toggleAll(); break;
        case 'show-place': showInList({ storage: b.dataset.loc }); break;
        case 'show-cat': showInList({ category: b.dataset.id }); break;
        case 'new-cat': openCategory(null); break;
        case 'edit-cat': openCategory(store.categories.find((c) => c.id === id)); break;
        case 'remove-cat': removeCategory(store.categories.find((c) => c.id === id)); break;
        case 'clear':
          if (view === 'categories') catQ = '';
          else Object.assign(filters, { q: '', category: '', status: '', storage: '' });
          forgetLinkFilter();
          syncFilterInputs();
          render();
          break;
        default: {
          const sid = Number(b.dataset.sid);
          const lot = ing?.lots.find((l) => l.id === sid);
          const item = ing?.in_use.find((u) => u.id === sid);
          const ctx = { ingredient: ing?.name, unit: ing?.unit };
          if (b.dataset.act === 'lot-edit' && lot) openLot({ ...lot, ...ctx });
          if (b.dataset.act === 'lot-open' && lot) openStock(ing.id, 'opened', { source: `lot:${lot.id}` });
          if (b.dataset.act === 'lot-discard' && lot) discardLot({ ...lot, ...ctx });
          if (b.dataset.act === 'use-update' && item) openInUse({ ...item, ...ctx });
          if (b.dataset.act === 'use-done' && item) usedUp({ ...item, ...ctx });
        }
      }
    });

    catForm.addEventListener('submit', saveCategory);
    catForm.addEventListener('input', (e) => {
      if (e.target.matches('[data-custom-color]')) {
        const custom = catForm.querySelector('input[name=color][value=custom]');
        custom.checked = true;
        custom.nextElementSibling.style.setProperty('--cat', e.target.value);
      }
      previewColor();
    });
    catForm.addEventListener('change', (e) => { if (e.target.matches('input[name=color]')) previewColor(); });
    // the "any other color" swatch opens the color chooser
    catForm.addEventListener('click', (e) => {
      const sw = e.target.closest('.swatch.custom');
      if (sw && !e.target.matches('[data-custom-color]')) { e.preventDefault(); sw.querySelector('input[type=radio]').checked = true; $('[data-custom-color]', catDlg).click(); previewColor(); }
    });
  },

  async show(params = {}) {
    // Opening the page (e.g. from the sidebar) starts on the Ingredients list with everything showing.
    // Links like Kitchen status or the overview pass the view and the one filter they need.
    Object.assign(filters, { q: '', category: '', status: '', storage: '' });
    catQ = '';
    for (const k of ['status', 'category', 'storage', 'q']) if (params[k] !== undefined) filters[k] = params[k];
    view = VIEWS[params.view] ? params.view : 'list';
    await this.refresh();
  },

  async refresh() {
    try {
      await Promise.all([
        store.loadIngredients(),
        view === 'categories' || !store.categories.length ? store.loadCategories() : null,
      ]);
    } catch (err) {
      const msg = `<div class="empty"><strong>Couldn’t load ingredients.</strong><span>${esc(err.message)}</span></div>`;
      $('[data-rows]', el).innerHTML = `<tr><td colspan="8">${msg}</td></tr>`;
      $('[data-grid]', el).innerHTML = msg;
      $('[data-cats]', el).innerHTML = `<tr><td colspan="7">${msg}</td></tr>`;
      return;
    }
    $('[data-filter=category]', el).innerHTML = '<option value="">All categories</option>' +
      store.categories.map((c) => `<option value="${c.id}" data-color="${catColor(c.id) || ''}">${esc(c.name)}</option>`).join('');
    syncFilterInputs();
    render();
  },
};

/* ---------------------------------------------------------------- views and filters */
function setView(next, byHand = false) {
  if (!VIEWS[next] || next === view) return;
  view = next;
  if (byHand) {
    forgetLinkFilter();
    if (view === 'categories') store.loadCategories().then(render).catch(() => {});
  }
  syncFilterInputs();
  render();
  fadeIn($(`[data-body="${view}"]`, el)?.closest('.card'));
}

/** "View in list" from a storage place or a category: the list with just that one filter. */
function showInList(only) {
  Object.assign(filters, { q: '', category: '', status: '', storage: '' }, only);
  forgetLinkFilter();
  setView('list');
  syncFilterInputs();
  render();
  el.scrollIntoView({ block: 'start' });
}

/** Once the view or filters are changed by hand, drop the filter from the address (e.g. #ingredients?status=low). */
function forgetLinkFilter() {
  if (location.hash.includes('?')) history.replaceState(null, '', '#ingredients');
}

function syncFilterInputs() {
  for (const [k, v] of Object.entries(filters)) {
    const input = $(`[data-filter=${k}]`, el);
    if (input) input.value = k === 'q' && view === 'categories' ? catQ : v;
  }
}

function matches(i) {
  const q = filters.q.toLowerCase();
  if (q && !`${i.name} ${i.category}`.toLowerCase().includes(q)) return false;
  if (filters.category && i.category_id !== Number(filters.category)) return false;
  if (filters.storage && !i.lots.some((l) => l.storage_location === filters.storage) && !i.in_use.some((u) => u.storage_location === filters.storage)) return false;
  if (filters.status === 'low' && !(i.status === 'low' || i.status === 'out')) return false;
  if (filters.status === 'soon' && !i.forecast?.low_soon) return false;
  if (filters.status === 'over' && i.status !== 'over') return false;
  if (filters.status === 'ok' && i.status !== 'ok') return false;
  if (filters.status === 'expiring' && !i.expiring_soon) return false;
  if (filters.status === 'opened' && !i.in_use_count) return false;
  return true;
}

/** The parts of the card that change with the view: title, note, search, buttons. */
function paintChrome() {
  const v = VIEWS[view];
  $('[data-view-title]', el).textContent = v.title;
  $('[data-view-sub]', el).textContent = v.sub;
  $$('[data-ing-view]', el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ingView === view)));
  $$('[data-body]', el).forEach((n) => (n.hidden = n.dataset.body !== view));
  $$('[data-for]', el).forEach((n) => {
    const adminOnly = n.hasAttribute('data-admin-only') && !store.isAdmin();
    n.hidden = adminOnly || !n.dataset.for.split(' ').includes(view);
  });
  const search = $('[data-filter=q]', el);
  search.placeholder = v.search;
  $('[data-search-label]', el).textContent = v.search;
}

/** Say plainly when a filter is hiding something, with a one-click way back to all of it. */
function paintFilterNote(shown, total, noun) {
  const active = [];
  for (const k of ['q', 'category', 'storage', 'status']) {
    const input = $(`[data-filter=${k}]`, el);
    const value = k === 'q' && view === 'categories' ? catQ : filters[k];
    const on = Boolean(value) && (k === 'q' || view !== 'categories');
    (input.closest('.select-wrap') || input.closest('label')).classList.toggle('is-filtered', on);
    if (!on) continue;
    active.push(k === 'q' ? `“${esc(value)}”` : esc(input.selectedOptions[0]?.textContent || value));
  }
  const note = $('[data-filter-note]', el);
  note.hidden = !active.length || !total;
  if (note.hidden) return;
  const hidden = total - shown;
  note.innerHTML = `${icon('alert')}<span>Showing <b>${shown} of ${total}</b> ${noun}: ${active.join(' · ')}.
    ${hidden ? `${hidden} other${hidden === 1 ? ' is' : 's are'} hidden by the filter.` : ''}</span>
    <button class="btn btn-outline btn-sm" type="button" data-act="clear">Show all ${noun}</button>`;
}

function render() {
  const all = store.ingredients;
  $('[data-total]', el).textContent = `${all.length} ingredient${all.length === 1 ? '' : 's'} tracked`;
  paintChrome();
  if (view === 'list') renderList();
  if (view === 'storage') renderStorage();
  if (view === 'categories') renderCategories();
}

/* ---------------------------------------------------------------- Ingredients (list) */
function renderList() {
  const all = store.ingredients;
  const list = all.filter(matches);
  paintFilterNote(list.length, all.length, 'ingredients');
  $('[data-act=toggle-all]', el).textContent = list.length && list.every((i) => expanded.has(i.id)) ? 'Hide all stacks' : 'Show all stacks';

  const body = $('[data-rows]', el);
  if (!all.length) {
    body.innerHTML = `<tr><td colspan="8">${noIngredients()}</td></tr>`;
    return;
  }
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="8"><div class="empty"><strong>No ingredients match these filters.</strong>
      <button class="btn btn-outline btn-sm" data-act="clear">Clear filters</button></div></td></tr>`;
    return;
  }

  const groups = new Map();
  for (const i of list) {
    if (!groups.has(i.category)) groups.set(i.category, []);
    groups.get(i.category).push(i);
  }
  let html = '';
  for (const [name, items] of groups) {
    const low = items.filter((i) => i.status === 'low' || i.status === 'out').length;
    const soon = items.filter((i) => i.expiring_soon).length;
    html += `<tr class="group cat-row"${catStyle(items[0].category_id)}><td colspan="8"><span class="group-label">${catDot(items[0].category_id)}<span class="group-name">${esc(name)}</span>
      <span class="count">${items.length} item${items.length === 1 ? '' : 's'}</span>
      ${low ? `<span class="group-flag red">${low} low or out</span>` : ''}
      ${soon ? `<span class="group-flag orange">${soon} expiring within 7 days</span>` : ''}</span></td></tr>`;
    for (const i of items) {
      html += row(i);
      if (expanded.has(i.id)) html += stackRows(i);
    }
  }
  body.innerHTML = html;
}

function noIngredients() {
  return `<div class="empty">${icon('bowl')}<strong>No ingredients yet.</strong>
    <span>Add what the kitchen keeps in stock to start tracking it.</span>
    <button class="btn btn-primary btn-sm" data-act="add">Add the first ingredient</button></div>`;
}

function expiryCell(dateStr, days) {
  if (!dateStr) return '<span class="item-sub">No date</span>';
  const u = urgency(days, store.soonDays);
  return `<span class="expiry-cell ${u}"><b>${fmtDate(dateStr)}</b><small>${dueText(days)}</small></span>`;
}

function row(i) {
  const flagged = i.status === 'low' || i.status === 'out' || i.expiring_soon;
  const scale = Math.max(i.target_stock, i.on_hand, i.reorder_point, 0.01);
  const fill = Math.min(100, (i.on_hand / scale) * 100);
  const mark = Math.min(100, (i.reorder_point / scale) * 100);
  const flagWhy = [
    i.status === 'out' ? 'Out of stock' : i.status === 'low' ? 'At or below reorder point' : '',
    i.expiring_soon ? dueText(i.days_to_expiry) : '',
  ].filter(Boolean).join('<br>');
  const open = expanded.has(i.id);
  const stacks = i.lot_count + i.in_use_count;

  return `<tr class="cat-row ing-row${open ? ' is-open' : ''}"${catStyle(i.category_id)}>
    <td><div class="ing-cell">
      <button class="expand" type="button" data-act="expand" data-id="${i.id}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} stacks of ${esc(i.name)}" ${stacks ? '' : 'disabled'}>${icon('right')}</button>
      <span class="flag ${flagged ? 'on' : ''}" ${flagged ? `data-tip="${esc(flagWhy)}" role="img" aria-label="Needs attention"` : ''}></span>
      <div><div class="item-name">${esc(i.name)}</div><div class="item-sub">Usually in ${esc(i.default_storage)}</div></div></div></td>
    <td><div class="onhand"><b>${qty(i.on_hand, i.unit)}</b>
      <div class="meter ${i.status}" role="img" aria-label="${Math.round((i.on_hand / Math.max(i.target_stock, 0.01)) * 100)}% of target">
        <span class="meter-fill" style="width:${fill}%"></span>
        <span class="meter-mark" style="left:calc(${mark}% - 1px)"></span>
      </div>${lasts(i)}</div></td>
    <td><span class="stack-count"><b>${i.lot_count}</b> stack${i.lot_count === 1 ? '' : 's'}${i.in_use_count ? `<span class="stack-opened"><b>${i.in_use_count}</b> opened</span>` : ''}</span></td>
    <td class="levels">${qty(i.reorder_point, i.unit)}</td>
    <td class="levels">${i.target_stock > 0 ? qty(i.target_stock, i.unit) : '<span class="item-sub">Not set</span>'}</td>
    <td>${expiryCell(i.next_expiry, i.days_to_expiry)}</td>
    <td><span class="pill pill-${i.status}">${STATUS_LABEL[i.status]}</span></td>
    <td class="actions row-actions">
      <button class="btn btn-text" type="button" data-act="stock" data-id="${i.id}">Log stock</button>
      <button class="btn btn-text" type="button" data-act="edit" data-id="${i.id}">Edit</button>
    </td>
  </tr>`;
}

/** Usage forecast under the amount: how long the stock lasts, with the details in a tooltip. */
function lasts(i) {
  const f = i.forecast;
  if (!f || f.state === 'idle' || (f.state === 'ok' && i.on_hand <= 0)) return '';
  const tip = esc(forecastTip(f, i.unit, store.forecastDays));
  if (f.state === 'learning') return `<small class="lasts learning" tabindex="0" data-tip="${tip}">Learning usage</small>`;
  const warn = f.low_soon || ((i.status === 'low' || i.status === 'out') && f.days_left < store.planDays);
  return `<small class="lasts ${warn ? 'warn' : ''}" tabindex="0" data-tip="${tip}">${icon('forecast')}Lasts ${lastsText(f.days_left)}</small>`;
}

function stackRows(i) {
  const lots = i.lots.map((l) => `<tr class="stack-row cat-row"${catStyle(i.category_id)}>
      <td colspan="2"><span class="stack-label"><span class="dot"></span><b>${qty(l.quantity, i.unit)}</b> sealed stack</span></td>
      <td colspan="3"><div class="stack-meta">${storageTag(l.storage_location)}<span class="item-sub">${l.notes ? esc(l.notes) : `Received ${fmtDate(l.received_at.slice(0, 10))}`}</span></div></td>
      <td colspan="2">${expiryCell(l.expiry_date, l.days_left)}</td>
      <td class="actions stack-actions">
        <button class="btn btn-text" type="button" data-act="lot-open" data-id="${i.id}" data-sid="${l.id}">Open</button>
        <button class="btn btn-text" type="button" data-act="lot-edit" data-id="${i.id}" data-sid="${l.id}">Edit</button>
      </td></tr>`).join('');
  const opened = i.in_use.map((u) => `<tr class="stack-row cat-row"${catStyle(i.category_id)}>
      <td colspan="2"><span class="stack-label"><span class="dot opened"></span><b>${qty(u.quantity_left, i.unit)}</b> left of ${qty(u.quantity_opened, i.unit)} opened</span></td>
      <td colspan="3"><div class="stack-meta">${storageTag(u.storage_location)}<span class="item-sub">Opened ${fmtDate(u.opened_at.slice(0, 10))}${u.opened_by ? ` by ${esc(u.opened_by)}` : ''}</span></div></td>
      <td colspan="2">${u.good_until ? `<span class="item-sub">Good until</span> ${expiryCell(u.good_until, u.days_left)}` : '<span class="item-sub">No date</span>'}</td>
      <td class="actions stack-actions">
        <button class="btn btn-text" type="button" data-act="use-update" data-id="${i.id}" data-sid="${u.id}">Update</button>
        <button class="btn btn-text" type="button" data-act="use-done" data-id="${i.id}" data-sid="${u.id}">Used up</button>
      </td></tr>`).join('');
  const rows = opened + lots;
  if (!rows) return `<tr class="stack-row cat-row is-last"${catStyle(i.category_id)}><td colspan="8" class="item-sub">No stock left. Use Log stock → Restocked to add some.</td></tr>`;
  // the last stack closes the tree line that links the stacks to their ingredient
  const at = rows.lastIndexOf('<tr class="stack-row cat-row"');
  return rows.slice(0, at) + rows.slice(at).replace('<tr class="stack-row cat-row"', '<tr class="stack-row cat-row is-last"');
}

/** Show or hide every stack in the current view. */
function toggleAll() {
  if (view === 'list') {
    const all = store.ingredients.filter(matches);
    const open = all.every((i) => expanded.has(i.id));
    all.forEach((i) => (open ? expanded.delete(i.id) : expanded.add(i.id)));
  } else {
    const keys = storageKeys();
    const open = keys.every((k) => openStacks.has(k));
    keys.forEach((k) => (open ? openStacks.delete(k) : openStacks.add(k)));
  }
  render();
}

/* ---------------------------------------------------------------- Storage places */
const places = () => (filters.storage ? [filters.storage] : STORAGE);

/** "Freezer|12" for every ingredient row with sealed stacks in the places on screen. */
function storageKeys() {
  const list = store.ingredients.filter(matches);
  return places().flatMap((loc) => list.filter((i) => i.lots.some((l) => l.storage_location === loc)).map((i) => `${loc}|${i.id}`));
}

function renderStorage() {
  const all = store.ingredients;
  const list = all.filter(matches);
  paintFilterNote(list.length, all.length, 'ingredients');
  const keys = storageKeys();
  $('[data-act=toggle-all]', el).textContent = keys.length && keys.every((k) => openStacks.has(k)) ? 'Hide all stacks' : 'Show all stacks';
  const grid = $('[data-grid]', el);
  grid.classList.toggle('single', places().length === 1);
  grid.innerHTML = places().map((loc) => placeCard(loc, list)).join('');
}

function placeCard(loc, list) {
  const rows = [];
  let stackTotal = 0;
  let openedTotal = 0;
  for (const i of list) {
    const lots = i.lots.filter((l) => l.storage_location === loc);
    if (lots.length) {
      stackTotal += lots.length;
      const total = lots.reduce((a, l) => a + l.quantity, 0);
      const dated = lots.filter((l) => l.expiry_date);
      const next = dated.length ? dated.reduce((a, l) => (l.days_left < a.days_left ? l : a)) : null;
      const key = `${loc}|${i.id}`;
      const open = openStacks.has(key);
      rows.push({
        sort: next ? next.days_left : 99999,
        html: `<li class="storage-item${open ? ' is-open' : ''}">
          <button class="storage-row" type="button" data-act="stacks" data-key="${esc(key)}" aria-expanded="${open}"
            data-tip="${open ? 'Hide' : 'Show'} each stack and its expiry date">
            <span class="expand" aria-hidden="true">${icon('right')}</span>
            <span class="storage-main"><span class="item-name">${catDot(i.category_id)}${esc(i.name)}</span>
              <span class="item-sub">${summary(lots, next)}</span></span>
            <span class="storage-qty">${qty(Math.round(total * 100) / 100, i.unit)}</span>
            ${next ? `<span class="pill pill-${urgency(next.days_left, store.soonDays)}">${dueText(next.days_left)}</span>` : '<span></span>'}
          </button>
          ${open ? stackList(i, lots) : ''}
        </li>`,
      });
    }
    for (const u of i.in_use.filter((x) => x.storage_location === loc)) {
      openedTotal++;
      rows.push({
        sort: u.good_until ? u.days_left - 0.5 : 99998,
        html: `<li class="opened">
          <span class="expand-space" aria-hidden="true"></span>
          <div><div class="item-name">${catDot(i.category_id)}${esc(i.name)} <span class="pill pill-open no-dot">Opened</span></div>
            <div class="item-sub">${u.good_until ? `Good until ${fmtDate(u.good_until)}` : 'No good-until date'}, <button class="btn-text btn inline-link" type="button" data-act="use-update" data-id="${i.id}" data-sid="${u.id}">update</button></div></div>
          <span class="storage-qty">${qty(u.quantity_left, i.unit)}</span>
          ${u.good_until ? `<span class="pill pill-${urgency(u.days_left, store.soonDays)}">${dueText(u.days_left)}</span>` : '<span></span>'}
        </li>`,
      });
    }
  }
  rows.sort((a, b) => a.sort - b.sort);
  const key = storageKey(loc);
  const filtered = list.length !== store.ingredients.length;
  return `<section class="card storage-card" aria-label="${loc}">
    <div class="card-head">
      <span class="storage-badge s-${key}" aria-hidden="true">${icon(key)}</span>
      <div class="storage-head-text">
        <div class="storage-title"><h3>${loc}</h3><span class="count-tag neutral">${stackTotal} stack${stackTotal === 1 ? '' : 's'}${openedTotal ? `, ${openedTotal} opened` : ''}</span></div>
        <p>${BLURB[loc]}</p></div>
      <div class="right"><button class="btn btn-text" type="button" data-act="show-place" data-loc="${loc}">View in list</button></div>
    </div>
    ${rows.length ? `<ul class="storage-list">${rows.map((r) => r.html).join('')}</ul>${placeTail(loc)}`
      : `<div class="empty">${icon(key)}<span>${filtered ? 'No match in this storage place.' : `Nothing in the ${loc.toLowerCase()} right now.`}</span></div>`}
  </section>`;
}

/** A closing line on a storage card: what usually lives here but ran out. */
function placeTail(loc) {
  const out = store.ingredients.filter((i) => i.default_storage === loc && i.on_hand <= 0).map((i) => esc(i.name));
  return out.length
    ? `<p class="card-tail">${icon('alert')}<span>Usually kept here, now out of stock: <b>${out.join(', ')}</b></span></p>`
    : '';
}

/** "5 stacks: 1 expired, 1 expiring today, next expires Nov 9" */
function summary(lots, next) {
  const count = (test) => lots.filter((l) => l.expiry_date && test(l.days_left)).length;
  const expired = count((d) => d < 0);
  const today = count((d) => d === 0);
  const flags = [expired && `${expired} expired`, today && `${today} expiring today`].filter(Boolean);
  const upcoming = lots.filter((l) => l.expiry_date && l.days_left >= 0).sort((a, b) => a.days_left - b.days_left)[0];
  let when = ', no expiry date';
  if (upcoming) when = `, next expires ${fmtDate(upcoming.expiry_date)}`;
  else if (next) when = `, expired ${fmtDate(next.expiry_date)}`;
  return `${lots.length} stack${lots.length === 1 ? '' : 's'}${flags.length ? `: <b class="flag">${flags.join(', ')}</b>` : ''}${when}`;
}

/** Every stack of one ingredient in this storage place, soonest expiry first. */
function stackList(i, lots) {
  const sorted = lots.slice().sort((a, b) =>
    (a.expiry_date ? a.days_left : 1e9) - (b.expiry_date ? b.days_left : 1e9) || a.quantity - b.quantity);
  return `<ul class="stack-list" aria-label="Stacks of ${esc(i.name)}">${sorted.map((l) => {
    const u = l.expiry_date ? urgency(l.days_left, store.soonDays) : 'later';
    return `<li class="stack-line ${u}">
      <span class="stack-mark" aria-hidden="true"></span>
      <span class="stack-info"><b>${qty(l.quantity, i.unit)}</b>
        <small>${l.expiry_date ? `${l.days_left < 0 ? 'Expired' : 'Expires'} ${fmtLongDate(l.expiry_date)}` : 'No expiry date'}${l.notes ? `, ${esc(l.notes)}` : ''}</small></span>
      ${l.expiry_date ? `<span class="pill pill-${u}">${dueText(l.days_left)}</span>` : '<span class="pill pill-neutral no-dot">No date</span>'}
      <span class="stack-acts">
        ${l.days_left < 0 ? `<button class="btn btn-text btn-sm danger" type="button" data-act="lot-discard" data-id="${i.id}" data-sid="${l.id}">Discard</button>` : ''}
        <button class="btn btn-text btn-sm" type="button" data-act="lot-edit" data-id="${i.id}" data-sid="${l.id}">Edit</button>
      </span>
    </li>`;
  }).join('')}</ul>`;
}

/* ---------------------------------------------------------------- Categories */
function renderCategories() {
  const q = catQ.trim().toLowerCase();
  const all = store.categories;
  const cats = all.filter((c) => !q || c.name.toLowerCase().includes(q));
  paintFilterNote(cats.length, all.length, 'categories');
  const admin = store.isAdmin();
  const body = $('[data-cats]', el);

  if (!all.length) {
    body.innerHTML = `<tr><td colspan="7"><div class="empty">${icon('tag')}<strong>No categories yet.</strong>
      <span>${admin ? 'Add one to start grouping ingredients.' : 'An admin can add categories here.'}</span>
      ${admin ? `<button class="btn btn-primary btn-sm" type="button" data-act="new-cat">Add the first category</button>` : ''}</div></td></tr>`;
    return;
  }
  if (!cats.length) {
    body.innerHTML = `<tr><td colspan="7"><div class="empty"><strong>No categories match “${esc(catQ)}”.</strong>
      <button class="btn btn-outline btn-sm" type="button" data-act="clear">Clear search</button></div></td></tr>`;
    return;
  }

  const n = (count, tone) => (count ? `<b class="cat-n ${tone}">${count}</b>` : '<span class="cat-n zero">0</span>');
  body.innerHTML = cats.map((c) => {
    const items = store.ingredients.filter((i) => i.category_id === c.id);
    const low = items.filter((i) => i.status === 'low' || i.status === 'out').length;
    const soon = items.filter((i) => i.expiring_soon).length;
    const opened = items.filter((i) => i.in_use_count).length;
    const kept = STORAGE.filter((loc) => items.some((i) =>
      i.lots.some((l) => l.storage_location === loc) || i.in_use.some((u) => u.storage_location === loc)));
    const needs = low || soon;
    return `<tr>
      <td><div class="cat-cell"><span class="flag ${needs ? 'on' : ''}" aria-hidden="true"></span>
        <div><div class="item-name">${catDot(c.id)}${esc(c.name)}</div>
        <div class="item-sub">${!items.length ? 'No ingredients yet' : needs ? 'Needs attention' : 'All in range'}</div></div></div></td>
      <td><span class="kept-in">${kept.length ? kept.map(storageTag).join('') : '<span class="item-sub">Nothing in stock</span>'}</span></td>
      <td class="num">${items.length}</td>
      <td class="num">${n(low, 'red')}</td>
      <td class="num">${n(soon, 'orange')}</td>
      <td class="num">${n(opened, 'plain')}</td>
      <td class="actions row-actions">
        <button class="btn btn-text" type="button" data-act="show-cat" data-id="${c.id}" ${items.length ? '' : 'disabled'}>View in list</button>
        ${admin ? `<button class="btn btn-text" type="button" data-act="edit-cat" data-id="${c.id}" data-tip="Change the name or color">Edit</button>` : ''}
        ${admin && !items.length ? `<button class="btn btn-text danger" type="button" data-act="remove-cat" data-id="${c.id}">Remove</button>` : ''}
      </td>
    </tr>`;
  }).join('');
}

/* The color choice in the category dialog: the color list, plus any color you like. */
function paintSwatches(current, selfId) {
  const usedBy = new Map();
  for (const c of store.categories) {
    if (c.id === selfId) continue;
    const hex = catColor(c.id);
    if (!usedBy.has(hex)) usedBy.set(hex, []);
    usedBy.get(hex).push(c.name);
  }
  const isListed = CATEGORY_COLORS.some((x) => x.hex === current);
  const swatch = (hex, name) => {
    const users = usedBy.get(hex);
    const tip = users ? `${name}, used by ${users.join(', ')}` : name;
    return `<label class="swatch${users ? ' is-used' : ''}" data-tip="${esc(tip)}">
      <input type="radio" name="color" value="${hex}" ${hex === current ? 'checked' : ''} aria-label="${esc(tip)}">
      <span style="--cat:${hex}"></span></label>`;
  };
  $('[data-swatches]', catDlg).innerHTML = CATEGORY_COLORS.map((x) => swatch(x.hex, x.name)).join('') +
    `<label class="swatch custom" data-tip="Any other color">
      <input type="radio" name="color" value="custom" ${isListed ? '' : 'checked'} aria-label="Any other color">
      <span style="--cat:${isListed ? '#ffffff' : current}">${icon('plus')}</span>
      <input type="color" data-custom-color value="${isListed ? '#888888' : current}" tabindex="-1" aria-hidden="true"></label>`;
  previewColor();
}

function chosenColor() {
  const picked = catForm.querySelector('input[name=color]:checked');
  if (!picked) return '';
  return picked.value === 'custom' ? $('[data-custom-color]', catDlg).value.toLowerCase() : picked.value;
}

function previewColor() {
  const hex = chosenColor();
  const name = catForm.name.value.trim() || 'New category';
  $('[data-cat-preview]', catDlg).innerHTML = hex
    ? `<span class="item-sub">Preview:</span><span class="cat-dot" style="--cat:${hex}"></span><b>${esc(name)}</b>`
    : '';
}

function openCategory(c) {
  if (!store.isAdmin()) return;
  catForm.reset();
  clearErrors(catForm);
  catForm.dataset.id = c ? c.id : '';
  $('[data-title]', catDlg).textContent = c ? `Edit ${c.name}` : 'Add category';
  if (c) catForm.name.value = c.name;
  // a new category starts on a color no other category uses
  const used = new Set(store.categories.map((x) => catColor(x.id)));
  const fresh = (CATEGORY_COLORS.find((x) => !used.has(x.hex)) || CATEGORY_COLORS[0]).hex;
  paintSwatches(c ? catColor(c.id) : fresh, c ? c.id : null);
  openDialog(catDlg);
}

async function saveCategory(e) {
  e.preventDefault();
  clearErrors(catForm);
  const id = catForm.dataset.id;
  await withBusy($('[data-submit]', catDlg), async () => {
    try {
      const data = { name: catForm.name.value, color: chosenColor() };
      const res = id ? await api.put(`categories.php?id=${id}`, data) : await api.post('categories.php', data);
      closeDialog(catDlg);
      toast(res.message);
      await store.loadCategories();
      await changed();
    } catch (err) {
      showErrors(catForm, err);
    }
  });
}

async function removeCategory(c) {
  if (!c) return;
  const ok = await confirmAction({ title: `Remove ${c.name}?`, message: 'This category has no ingredients, so nothing else changes.', confirmLabel: 'Remove category', danger: true, seal: 'trash' });
  if (!ok) return;
  try {
    const res = await api.del(`categories.php?id=${c.id}`);
    toast(res.message);
    await store.loadCategories();
    await changed();
  } catch (err) {
    toast(err.message, 'error');
  }
}
