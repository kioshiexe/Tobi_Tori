// Reports & records: inventory summary, daily activity chart, most-used ingredients,
// and the full usage history with filters, paging and CSV export.
import { api, apiUrl } from '../api.js?v=2.19';
import { store, ingDot } from '../store.js?v=2.19';
import { openRecord, deleteRecord } from '../forms.js?v=2.19';
import {
  $, $$, esc, qty, pad2, fmtDate, fmtWhen, fmtTime, parseYmd, parseDateTime, panelHead, activity, signedQty, icon, openDialog, isToday,
  foldable, fadeIn, catDot,
} from '../ui.js?v=2.19';

let el;
let days = 30;
const savedPerPage = (() => { try { return Number(localStorage.getItem('stockwise.perPage')); } catch { return 0; } })();
const hist = { q: '', type: '', user_id: '', date: '', page: 1, per_page: [10, 25, 50, 100].includes(savedPerPage) ? savedPerPage : 10 };
let searchTimer;
let historyRows = [];
let dayRows = [];
let openDay = null;
const dayDlg = document.getElementById('dlg-activity');

const SERIES = [
  { key: 'used', label: 'Used', color: 'var(--series-used)' },
  { key: 'restocked', label: 'Restocked', color: 'var(--series-restock)' },
  { key: 'wasted', label: 'Wasted', color: 'var(--series-waste)' },
];

export default {
  id: 'reports',
  crumb: 'Reports & records',

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'reports',
      icon: 'chart',
      title: 'Reports & records',
      sub: 'Stock levels by category, daily kitchen activity and the full usage history.',
      actions: `
        <a class="btn btn-outline" href="${apiUrl('reports.php?view=export-inventory')}" download>${icon('download')} Inventory CSV</a>
        <button class="btn btn-outline" type="button" data-act="print">${icon('print')} Print</button>`,
    }) + `
      <section class="card" data-fold="rep-report">
        <div class="card-head"><h2>Inventory report</h2>
          <div class="right"><span class="count-tag" data-updated hidden></span></div>
          <p class="sub">Stock against reorder points and target levels, as of now.</p></div>
        <div data-summary><p class="loading">Loading the report…</p></div>
      </section>
      <div class="rep-grid">
        <section class="card" data-fold="rep-daily">
          <div class="card-head">
            <h2>Daily stock activity</h2>
            <div class="right seg-days" role="group" aria-label="Period">
              <button type="button" data-days="7">7 days</button>
              <button type="button" data-days="30">30 days</button>
              <button type="button" data-days="90">90 days</button>
            </div>
            <p class="sub">Entries logged each day, by type. Click a day to see its entries.</p>
          </div>
          <div class="chart-wrap" data-chart></div>
        </section>
        <section class="card" data-fold="rep-top">
          <div class="card-head"><h2>Most active ingredients</h2><p class="sub" data-top-sub></p></div>
          <div class="table-wrap" data-top></div>
          <div class="card-foot" data-top-foot hidden><span class="item-sub" data-top-count></span>
            <button class="btn btn-outline btn-sm" type="button" data-act="top-all" style="margin-left:auto"></button></div>
        </section>
      </div>
      <section class="card" data-fold="rep-history">
        <div class="card-head">
          <div><h2>Usage history</h2></div>
          <div class="right"><span class="count-tag" data-month-count></span></div>
          <p class="sub" data-history-sub>Every stock change and edit, newest first.</p>
        </div>
        <div class="toolbar" role="search">
          <label class="search grow"><span class="sr-only">Search history</span>${icon('search')}
            <input class="input" type="search" placeholder="Search ingredient, note or person" data-h="q"></label>
          <label><span class="sr-only">Activity type</span>
            <select class="select" data-h="type">
              <option value="">All activity</option>
              <option value="usage">Usage and waste</option>
              <option value="restock">Restocks and count corrections</option>
              <option value="in_use">Opened items</option>
              <option value="ingredients">Ingredient and stack changes</option>
              <option value="accounts">Accounts</option>
            </select></label>
          <label><span class="sr-only">Recorded by</span>
            <select class="select" data-h="user_id" data-people>
              <option value="">Anyone</option>
            </select></label>
          <label class="date-filter"><span class="sr-only">Date</span>
            <input class="input" type="date" data-h="date" aria-label="Date" data-tip="Show one day only"></label>
          <a class="btn btn-outline" data-export download>${icon('download')} Export CSV</a>
        </div>
        <div class="table-wrap">
          <table class="table hist-table">
            <colgroup><col class="c-type"><col><col class="c-change"><col class="c-by"><col class="c-when"><col class="c-acts" data-admin-col></colgroup>
            <thead><tr>
              <th scope="col">Activity</th><th scope="col">Ingredient</th><th scope="col" class="num">Quantity change</th>
              <th scope="col">Recorded by</th><th scope="col">Date &amp; time</th>
              <th scope="col" class="actions" data-admin-col><span class="sr-only">Actions</span></th>
            </tr></thead>
            <tbody data-history><tr><td colspan="6" class="loading">Loading history…</td></tr></tbody>
          </table>
        </div>
        <div class="card-foot"><span class="item-sub" data-range></span>
          <label class="per-page"><span>Rows per page</span>
            <select class="select" data-per-page aria-label="Rows per page">
              <option value="10">10</option><option value="25">25</option><option value="50">50</option><option value="100">100</option>
            </select></label>
          <div class="pager">
            <button class="btn btn-outline btn-sm" type="button" data-page="prev">Newer</button>
            <span data-page-label></span>
            <button class="btn btn-outline btn-sm" type="button" data-page="next">Older</button>
          </div>
        </div>
      </section>`;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act], [data-days], [data-page], [data-day-open]');
      if (b?.dataset.act === 'edit-record' || b?.dataset.act === 'delete-record') {
        const rec = historyRows.find((r) => r.id === Number(b.dataset.id));
        if (rec) (b.dataset.act === 'edit-record' ? openRecord : deleteRecord)(rec);
        return;
      }
      const col = e.target.closest('[data-day-open]');
      if (col) { showActivityDay(col.dataset.dayOpen); return; }
      if (!b) return;
      if (b.dataset.act === 'print') window.print();
      if (b.dataset.act === 'top-all') { topAll = !topAll; renderTop(); fadeIn($('[data-top]', el)); }
      if (b.dataset.days) { days = Number(b.dataset.days); loadSummary(); }
      if (b.dataset.page) {
        hist.page += b.dataset.page === 'next' ? 1 : -1;
        loadHistory();
      }
    });
    el.addEventListener('change', (e) => {
      if (!e.target.matches('[data-per-page]')) return;
      hist.per_page = Number(e.target.value);
      hist.page = 1;
      try { localStorage.setItem('stockwise.perPage', String(hist.per_page)); } catch { /* private mode */ }
      loadHistory();
    });
    $('[data-per-page]', el).value = String(hist.per_page);
    foldable(el);
    $('[data-fold=rep-daily]', el).addEventListener('unfold', () => chartDaily && requestAnimationFrame(() => drawChart(chartDaily)));
    el.addEventListener('input', (e) => {
      const k = e.target.dataset.h;
      if (!k) return;
      hist[k] = e.target.value;
      hist.page = 1;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadHistory, k === 'q' ? 280 : 0);
    });
  },

  async show(params = {}) {
    if (params.type !== undefined) { hist.type = params.type; $('[data-h=type]', el).value = params.type; }
    if (!store.ingredients.length) await store.loadIngredients().catch(() => {});   // for the category colors
    loadPeople();
    await this.refresh();
  },

  async refresh() {
    await Promise.all([loadSummary(), loadHistory(), openDay && dayDlg.open ? loadActivityDay(openDay) : null]);
  },
};

/* ---------------------------------------------------------------- summary */
async function loadSummary() {
  el.querySelectorAll('[data-days]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days)));
  let d;
  try {
    d = await api.get(`reports.php?view=summary&days=${days}`);
  } catch (err) {
    $('[data-summary]', el).innerHTML = `<div class="empty"><strong>Couldn’t load the report.</strong><span>${esc(err.message)}</span></div>`;
    return;
  }
  const k = d.kpi;
  const n = (v) => v;
  const generated = new Date(d.generated_at);

  const rows = d.by_category.map((c) => `<tr>
      <td><b>${catDot(c.category)}${esc(c.category)}</b></td>
      <td class="num">${c.tracked}</td><td class="num">${c.available}</td>
      <td class="num">${c.low ? `<b class="change-neg">${c.low}</b>` : 0}</td>
      <td class="num">${c.overstock}</td><td class="num">${c.expiring}</td></tr>`).join('');
  const sum = (key) => d.by_category.reduce((a, c) => a + c[key], 0);

  const updated = $('[data-updated]', el);
  updated.textContent = `Updated ${generated.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  updated.hidden = false;
  $('[data-summary]', el).innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Ingredients tracked</div><div class="kpi-num">${n(k.tracked)}</div><div class="kpi-sub">Across ${k.categories} categories</div></div>
      <div class="kpi k-low"><div class="kpi-label">Below reorder point</div><div class="kpi-num">${n(k.below_reorder)}</div><div class="kpi-sub">${k.out_of_stock ? `${k.out_of_stock} out of stock` : 'Restock recommended'}</div></div>
      <div class="kpi k-over"><div class="kpi-label">Above target stock</div><div class="kpi-num">${n(k.above_target)}</div><div class="kpi-sub">Review purchasing levels</div></div>
      <div class="kpi k-ok"><div class="kpi-label">In range</div><div class="kpi-num">${n(k.in_range)}</div><div class="kpi-sub">Within stock targets</div></div>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th scope="col">Category</th><th scope="col" class="num">Tracked</th><th scope="col" class="num">In range</th>
        <th scope="col" class="num">Low stock</th><th scope="col" class="num">Overstock</th><th scope="col" class="num">Expiring in 7 days</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6"><div class="empty">No ingredients yet.</div></td></tr>'}</tbody>
      <tfoot><tr><td>Total</td><td class="num">${sum('tracked')}</td><td class="num">${sum('available')}</td><td class="num">${sum('low')}</td><td class="num">${sum('overstock')}</td><td class="num">${sum('expiring')}</td></tr></tfoot>
    </table></div>`;

  $('[data-chart]', el).innerHTML = chart(d.daily);
  drawChart(d.daily);
  $('[data-month-count]', el).textContent = `${d.records_this_month} records this month`;

  $('[data-top-sub]', el).textContent = `Ingredients with the most entries in the last ${d.days} days.`;
  topRows = d.top_consumption;
  renderTop();
}

/* Most active ingredients: the top 5, with a button to see all of them. */
let topRows = [];
let topAll = false;
const TOP_SHORT = 5;
function renderTop() {
  const list = topAll ? topRows : topRows.slice(0, TOP_SHORT);
  const foot = $('[data-top-foot]', el);
  foot.hidden = topRows.length <= TOP_SHORT;
  $('[data-top-count]', el).textContent = `Showing ${list.length} of ${topRows.length}`;
  $('[data-act=top-all]', el).textContent = topAll ? 'Show top 5' : `Show all ${topRows.length}`;
  $('[data-top]', el).innerHTML = topRows.length ? `<table class="table">
      <thead><tr><th scope="col">Ingredient</th><th scope="col" class="num">Used</th><th scope="col" class="num">Wasted</th><th scope="col" class="num">Restocked</th></tr></thead>
      <tbody>${list.map((t) => `<tr><td><b>${ingDot(t.name)}${esc(t.name)}</b><div class="item-sub">${t.entries} entries, ${qty(t.on_hand, t.unit)} on hand</div></td>
        <td class="num">${qty(t.used, t.unit)}</td><td class="num">${t.wasted ? `<span class="change-neg">${qty(t.wasted, t.unit)}</span>` : '—'}</td>
        <td class="num">${t.restocked ? qty(t.restocked, t.unit) : '—'}</td></tr>`).join('')}</tbody></table>`
    : `<div class="empty"><strong>No usage logged in this period.</strong><span>Log stock from Ingredient tracking to see it here.</span></div>`;
}

/* ---------------------------------------------------------------- chart (stacked columns, SVG) */
function niceMax(v) {
  // Four gridline steps, each a whole "nice" number (1, 2, 5 × 10ⁿ).
  const raw = Math.max(1, v / 4);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return step * 4;
}

/* The columns are drawn at the real size of their box (1 unit = 1 pixel), so the chart grows
   to fill its card when the card next to it is taller, with no empty gap under it. */
let chartDaily = null;
let chartFrame = 0;
const chartSizer = 'ResizeObserver' in window
  ? new ResizeObserver(() => { cancelAnimationFrame(chartFrame); chartFrame = requestAnimationFrame(() => chartDaily && drawChart(chartDaily)); })
  : null;

function drawChart(daily) {
  chartDaily = daily;
  const box = $('[data-chart-box]', el);
  if (!box) return;
  const W = Math.max(280, Math.round(box.clientWidth));
  const H = Math.max(200, Math.round(box.clientHeight));
  box.innerHTML = columns(daily, W, H);
  chartSizer?.disconnect();
  chartSizer?.observe(box);
}

function chart(daily) {
  const legend = `<div class="chart-legend">${SERIES.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('')}</div>`;
  const table = `<details class="chart-table"><summary>Show as table</summary>
    <div class="table-wrap"><table class="table"><thead><tr><th>Date</th>${SERIES.map((s) => `<th class="num">${s.label}</th>`).join('')}<th><span class="sr-only">Entries</span></th></tr></thead>
    <tbody>${daily.slice().reverse().map((d) => `<tr><td>${fmtDate(d.day)}</td>${SERIES.map((s) => `<td class="num">${d[s.key]}</td>`).join('')}
      <td class="actions"><button class="btn btn-text" type="button" data-day-open="${d.day}">View</button></td></tr>`).join('')}</tbody></table></div></details>`;
  return `${legend}<div class="chart" data-chart-box></div>${table}`;
}

function columns(daily, W, H) {
  const L = 34, R = 8, T = 10, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const totals = daily.map((d) => d.used + d.restocked + d.wasted);
  const max = niceMax(Math.max(...totals, 1));
  const y = (v) => T + ih - (v / max) * ih;
  const slot = iw / daily.length;
  const bw = Math.max(3, Math.min(26, slot * 0.64));
  const every = daily.length <= 7 ? 1 : daily.length <= 30 ? 5 : 15;
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max];  // always whole numbers

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Stacked columns of entries per day for the last ${daily.length} days">`;
  svg += `<g class="grid">${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>`;
  svg += `<g class="axis">${ticks.map((t) => `<text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}</g>`;
  svg += '<g class="axis">';
  daily.forEach((d, i) => {
    const fromEnd = daily.length - 1 - i;
    if (fromEnd % every === 0) {
      svg += `<text x="${L + slot * i + slot / 2}" y="${H - 8}" text-anchor="middle">${fmtDate(d.day)}</text>`;
    }
  });
  svg += '</g>';

  daily.forEach((d, i) => {
    const x = L + slot * i + (slot - bw) / 2;
    let base = 0;
    let rects = '';
    const parts = SERIES.filter((s) => d[s.key] > 0);
    parts.forEach((s, idx) => {
      const v = d[s.key];
      const y0 = y(base);
      const y1 = y(base + v);
      const h = Math.max(1, y0 - y1 - (idx > 0 ? 2 : 0));   // 2px surface gap above the segment below
      rects += `<rect x="${x}" y="${y1}" width="${bw}" height="${h}" rx="${idx === parts.length - 1 ? 2 : 0}" fill="${s.color}"/>`;
      base += v;
    });
    const tip = `<strong>${esc(isToday(d.day) ? 'Today' : parseYmd(d.day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }))}</strong><br>` +
      SERIES.map((s) => `${s.label}: <strong>${d[s.key]}</strong>`).join('<br>');
    svg += `<g class="col" data-day-open="${d.day}" data-tip="${esc(tip + '<br><em>Click to see and edit</em>')}"><rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}"/>${rects}</g>`;
  });
  svg += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line-strong)"/>`;
  svg += '</svg>';
  return svg;
}

/* ---------------------------------------------------------------- history */
/** Fill the "Recorded by" filter with everyone who has an account. */
async function loadPeople() {
  const sel = $('[data-people]', el);
  try {
    const { people } = await api.get('reports.php?view=people');
    sel.innerHTML = '<option value="">Anyone</option>' +
      people.map((p) => `<option value="${p.id}">${esc(p.full_name)}</option>`).join('');
    sel.value = hist.user_id;
    if (sel.value !== hist.user_id) { sel.value = ''; hist.user_id = ''; }
  } catch { /* the filter just stays at "Anyone" */ }
}

function historyQuery(extra = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...hist, ...extra })) if (v !== '' && v !== null) p.set(k, v);
  return p.toString();
}

let histSeq = 0;
async function loadHistory() {
  const seq = ++histSeq;       // if filters change quickly, only the newest answer is shown
  const body = $('[data-history]', el);
  $('[data-export]', el).href = apiUrl(`reports.php?view=export-history&${historyQuery({ page: '' })}`);
  let d;
  try {
    d = await api.get(`reports.php?view=history&${historyQuery()}`);
  } catch (err) {
    if (seq !== histSeq) return;
    body.innerHTML = `<tr><td colspan="6"><div class="empty"><strong>Couldn’t load the history.</strong><span>${esc(err.message)}</span></div></td></tr>`;
    return;
  }
  if (seq !== histSeq) return;
  hist.page = d.page;
  historyRows = d.records;
  const admin = store.isAdmin();
  $$('[data-admin-col]', el).forEach((n) => { n.hidden = !admin; });
  $('[data-history-sub]', el).textContent = admin
    ? 'Every stock change and edit, newest first. Editing or deleting a stock record also corrects the stock it changed.'
    : 'Every stock change and edit, newest first.';
  const today = parseYmd(store.today);
  body.innerHTML = d.records.length ? d.records.map((r) => {
    const info = activity(r.action);
    let change = '<span class="item-sub">—</span>';
    if (r.quantity_change !== null) {
      change = r.is_transfer
        ? `<b>${qty(Math.abs(r.quantity_change), r.unit)}</b><div class="item-sub">moved</div>`
        : `<b class="${r.quantity_change < 0 ? 'change-neg' : 'change-pos'}">${signedQty(r.quantity_change, r.unit)}</b>`;
    }
    return `<tr>
      <td><span class="activity-tag t-${info.kind}">${esc(info.label)}</span>${r.edited_at ? `<span class="edited-tag" data-tip="${esc(`Edited by ${r.edited_by || 'a removed user'}, ${fmtWhen(r.edited_at, today)}`)}">Edited</span>` : ''}</td>
      <td>${r.ingredient_name ? `<b>${ingDot(Number(r.ingredient_id) || r.ingredient_name)}${esc(r.ingredient_name)}</b>` : '<span class="item-sub">—</span>'}${r.details ? `<div class="item-sub">${esc(r.details)}</div>` : ''}</td>
      <td class="num">${change}</td>
      <td>${esc(r.recorded_by || 'Removed user')}</td>
      <td style="white-space:nowrap">${esc(fmtWhen(r.created_at, today))}</td>
      ${admin ? `<td class="actions row-actions"><button class="btn btn-text" type="button" data-act="edit-record" data-id="${r.id}">Edit</button><button class="btn btn-text danger" type="button" data-act="delete-record" data-id="${r.id}">Delete</button></td>` : ''}</tr>`;
  }).join('') : `<tr><td colspan="6"><div class="empty"><strong>No records match these filters.</strong><span>Try another day, person or activity type.</span></div></td></tr>`;

  const from = d.total ? (d.page - 1) * d.per_page + 1 : 0;
  const to = Math.min(d.total, d.page * d.per_page);
  $('[data-range]', el).textContent = `Showing ${from}–${to} of ${d.total.toLocaleString('en-US')}`;
  $('[data-page-label]', el).textContent = `Page ${d.page} of ${d.pages}`;
  $('[data-page=prev]', el).disabled = d.page <= 1;
  $('[data-page=next]', el).disabled = d.page >= d.pages;
}

/* ---------------------------------------------------------------- one day of activity (click a chart column) */
async function showActivityDay(day) {
  openDay = day;
  $('[data-activity-title]', dayDlg).textContent = `Stock activity, ${isToday(day) ? 'Today' : parseYmd(day).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`;
  $('[data-activity-sub]', dayDlg).textContent = 'Loading entries…';
  $('[data-activity-body]', dayDlg).innerHTML = '';
  openDialog(dayDlg);
  await loadActivityDay(day);
}

async function loadActivityDay(day) {
  const box = $('[data-activity-body]', dayDlg);
  let d;
  try {
    d = await api.get(`reports.php?view=history&type=stock&from=${day}&to=${day}&per_page=200`);
  } catch (err) {
    box.innerHTML = `<div class="empty"><strong>Couldn’t load this day.</strong><span>${esc(err.message)}</span></div>`;
    return;
  }
  dayRows = d.records;
  const admin = store.isAdmin();
  const count = (t) => dayRows.filter((r) => r.action === t).length;
  $('[data-activity-sub]', dayDlg).textContent = dayRows.length
    ? `${count('usage')} used, ${count('restock')} restocked, ${count('waste')} wasted${count('adjustment') ? `, ${count('adjustment')} count corrections` : ''}.${admin ? ' Editing an entry corrects the stock it changed.' : ''}`
    : 'No stock entries on this day.';
  box.innerHTML = dayRows.length ? `<div class="table-wrap"><table class="table">
      <thead><tr><th scope="col">Time</th><th scope="col">Activity</th><th scope="col">Ingredient</th><th scope="col" class="num">Change</th><th scope="col">By</th>${admin ? '<th scope="col" class="actions"><span class="sr-only">Actions</span></th>' : ''}</tr></thead>
      <tbody>${dayRows.map((r) => {
        const info = activity(r.action);
        return `<tr>
          <td style="white-space:nowrap">${esc(fmtTime(parseDateTime(r.created_at)))}</td>
          <td><span class="activity-tag t-${info.kind}">${esc(info.label)}</span>${r.edited_at ? '<span class="edited-tag">Edited</span>' : ''}</td>
          <td><b>${esc(r.ingredient_name || '—')}</b>${r.details ? `<div class="item-sub">${esc(r.details)}</div>` : ''}</td>
          <td class="num"><b class="${r.quantity_change < 0 ? 'change-neg' : 'change-pos'}">${signedQty(r.quantity_change, r.unit)}</b></td>
          <td>${esc(r.recorded_by || 'Removed user')}</td>
          ${admin ? `<td class="actions"><button class="btn btn-text" type="button" data-day-edit="${r.id}">Edit</button><button class="btn btn-text danger" type="button" data-day-delete="${r.id}">Delete</button></td>` : ''}
        </tr>`;
      }).join('')}</tbody></table></div>`
    : `<div class="empty">${icon('chart')}<span>Nothing was used, restocked or wasted on this day.</span></div>`;
}

dayDlg.addEventListener('click', (e) => {
  const edit = e.target.closest('[data-day-edit]');
  const del = e.target.closest('[data-day-delete]');
  const rec = dayRows.find((r) => r.id === Number((edit || del)?.dataset.dayEdit || (edit || del)?.dataset.dayDelete));
  if (!rec) return;
  if (edit) openRecord(rec);
  if (del) deleteRecord(rec);
});
dayDlg.addEventListener('close', () => { openDay = null; });
