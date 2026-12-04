// Overview: headline counts, the usage forecast, what to restock, what expires this week,
// stock health per category and the latest activity.
import { api } from '../api.js?v=2.19';
import { store, go } from '../store.js?v=2.19';
import { openStock, openIngredient } from '../forms.js?v=2.19';
import {
  $, esc, qty, pad2, fmtWhen, dueText, urgency, panelHead, activity, signedQty, icon, parseYmd, storageTag, isToday, catDot,
  useRate, lastsText, fcDate, forecastTip,
} from '../ui.js?v=2.19';

let el;

export default {
  id: 'overview',
  crumb: 'Overview',
  live: true,

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'overview',
      icon: 'overview',
      title: 'Inventory overview',
      sub: 'Keep every ingredient fresh, accounted for, and ready to serve.',
      actions: `
        <button class="btn btn-outline" type="button" data-act="add">${icon('plus')} Add ingredient</button>`,
    }) + `<div data-body class="panel" style="animation:none"><p class="loading">Loading the kitchen…</p></div>`;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const { act, id } = b.dataset;
      if (act === 'stock') openStock(id ? Number(id) : null, b.dataset.type || 'usage');
      if (act === 'add') openIngredient();
      if (act === 'go') go(b.dataset.panel, b.dataset.params ? Object.fromEntries(new URLSearchParams(b.dataset.params)) : null);
    });
  },

  async show() {
    await this.refresh();
  },

  async refresh() {
    try {
      const d = await api.get('overview.php');
      store.stats = d.stats;
      render(d);
    } catch (err) {
      $('[data-body]', el).innerHTML = `<div class="card"><div class="empty"><strong>Couldn’t load the overview.</strong><span>${esc(err.message)}</span></div></div>`;
    }
  },
};

function render(d) {
  const s = d.stats;
  const n = (v) => String(v);
  const dueCount = s.expired + s.expiring_soon;

  const tiles = `
    <div class="tiles">
      <button class="tile tile-total" type="button" data-act="go" data-panel="ingredients">
        <span class="tile-top"><span class="tile-label">Ingredients tracked</span><span class="tile-mon" aria-hidden="true">${icon('bowl')}</span></span>
        <span><span class="tile-num">${n(s.tracked)}</span><span class="tile-sub" style="display:block">Across ${s.categories} ${s.categories === 1 ? 'category' : 'categories'}</span></span>
      </button>
      <button class="tile tile-low" type="button" data-act="go" data-panel="ingredients" data-params="status=low">
        <span class="tile-top"><span class="tile-label">Running low</span><span class="tile-mon" aria-hidden="true">${icon('alert')}</span></span>
        <span><span class="tile-num">${n(s.low)}</span><span class="tile-sub" style="display:block">${s.out ? `${s.out} out of stock` : 'At or below reorder point'}</span></span>
      </button>
      <button class="tile tile-expiring" type="button" data-act="go" data-panel="expiry">
        <span class="tile-top"><span class="tile-label">Expiring soon</span><span class="tile-mon" aria-hidden="true">${icon('calendar')}</span></span>
        <span><span class="tile-num">${n(dueCount)}</span><span class="tile-sub" style="display:block">${s.expired ? `${s.expired} expired, ${s.expiring_soon} due within ${d.soon_days} days` : `Due within ${d.soon_days} days`}</span></span>
      </button>
      <button class="tile tile-inuse" type="button" data-act="go" data-panel="inuse">
        <span class="tile-top"><span class="tile-label">In use now</span><span class="tile-mon" aria-hidden="true">${icon('jar')}</span></span>
        <span><span class="tile-num">${n(s.in_use)}</span><span class="tile-sub" style="display:block">Opened items still good to use</span></span>
      </button>
    </div>`;

  const restock = d.restock.length
    ? `<ul class="restock-list">${d.restock.map(restockRow).join('')}</ul>
       <p class="card-tail">${icon('check')}<span>All other ingredients are above their reorder point.</span><a href="#ingredients?status=low">Open the low stock list</a></p>`
    : `<div class="empty">${icon('check')}<strong>Nothing to restock.</strong><span>Every ingredient is above its reorder point.</span></div>`;

  const today = parseYmd(d.today);
  const expiring = d.expiring.length
    ? `<ul class="due-list">${d.expiring.map((r) => dueRow(r, d.soon_days)).join('')}</ul>
       <p class="card-tail">${icon('calendar')}<span>Items due later are on the calendar.</span><a href="#expiry">Open calendar</a></p>`
    : `<div class="empty">${icon('check')}<strong>Nothing expires this week.</strong><span>Batches with a use-by date show up here ${d.soon_days} days ahead.</span></div>`;

  const max = Math.max(1, ...d.by_category.map((c) => c.total));
  const health = d.by_category.length ? `
    <div class="health">
      <div class="legend" aria-hidden="true">
        <span><i style="background:var(--tokusa)"></i>In range</span>
        <span><i style="background:var(--shu)"></i>Low or out</span>
        <span><i style="background:var(--ai)"></i>Overstock</span>
      </div>
      ${d.by_category.map((c) => `
        <div class="health-row">
          <span class="health-name">${catDot(c.category)}<span>${esc(c.category)}</span></span>
          <span class="stack" style="width:${(c.total / max) * 100}%" role="img" aria-label="${esc(c.category)}: ${c.ok} in range, ${c.low} low, ${c.over} overstock">
            ${seg('ok', c.ok, c.total, `${esc(c.category)}<br><strong>${c.ok}</strong> in range`)}
            ${seg('low', c.low, c.total, `${esc(c.category)}<br><strong>${c.low}</strong> low or out of stock`)}
            ${seg('over', c.over, c.total, `${esc(c.category)}<br><strong>${c.over}</strong> overstock`)}
          </span>
          <span class="health-count">${c.total} item${c.total === 1 ? '' : 's'}</span>
        </div>`).join('')}
    </div>` : `<div class="empty"><strong>No ingredients yet.</strong><button class="btn btn-primary btn-sm" data-act="add">Add the first ingredient</button></div>`;

  const feed = d.activity.length
    ? `<ul class="feed">${d.activity.map((a) => feedRow(a, today)).join('')}</ul>`
    : `<div class="empty"><strong>No activity yet.</strong><span>Entries appear here as the team logs stock.</span></div>`;

  const storage = `<div class="store-sum">${d.by_storage.map((b) => `
      <a href="#ingredients?view=storage&amp;storage=${encodeURIComponent(b.location)}">${storageTag(b.location)}<b>${b.ingredients}</b>
        <small>${b.ingredients === 1 ? 'ingredient' : 'ingredients'} in ${b.stacks} stack${b.stacks === 1 ? '' : 's'}${b.opened ? `, ${b.opened} opened` : ''}</small></a>`).join('')}</div>`;

  $('[data-body]', el).innerHTML = `
    ${tiles}
    ${forecastCard(d.forecast)}
    <section class="card">
      <div class="card-head"><h2>Storage places</h2><div class="right"><button class="btn-text btn" data-act="go" data-panel="ingredients" data-params="view=storage">View storage places</button></div></div>
      ${storage}
    </section>
    <div class="ov-grid">
      <section class="card">
        <div class="card-head"><h2>Needs restocking</h2><div class="right"><span class="count-tag ${d.restock.length ? '' : 'neutral'}">${s.low} at or below reorder point</span>
          ${d.restock.length ? `<a class="btn btn-outline btn-sm" href="#supplier">${icon('mail')} Notify supplier</a>` : ''}</div></div>
        ${restock}
      </section>
      <section class="card">
        <div class="card-head"><h2>Expiring within ${d.soon_days} days</h2><div class="right"><button class="btn-text btn" data-act="go" data-panel="expiry">Open calendar</button></div></div>
        ${expiring}
      </section>
      <section class="card">
        <div class="card-head"><h2>Stock health by category</h2></div>
        ${health}
      </section>
      <section class="card">
        <div class="card-head"><h2>Recent activity</h2><div class="right"><button class="btn-text btn" data-act="go" data-panel="reports">Full history</button></div></div>
        ${feed}
      </section>
    </div>`;
}

function seg(kind, count, total, tip) {
  if (!count) return '';
  return `<span class="s-${kind}" style="flex:${count / total}" data-tip="${esc(tip)}"></span>`;
}

function meter(i) {
  const scale = Math.max(i.target_stock, i.on_hand, i.reorder_point, 0.01);
  const fill = Math.min(100, (i.on_hand / scale) * 100);
  const mark = Math.min(100, (i.reorder_point / scale) * 100);
  return `<div class="meter ${i.status}" role="img" aria-label="${qty(i.on_hand, i.unit)} on hand, reorder at ${qty(i.reorder_point, i.unit)}">
      <span class="meter-fill" style="width:${fill}%"></span>
      <span class="meter-mark" style="left:calc(${mark}% - 1px)" data-tip="Reorder point: <strong>${qty(i.reorder_point, i.unit)}</strong>"></span>
    </div>`;
}

/* ---------------------------------------------------------------- usage forecast */
function forecastCard(fc) {
  const days = fc.plan_days;
  let body;
  if (!fc.forecast) {
    body = `<div class="empty fc-empty">${icon('forecast')}<strong>Still learning.</strong>
      <span>Forecasts start once ingredients have a few days of logged usage. Keep logging what the kitchen uses.</span></div>`;
  } else if (!fc.soon.length) {
    body = `<div class="empty fc-empty">${icon('check')}<strong>Nothing should run low in the next ${days} days.</strong>
      <span>Forecasting ${fc.forecast} ingredient${fc.forecast === 1 ? '' : 's'} from recent usage.</span></div>`;
  } else {
    body = `<div class="table-wrap"><table class="table fc-table">
        <thead><tr>
          <th scope="col">Ingredient</th>
          <th scope="col">Stock now</th>
          <th scope="col">Uses</th>
          <th scope="col">Gets low</th>
          <th scope="col">Runs out</th>
          <th scope="col" class="actions"><span class="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>${fc.soon.map(fcRow).join('')}</tbody>
      </table></div>
      ${fc.soon_count > fc.soon.length ? `<p class="fc-more"><a class="btn btn-text" href="#ingredients?status=soon">See all ${fc.soon_count} ingredients</a></p>` : ''}`;
  }
  const learning = fc.learning ? ` ${fc.learning} new ingredient${fc.learning === 1 ? ' is' : 's are'} still being learned.` : '';
  return `<section class="card fc-card" aria-labelledby="h-forecast">
    <div class="card-head">
      <h2 id="h-forecast"><span class="fc-mark" aria-hidden="true">${icon('forecast')}</span>Usage forecast</h2>
      <div class="right">${fc.soon_count ? `<span class="count-tag soon">${fc.soon_count} will run low within ${days} days</span>
        <a class="btn btn-outline btn-sm" href="#supplier">${icon('mail')} Order ahead</a>` : ''}</div>
      <p class="sub">Based on the last ${fc.history_days} days of use. Warns before stock reaches its reorder point.${learning}</p>
    </div>
    ${body}
  </section>`;
}

function fcRow(i) {
  const f = i.forecast;
  return `<tr>
    <td><div class="item-name">${catDot(i.category)}${esc(i.name)}</div><div class="item-sub">${esc(i.category)}</div></td>
    <td class="nowrap" data-label="Stock now">${qty(i.on_hand, i.unit)}<div class="item-sub">reorder at ${qty(i.reorder_point, i.unit)}</div></td>
    <td class="nowrap" data-label="Uses"><span tabindex="0" data-tip="${esc(forecastTip(f, i.unit, store.forecastDays))}">${useRate(f, i.unit)}</span></td>
    <td class="nowrap" data-label="Gets low"><b class="fc-when">${f.low_in < 1 ? 'Within a day' : `In ${lastsText(f.low_in)}`}</b><div class="item-sub">${f.low_in < 1 ? 'order now' : fcDate(f.low_on)}</div></td>
    <td class="nowrap" data-label="Runs out">${f.days_left < 1 ? 'Today' : `Around ${fcDate(f.runs_out)}`}<div class="item-sub">lasts ${lastsText(f.days_left)}</div></td>
    <td class="actions"><button class="btn btn-outline btn-sm" type="button" data-act="stock" data-type="restock" data-id="${i.id}">Restock</button></td>
  </tr>`;
}

function restockRow(i) {
  const f = i.forecast;
  const lasts = f && f.state === 'ok' && i.on_hand > 0 ? ` · lasts ${lastsText(f.days_left)}` : '';
  return `<li>
    <div><div class="item-name">${catDot(i.category)}${esc(i.name)}</div><div class="item-sub">${esc(i.category)}${lasts}</div></div>
    <div class="meter-block">${meter(i)}<div class="meter-caption"><span>${qty(i.on_hand, i.unit)} left</span><span>target ${qty(i.target_stock, i.unit)}</span></div></div>
    <button class="btn btn-outline btn-sm" type="button" data-act="stock" data-type="restock" data-id="${i.id}">Restock</button>
  </li>`;
}

function dueRow(r, soonDays) {
  const u = urgency(r.days_left, soonDays);
  const d = parseYmd(r.expiry_date);
  return `<li>
    ${isToday(r.expiry_date)
      ? `<span class="date-stamp ${u}"><small>Due</small><b class="word">Today</b></span>`
      : `<span class="date-stamp ${u}"><small>${d.toLocaleDateString('en-US', { month: 'short' })}</small><b>${d.getDate()}</b></span>`}
    <div><div class="item-name">${catDot(r.category, r.category)}${esc(r.ingredient)}${r.kind === 'in_use' ? ' <span class="pill pill-open no-dot">Opened</span>' : ''}</div><div class="item-sub">${qty(r.quantity, r.unit)}, ${esc(r.storage_location)}</div></div>
    <span class="pill pill-${u}">${dueText(r.days_left)}</span>
  </li>`;
}

function feedRow(a, today) {
  const info = activity(a.action);
  const moved = a.action === 'opened' || a.action === 'returned';
  const qtyHtml = a.quantity_change !== null && a.quantity_change !== 0
    ? (moved ? `<span class="feed-qty">${qty(Math.abs(a.quantity_change), a.unit)}</span>`
             : `<span class="feed-qty ${a.quantity_change < 0 ? 'change-neg' : 'change-pos'}">${signedQty(a.quantity_change, a.unit)}</span>`)
    : '<span></span>';
  const who = a.recorded_by || 'Removed user';
  return `<li>
    <span class="feed-mark m-${info.kind}" aria-hidden="true">${icon(info.icon)}</span>
    <div class="feed-text"><b>${info.label}</b>${a.ingredient_name ? ` ${esc(a.ingredient_name)}` : ''}
      <small>${esc(who)}, ${esc(fmtWhen(a.created_at, today))}${a.details ? `. ${esc(a.details)}` : ''}</small></div>
    ${qtyHtml}
  </li>`;
}

