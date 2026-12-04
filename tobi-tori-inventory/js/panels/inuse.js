// In-use stock: opened or partly used ingredients that are still good to use.
// Staff update what's left as they go; the amount comes off the stock when it's used up.
import { api } from '../api.js?v=2.19';
import { store } from '../store.js?v=2.19';
import { openStock, openInUse, usedUp, discardInUse, returnInUse } from '../forms.js?v=2.19';
import { $, esc, qty, fmtDate, fmtWhen, dueText, urgency, panelHead, icon, storageTag, parseYmd, catDot } from '../ui.js?v=2.19';

let el;
let items = [];
let recent = [];

const OUTCOME = { used_up: ['Used up', 'pill-ok'], discarded: ['Discarded', 'pill-low'], returned: ['Returned to storage', 'pill-neutral'] };

export default {
  id: 'inuse',
  crumb: 'In-use stock',
  live: true,

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'inuse',
      icon: 'jar',
      title: 'In-use stock',
      sub: 'Opened ingredients that are still good to use. Update what’s left as you go.',
      actions: `
        <span class="count-tag neutral" data-count></span>
        <button class="btn btn-primary" type="button" data-act="open">${icon('jar')} Open an item</button>`,
    }) + `
      <section class="card">
        <div class="card-head"><h2>Opened and in use</h2><p class="sub">Soonest “good until” first.</p></div>
        <div data-items><p class="loading">Loading opened items…</p></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>Recently finished</h2></div>
        <div class="table-wrap" data-recent></div>
      </section>`;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'open') { openStock(null, 'opened'); return; }
      const item = items.find((i) => i.id === Number(b.dataset.id));
      if (!item) return;
      const ctx = { ...item, ingredient: item.ingredient, unit: item.unit };
      if (b.dataset.act === 'update') openInUse(ctx);
      if (b.dataset.act === 'done') usedUp(ctx);
      if (b.dataset.act === 'discard') discardInUse(ctx);
      if (b.dataset.act === 'return') returnInUse(ctx);
    });
  },

  async show() { await this.refresh(); },

  async refresh() {
    try {
      const res = await api.get('inuse.php');
      items = res.items;
      recent = res.recent;
    } catch (err) {
      $('[data-items]', el).innerHTML = `<div class="empty"><strong>Couldn’t load in-use stock.</strong><span>${esc(err.message)}</span></div>`;
      return;
    }
    render();
  },
};

function render() {
  $('[data-count]', el).textContent = `${items.length} item${items.length === 1 ? '' : 's'} in use`;
  $('[data-items]', el).innerHTML = items.length
    ? `<div class="inuse-grid">${items.map(card).join('')}</div>`
    : `<div class="empty">${icon('jar')}<strong>Nothing is open right now.</strong>
        <span>When staff open a bottle, a pack or start thawing something, log it here so nothing is forgotten.</span>
        <button class="btn btn-primary btn-sm" data-act="open">Open an item</button></div>`;

  const today = parseYmd(store.today);
  $('[data-recent]', el).innerHTML = recent.length ? `<table class="table">
      <thead><tr><th scope="col">Ingredient</th><th scope="col" class="num">Opened</th><th scope="col">Outcome</th><th scope="col">Finished by</th><th scope="col">When</th></tr></thead>
      <tbody>${recent.map((r) => {
        const [label, cls] = OUTCOME[r.status] || [r.status, 'pill-neutral'];
        return `<tr><td><b>${esc(r.ingredient)}</b><div class="item-sub">Kept in ${esc(r.storage_location)}</div></td>
          <td class="num">${qty(r.quantity_opened, r.unit)}</td>
          <td><span class="pill ${cls}">${label}</span></td>
          <td>${esc(r.closed_by || '—')}</td>
          <td style="white-space:nowrap">${r.closed_at ? esc(fmtWhen(r.closed_at, today)) : '—'}</td></tr>`;
      }).join('')}</tbody></table>`
    : `<div class="empty"><span>Finished items show up here.</span></div>`;
}

function card(i) {
  const u = i.good_until ? urgency(i.days_left, store.soonDays) : 'later';
  const pct = i.quantity_opened > 0 ? Math.round((i.quantity_left / i.quantity_opened) * 100) : 0;
  return `<article class="inuse-card ${u}">
    <div class="inuse-top">
      <div><div class="inuse-name">${esc(i.ingredient)}</div><div class="inuse-meta">${catDot(i.category)}${esc(i.category)}</div></div>
      ${i.good_until ? `<span class="pill pill-${u}">${dueText(i.days_left)}</span>` : '<span class="pill pill-neutral no-dot">No date</span>'}
    </div>
    <div>
      <div class="inuse-amount"><b>${qty(i.quantity_left, i.unit)}</b><span>left of ${qty(i.quantity_opened, i.unit)}</span></div>
      <div class="meter ${pct <= 25 ? 'low' : 'ok'}" style="margin-top:.5rem" role="img" aria-label="${pct}% left"><span class="meter-fill" style="width:${pct}%"></span></div>
    </div>
    <dl class="inuse-facts">
      <div><dt>Kept in</dt><dd>${storageTag(i.storage_location)}</dd></div>
      <div><dt>Good until</dt><dd>${i.good_until ? esc(fmtDate(i.good_until)) : 'No date'}</dd></div>
      <div><dt>Opened</dt><dd>${esc(fmtWhen(i.opened_at, parseYmd(store.today)))}${i.opened_by ? `<small>by ${esc(i.opened_by)}</small>` : ''}</dd></div>
    </dl>
    ${i.notes ? `<p class="inuse-meta">${esc(i.notes)}</p>` : ''}
    <div class="inuse-actions">
      <button class="btn btn-outline btn-sm" type="button" data-act="update" data-id="${i.id}">Update left</button>
      <button class="btn btn-ink btn-sm" type="button" data-act="done" data-id="${i.id}">${icon('check')} Used up</button>
    </div>
    <div class="inuse-actions">
      <button class="btn btn-text btn-sm" type="button" data-act="return" data-id="${i.id}">Return to storage</button>
      <button class="btn btn-text danger btn-sm" type="button" data-act="discard" data-id="${i.id}">Discard</button>
    </div>
  </article>`;
}
