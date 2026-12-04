// Expiration tracking: a live month calendar with every stack on its expiry date and every
// opened item on its "good until" date, plus a list view grouped by urgency.
import { api } from '../api.js?v=2.19';
import { store } from '../store.js?v=2.19';
import { openStock, openLot, discardLot, openInUse, usedUp, discardInUse } from '../forms.js?v=2.19';
import {
  $, $$, esc, qty, ymd, parseYmd, addDays, fmtDate, fmtTime, dueText, urgency, URGENCY_LABEL,
  panelHead, icon, openDialog, closeDialog, isToday, fadeIn, catDot, catStyle,
} from '../ui.js?v=2.19';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const RANK = { expired: 0, today: 1, urgent: 2, soon: 3, later: 4 };

let el;
let records = [];
let month = null;              // Date: first day of the month on screen
let view = 'calendar';
let updatedAt = null;
let openDay = null;            // 'YYYY-MM-DD' while the day dialog is showing

const dayDlg = document.getElementById('dlg-day');

export default {
  id: 'expiry',
  crumb: 'Expiration tracking',
  live: true,

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'expiry',
      icon: 'calendar',
      title: 'Expiration tracking',
      sub: 'When each stack and opened item expires. Oldest stock goes first.',
      actions: `
        <span class="exp-summary" data-summary></span>`,
    }) + `
      <section class="card koyomi">
        <div class="koyomi-head">
          <div class="koyomi-month">
            <span class="koyomi-mark" aria-hidden="true"></span>
            <div class="koyomi-title"><h2 data-month-title></h2><p data-month-sub></p></div>
          </div>
          <div class="koyomi-nav">
            <div class="view-switch" role="group" aria-label="View">
              <button type="button" data-view="calendar" aria-pressed="true">${icon('calendar')} Calendar</button>
              <button type="button" data-view="list" aria-pressed="false">${icon('list')} List</button>
            </div>
            <span data-month-nav style="display:inline-flex;gap:.4rem">
              <button class="btn btn-outline btn-sm" type="button" data-act="today">Today</button>
              <button class="icon-btn" type="button" data-act="prev" aria-label="Previous month" data-tip="Previous month">${icon('left')}</button>
              <button class="icon-btn" type="button" data-act="next" aria-label="Next month" data-tip="Next month">${icon('right')}</button>
            </span>
          </div>
        </div>
        <div class="koyomi-legend">
          <div class="legend">
            <span><i class="expired"></i>Expired</span>
            <span><i class="today"></i>Expires today</span>
            <span><i class="urgent"></i>Due in 1–3 days</span>
            <span><i class="soon"></i>Due within ${store.soonDays} days</span>
            <span><i class="later"></i>Later</span>
            <span><i class="opened"></i>Opened item</span>
          </div>
          <span class="live" data-live aria-live="off"></span>
        </div>
        <div data-view-body><p class="loading">Loading the calendar…</p></div>
      </section>`;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act], [data-view], [data-day]');
      if (!b) return;
      if (b.dataset.view) {
        if (b.dataset.view === view) return;
        view = b.dataset.view; render(); fadeIn($('[data-view-body]', el)); return;
      }
      if (b.dataset.day) { showDay(b.dataset.day); return; }
      const act = b.dataset.act;
      if (act === 'add') { openStock(null, 'restock'); return; }
      if (act === 'today') { month = firstOfMonth(parseYmd(store.today)); render(); return; }
      if (act === 'prev') { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); render(); fadeIn($('[data-view-body]', el)); return; }
      if (act === 'next') { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); render(); fadeIn($('[data-view-body]', el)); return; }
      runAction(b);
    });

    dayDlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (['lot-edit', 'lot-open', 'use-update'].includes(b.dataset.act)) closeDialog(dayDlg);
      runAction(b);
    });
    $('[data-day-add]', dayDlg).addEventListener('click', () => {
      const date = openDay;
      closeDialog(dayDlg);
      openStock(null, 'restock', { expiry: date >= store.today ? date : null });
    });
    dayDlg.addEventListener('close', () => { openDay = null; });
  },

  async show(params = {}) {
    if (!month) month = firstOfMonth(parseYmd(store.today));
    if (params.view) view = params.view;
    await this.refresh();
  },

  async refresh() {
    try {
      const [res] = await Promise.all([api.get('expiry.php'), store.loadIngredients()]);
      records = res.records;
      if (res.today !== store.today) store.today = res.today;   // the date rolled over at midnight
      updatedAt = new Date();
      render();
      if (openDay && dayDlg.open) fillDay(openDay);
    } catch (err) {
      $('[data-view-body]', el).innerHTML = `<div class="empty"><strong>Couldn’t load expiry dates.</strong><span>${esc(err.message)}</span></div>`;
    }
  },
};

const firstOfMonth = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
const cls = (r) => urgency(r.days_left, store.soonDays);
const findRec = (b) => records.find((r) => r.kind === b.dataset.kind && r.id === Number(b.dataset.id));

/** Full stack / opened-item objects (with ingredient name and unit) for the dialogs. */
function fullItem(r) {
  const ing = store.ingredient(r.ingredient_id);
  const base = { ingredient: r.ingredient, unit: r.unit };
  if (r.kind === 'lot') return { ...(ing?.lots.find((l) => l.id === r.id) || { id: r.id, quantity: r.quantity, storage_location: r.storage_location, expiry_date: r.expiry_date, notes: r.notes }), ...base };
  return { ...(ing?.in_use.find((u) => u.id === r.id) || { id: r.id, quantity_left: r.quantity, quantity_opened: r.quantity, storage_location: r.storage_location, good_until: r.expiry_date, notes: r.notes }), ...base };
}

function runAction(b) {
  const r = findRec(b);
  if (!r) return;
  const item = fullItem(r);
  switch (b.dataset.act) {
    case 'lot-edit': openLot(item); break;
    case 'lot-open': openStock(r.ingredient_id, 'opened', { source: `lot:${r.id}` }); break;
    case 'lot-discard': discardLot(item); break;
    case 'use-update': openInUse(item); break;
    case 'use-done': usedUp(item); break;
    case 'use-discard': discardInUse(item); break;
    default:
  }
}

function render() {
  const expired = records.filter((r) => r.days_left < 0).length;
  const soon = records.filter((r) => r.days_left >= 0 && r.days_left <= store.soonDays).length;
  const dueToday = records.filter((r) => r.days_left === 0).length;
  $('[data-summary]', el).innerHTML = `
    <span class="count-tag ${expired ? '' : 'neutral'}">${expired} expired</span>
    ${dueToday ? `<span class="count-tag warn">${dueToday} expiring today</span>` : ''}
    <span class="count-tag ${soon ? '' : 'neutral'}">${soon} due within ${store.soonDays} days</span>`;

  const today = parseYmd(store.today);
  $('[data-month-title]', el).textContent = month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const inMonth = records.filter((r) => {
    const d = parseYmd(r.expiry_date);
    return d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear();
  }).length;
  $('[data-month-sub]', el).textContent = `${inMonth} item${inMonth === 1 ? '' : 's'} due this month`;
  $$('[data-view]', el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  $('[data-month-nav]', el).hidden = view !== 'calendar';
  $('[data-live]', el).textContent = updatedAt ? `Live, updated ${fmtTime(updatedAt)}` : '';

  $('[data-view-body]', el).innerHTML = view === 'calendar' ? calendar(today) : list();
}

function chip(r) {
  return `<span class="chip ${cls(r)}${r.kind === 'in_use' ? ' opened' : ''}"${catStyle(r.category)} aria-hidden="true"><span class="n">${esc(r.ingredient)}</span><span class="q">${qty(r.quantity, r.unit)}</span></span>`;
}

function calendar(today) {
  const byDay = new Map();
  for (const r of records) {
    if (!byDay.has(r.expiry_date)) byDay.set(r.expiry_date, []);
    byDay.get(r.expiry_date).push(r);
  }
  const start = addDays(month, -month.getDay());
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const end = addDays(last, 6 - last.getDay());
  const todayKey = ymd(today);

  let html = '<div class="cal" role="grid" aria-label="Expiry calendar">';
  html += DOW.map((d, i) => `<div class="cal-dow ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}" role="columnheader"><b>${d}</b></div>`).join('');

  for (let d = start; d <= end; d = addDays(d, 1)) {
    const key = ymd(d);
    const items = (byDay.get(key) || []).slice().sort((a, b) => RANK[cls(a)] - RANK[cls(b)] || a.ingredient.localeCompare(b.ingredient));
    const classes = [
      'cal-day',
      d.getMonth() !== month.getMonth() ? 'outside' : '',
      key < todayKey ? 'past' : '',
      key === todayKey ? 'today' : '',
      d.getDay() === 0 ? 'sun' : d.getDay() === 6 ? 'sat' : '',
    ].filter(Boolean).join(' ');
    const label = `${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}${key === todayKey ? ', today' : ''}: ${items.length ? `${items.length} item${items.length === 1 ? '' : 's'} due` : 'nothing due'}`;

    html += `<button type="button" class="${classes}" data-day="${key}" aria-label="${esc(label)}">
      <span class="cal-num">${d.getDate()}</span>
      ${key === todayKey ? '<span class="cal-today-label" aria-hidden="true">Today</span>' : ''}
      ${items.slice(0, 3).map(chip).join('')}
      ${items.length > 3 ? `<span class="chip-more" aria-hidden="true">+${items.length - 3} more</span>` : ''}
      ${items.length ? `<span class="cal-dots" aria-hidden="true">${items.slice(0, 6).map((r) => `<i class="${cls(r)}"></i>`).join('')}</span>` : ''}
    </button>`;
  }
  return html + '</div>';
}

function list() {
  if (!records.length) {
    return `<div class="empty">${icon('calendar')}<strong>No expiry dates tracked yet.</strong>
      <span>Set an expiry date when you add or restock an ingredient.</span>
      <button class="btn btn-primary btn-sm" data-act="add">Add stock</button></div>`;
  }
  const groups = [
    { title: 'Expired', test: (r) => r.days_left < 0 },
    { title: 'Today', test: (r) => r.days_left === 0 },
    { title: 'Next 3 days', test: (r) => r.days_left >= 1 && r.days_left <= 3 },
    { title: `Within ${store.soonDays} days`, test: (r) => r.days_left > 3 && r.days_left <= store.soonDays },
    { title: 'Later', test: (r) => r.days_left > store.soonDays },
  ];
  return groups.map((g) => {
    const rows = records.filter(g.test);
    if (!rows.length) return '';
    return `<div class="exp-group"><h3>${g.title} <span class="item-sub">${rows.length}</span></h3>${rows.map(expRow).join('')}</div>`;
  }).join('');
}

function describe(r) {
  return `${esc(r.storage_location)}, ${qty(r.quantity, r.unit)}${r.kind === 'in_use' ? ' left' : ''}${r.notes ? `. ${esc(r.notes)}` : ''}`;
}

function expRow(r) {
  const u = cls(r);
  return `<div class="exp-row ${u}">
    <div class="exp-when"><b>${fmtDate(r.expiry_date)}</b><small>${dueText(r.days_left)}</small></div>
    <div><div class="item-name">${catDot(r.category, r.category)}${esc(r.ingredient)}${r.kind === 'in_use' ? ' <span class="pill pill-open no-dot">Opened</span>' : ''}</div><div class="item-sub">${describe(r)}</div></div>
    <span class="pill pill-${u}">${URGENCY_LABEL[u]}</span>
    <div class="row-acts">${actions(r)}</div>
  </div>`;
}

function actions(r) {
  const a = (act, label, danger = false) =>
    `<button class="btn btn-text${danger ? ' danger' : ''}" type="button" data-act="${act}" data-kind="${r.kind}" data-id="${r.id}">${label}</button>`;
  return r.kind === 'lot'
    ? a('lot-open', 'Open') + a('lot-edit', 'Edit') + a('lot-discard', 'Discard', true)
    : a('use-update', 'Update') + a('use-done', 'Used up') + a('use-discard', 'Discard', true);
}

function showDay(key) {
  openDay = key;
  fillDay(key);
  openDialog(dayDlg);
}

function fillDay(key) {
  const d = parseYmd(key);
  const items = records.filter((r) => r.expiry_date === key);
  $('[data-day-title]', dayDlg).textContent = isToday(ymd(d)) ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  $('[data-day-sub]', dayDlg).textContent = items.length
    ? `${items.length} item${items.length === 1 ? ' is' : 's are'} due on this day.`
    : 'Nothing is due on this day.';
  $('[data-day-add]', dayDlg).hidden = key < store.today;
  $('[data-day-body]', dayDlg).innerHTML = items.length
    ? `<ul class="day-list">${items.map((r) => `<li>
        <div><div class="item-name">${catDot(r.category)}${esc(r.ingredient)} ${r.kind === 'in_use' ? '<span class="pill pill-open no-dot">Opened</span>' : ''}
          <span class="pill pill-${cls(r)}" style="margin-left:.35rem">${dueText(r.days_left)}</span></div>
          <div class="item-sub">${describe(r)}</div></div>
        <div class="acts">${actions(r)}</div></li>`).join('')}</ul>`
    : `<div class="empty" style="padding:1rem">${icon('calendar')}<span>Add stock with this expiry date if a delivery expires then.</span></div>`;
}
