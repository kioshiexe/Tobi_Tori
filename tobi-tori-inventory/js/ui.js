// Shared helpers: DOM, formatting, dates, dialogs, toasts, form errors, tooltips.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/* ------------------------------------------------------------ numbers */
export function fmtQty(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
export const qty = (n, unit) => `${fmtQty(n)} ${unit ?? ''}`.trim();
export const signedQty = (n, unit) => (Number(n) > 0 ? '+' : Number(n) < 0 ? '−' : '') + qty(Math.abs(n), unit);
export const pad2 = (n) => String(n).padStart(2, '0');

/* ------------------------------------------------------------ dates */
export function parseYmd(s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}
export const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const daysBetween = (a, b) => Math.round((parseYmd(ymd(b)) - parseYmd(ymd(a))) / 86400000);

export function parseDateTime(s) {
  // "2026-11-07 08:00:00" in the server's time zone (same as the kitchen's)
  const [date, time = '00:00:00'] = String(s).split(' ');
  const [h, mi, se] = time.split(':').map(Number);
  const d = parseYmd(date);
  d.setHours(h, mi, se || 0);
  return d;
}

/* "Today" instead of today's date everywhere on screen. The kitchen's date comes from the
   server (setToday); until then the computer's own date is used. */
let todayYmd = ymd(new Date());
export function setToday(s) {
  if (!s || s === todayYmd) return;
  todayYmd = s;
  document.querySelectorAll('.date-wrap > input').forEach(paintDateInput);
}
export const isToday = (s) => !!s && String(s).slice(0, 10) === todayYmd;

/** "Nov 27" (or "Today"). relative = false keeps the real date, e.g. inside an email. */
export function fmtDate(s, opts = { month: 'short', day: 'numeric' }, relative = true) {
  if (relative && isToday(s)) return 'Today';
  return parseYmd(s).toLocaleDateString('en-US', opts);
}
export const fmtLongDate = (s) => fmtDate(s, { month: 'short', day: 'numeric', year: 'numeric' });

export function fmtTime(d) {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** Full date and time, e.g. "Nov 7, 2026, 3:55 AM". */
export function fmtWhen(s) {
  const d = parseDateTime(s);
  const day = isToday(s) ? 'Today' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${day}, ${fmtTime(d)}`;
}

/** Plain-language countdown for an expiry date. */
export function dueText(days) {
  if (days < -1) return `Expired ${-days} days ago`;
  if (days === -1) return 'Expired yesterday';
  if (days === 0) return 'Expires today';
  if (days === 1) return 'Expires tomorrow';
  return `${days} days left`;
}

/** expired · today · urgent (1–3 days) · soon (within the warning window) · later */
export function urgency(days, soonDays = 7) {
  if (days < 0) return 'expired';
  if (days === 0) return 'today';
  if (days <= 3) return 'urgent';
  if (days <= soonDays) return 'soon';
  return 'later';
}
export const URGENCY_LABEL = { expired: 'Expired', today: 'Expires today', urgent: 'Due in 1–3 days', soon: 'Due this week', later: 'Later' };

export const STATUS_LABEL = { ok: 'In range', low: 'Low stock', out: 'Out of stock', over: 'Overstock' };

/* ------------------------------------------------------------ usage forecast */
const MEASURED = ['kg', 'L', 'g', 'ml'];   // measured units keep decimals; the rest are counted

/** How fast it is used: "about 1.2 kg a day", or for slow items "about 3 pack a week". */
export function useRate(f, unit) {
  if (!f || !(f.daily > 0)) return '';
  const weekly = f.daily < 1;
  const v = weekly ? f.daily * 7 : f.daily;
  const n = MEASURED.includes(unit) ? Math.max(0.1, Math.round(v * 10) / 10) : Math.max(1, Math.round(v));
  return `about ${qty(n, unit)} a ${weekly ? 'week' : 'day'}`;
}

/** How long the stock lasts: "about 5 days", "less than a day". */
export function lastsText(days) {
  if (days == null) return '';
  if (days < 1) return 'less than a day';
  if (days > 60) return 'more than 2 months';
  const n = Math.floor(days);
  return `about ${n} day${n === 1 ? '' : 's'}`;
}

/** A forecast date: "today", "tomorrow" or "Thu, Dec 3". */
export function fcDate(s) {
  if (!s) return '';
  if (isToday(s)) return 'today';
  if (ymd(addDays(parseYmd(todayYmd), 1)) === s) return 'tomorrow';
  return parseYmd(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

/** One plain sentence for a tooltip: rate, when it gets low, when it runs out, what it is based on. */
export function forecastTip(f, unit, historyDays = 28) {
  if (!f) return '';
  if (f.state === 'learning') return 'Still learning how fast this is used.<br>The forecast starts after a few days of logged usage.';
  if (f.state === 'idle') return `No usage logged in the last ${Math.min(historyDays, f.history_days)} days,<br>so there is nothing to forecast.`;
  const low = !(f.low_in > 0) ? '' : f.low_in < 1 ? 'Low <strong>within a day</strong> · ' : `Low by <strong>${fcDate(f.low_on)}</strong> · `;
  return `Uses <strong>${useRate(f, unit)}</strong><br>${low}Runs out ${f.days_left < 1 ? '<strong>today</strong>' : `around <strong>${fcDate(f.runs_out)}</strong>`}<br>`
    + `<small>Based on ${f.history_days} days of history, the latest week counts double.</small>`;
}

/* ------------------------------------------------------------ toasts */
let toastBox;
export function toast(message, type = 'ok', action = null) {
  if (!toastBox) {
    toastBox = document.createElement('div');
    toastBox.className = 'toasts';
    toastBox.setAttribute('role', 'status');
    toastBox.setAttribute('aria-live', 'polite');
    document.body.append(toastBox);
  }
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : type === 'notice' ? 'notice' : ''}`;
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;
  el.append(text);
  if (action) {                           // e.g. { label: 'Open Team', href: '#team' }
    const a = document.createElement('a');
    a.className = 'toast-action';
    a.href = action.href;
    a.textContent = action.label;
    a.addEventListener('click', () => el.remove());
    el.append(a);
  }
  toastBox.append(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 250);
  }, action ? 9000 : type === 'error' ? 6000 : 3600);
}

/* ------------------------------------------------------------ dialogs */
/** Move focus into a dialog field, unless the person has already clicked into one. */
export function focusSoon(dlg, el, select = false) {
  if (!el) return;
  setTimeout(() => {
    const a = document.activeElement;
    const untouched = !a || a === document.body || a === dlg || a.classList.contains('modal-close') || !dlg.contains(a);
    if (untouched) { el.focus(); if (select && el.select) el.select(); }
  }, 30);
}

export function openDialog(dlg) {
  if (!dlg.open) dlg.showModal();
  focusSoon(dlg, dlg.querySelector('[autofocus], .modal-body input:not([type=hidden]):not([readonly]):not([type=range]), .modal-body select, .modal-body textarea'));
}
export function closeDialog(dlg) {
  if (dlg.open) dlg.close();
}

// Close buttons and backdrop clicks for every dialog on the page.
document.addEventListener('click', (e) => {
  const closer = e.target.closest('[data-close]');
  if (closer) closeDialog(closer.closest('dialog'));
  if (e.target instanceof HTMLDialogElement && e.target.classList.contains('modal')) {
    const r = e.target.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) closeDialog(e.target);
  }
});

/** Promise-based confirmation using the #dlg-confirm dialog. */
/**
 * Ask before doing something. Resolves false when cancelled, true when confirmed,
 * or { option: boolean } when an `option` checkbox ({ label, checked }) was shown.
 */
export function confirmAction({ title, message, confirmLabel = 'Confirm', danger = false, seal = 'alert', option = null }) {
  const dlg = $('#dlg-confirm');
  $('[data-confirm-title]', dlg).textContent = title;
  $('[data-confirm-message]', dlg).textContent = message;
  $('[data-confirm-seal]', dlg).innerHTML = icon(seal);
  const optBox = $('[data-confirm-option]', dlg);
  optBox.hidden = !option;
  if (option) {
    $('[data-confirm-option-label]', dlg).textContent = option.label;
    $('input', optBox).checked = option.checked !== false;
  }
  const ok = $('[data-confirm-ok]', dlg);
  ok.textContent = confirmLabel;
  ok.className = `btn ${danger ? 'btn-primary' : 'btn-ink'}`;
  openDialog(dlg);
  return new Promise((resolve) => {
    const done = (v) => {
      ok.removeEventListener('click', onOk);
      dlg.removeEventListener('close', onClose);
      resolve(v);
    };
    const onOk = () => { done(option ? { option: $('input', optBox).checked } : true); closeDialog(dlg); };
    const onClose = () => done(false);
    ok.addEventListener('click', onOk);
    dlg.addEventListener('close', onClose);
  });
}

/* ------------------------------------------------------------ forms */
export function formValues(form) {
  const out = {};
  for (const [k, v] of new FormData(form)) out[k] = typeof v === 'string' ? v.trim() : v;
  return out;
}

export function clearErrors(form) {
  $$('.field.has-error', form).forEach((f) => f.classList.remove('has-error'));
  $$('.field-error', form).forEach((e) => (e.textContent = ''));
  const alert = $('[data-form-alert]', form);
  if (alert) { alert.hidden = true; alert.textContent = ''; }
}

/** Show an ApiError on a form: per-field messages, or one alert at the top. */
export function showErrors(form, err) {
  clearErrors(form);
  const fields = err.fields || {};
  let placed = false;
  for (const [name, msg] of Object.entries(fields)) {
    const input = form.elements[name];
    const field = input && (input.closest ? input.closest('.field') : input[0]?.closest('.field'));
    if (field) {
      field.classList.add('has-error');
      const slot = $('.field-error', field);
      if (slot) slot.textContent = msg;
      placed = true;
    }
  }
  const alert = $('[data-form-alert]', form);
  if (!placed || !Object.keys(fields).length) {
    if (alert) { alert.textContent = err.message; alert.hidden = false; }
    else toast(err.message, 'error');
  }
  const firstBad = $('.field.has-error input:not([type=range]), .field.has-error select, .field.has-error textarea', form);
  if (firstBad) (firstBad._trigger || firstBad).focus();   // styled dropdowns focus their button
}

export async function withBusy(button, fn) {
  if (!button) return fn();
  button.disabled = true;
  button.classList.add('is-busy');
  try { return await fn(); }
  finally { button.disabled = false; button.classList.remove('is-busy'); }
}

/* ------------------------------------------------------------ category colors */
// Every category has a color. A small rounded square in that color sits next to the category
// and next to each of its ingredients across the system (lists, cards, the calendar, dropdowns),
// so it is quick to see which group an item belongs to. Status keeps its own round dots.
export const CATEGORY_COLORS = [
  { hex: '#9c3d54', name: 'Wine' }, { hex: '#2f6f8f', name: 'Ocean' }, { hex: '#4f8a3c', name: 'Leaf' },
  { hex: '#c99a1e', name: 'Mustard' }, { hex: '#7a4a2a', name: 'Brown' }, { hex: '#8a8170', name: 'Stone' },
  { hex: '#d9822b', name: 'Orange' }, { hex: '#6b5b95', name: 'Plum' }, { hex: '#3d5a80', name: 'Indigo' },
  { hex: '#2a9d8f', name: 'Teal' }, { hex: '#c25e8a', name: 'Rose' }, { hex: '#5c6b2e', name: 'Olive' },
];
const HEX = /^#[0-9a-f]{6}$/i;
const catColors = new Map();

/** Remember each category's color (from categories.php). */
export function setCategoryColors(list) {
  catColors.clear();
  for (const c of list) {
    const hex = HEX.test(c.color || '') ? c.color.toLowerCase() : CATEGORY_COLORS[(Math.max(1, Number(c.id)) - 1) % CATEGORY_COLORS.length].hex;
    catColors.set(`#${c.id}`, hex);
    catColors.set(String(c.name).toLowerCase(), hex);
  }
}

/** A category's color by id (number) or name; null when unknown. */
export function catColor(key) {
  if (key === null || key === undefined || key === '') return null;
  return catColors.get(typeof key === 'number' ? `#${key}` : String(key).toLowerCase()) || null;
}

/** The small color square for a category (by id or name). */
export function catDot(key, label = '') {
  const c = catColor(key);
  if (!c) return '';
  return `<span class="cat-dot" style="--cat:${c}"${label ? ` data-tip="${esc(label)}" role="img" aria-label="${esc(label)}"` : ' aria-hidden="true"'}></span>`;
}

/** style="--cat:#…" for an element that shows its category color (a stripe, a chip edge). */
export const catStyle = (key) => { const c = catColor(key); return c ? ` style="--cat:${c}"` : ''; };

/* ------------------------------------------------------------ tooltips for [data-tip] */
// One designed tooltip everywhere, instead of the browser's plain "title" box.
// It sits above the element (below when there is no room) with a small arrow, shows on
// hover and on keyboard focus, and follows the pointer on charts. It opens in the browser's
// top layer, so it also shows over open dialogs.
let tipEl = null;
let tipFor = null;
let tipTimer = 0;
const canPop = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

function tipBox() {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'tip';
    tipEl.setAttribute('role', 'tooltip');
    if (canPop) tipEl.popover = 'manual';
    else tipEl.hidden = true;
    document.body.append(tipEl);
  }
  return tipEl;
}
const follows = (t) => t instanceof SVGElement || t.hasAttribute('data-tip-follow');

function placeAtPointer(e) {
  const pad = 14;
  const r = tipEl.getBoundingClientRect();
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - pad;
  tipEl.style.left = `${x}px`;
  tipEl.style.top = `${y}px`;
}

function placeOn(t) {
  const r = t.getBoundingClientRect();
  const w = tipEl.offsetWidth;
  const h = tipEl.offsetHeight;
  const gap = 10;
  let top = r.top - h - gap;
  let side = 'top';
  if (top < 6) { top = r.bottom + gap; side = 'bottom'; }
  const center = r.left + r.width / 2;
  const left = Math.min(Math.max(6, center - w / 2), innerWidth - w - 6);
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${top}px`;
  tipEl.dataset.side = side;
  tipEl.style.setProperty('--arrow-x', `${Math.min(Math.max(12, center - left), w - 12)}px`);
}

export function showTip(t, e = null) {
  const box = tipBox();
  clearTimeout(tipTimer);
  tipFor = t;
  box.innerHTML = t.dataset.tip;
  box.classList.toggle('follow', follows(t));
  if (canPop) {
    if (box.matches(':popover-open')) box.hidePopover();   // re-open so it stays above a dialog opened since
    box.showPopover();
  } else {
    box.hidden = false;
  }
  if (follows(t) && e) placeAtPointer(e);
  else placeOn(t);
}

export function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  if (!tipEl) return;
  if (canPop) { if (tipEl.matches(':popover-open')) tipEl.hidePopover(); }
  else tipEl.hidden = true;
}

/** Update a tooltip that is showing when its text changes (e.g. Show password → Hide password). */
export function refreshTip(t) {
  if (tipFor === t && t.dataset.tip) showTip(t);
}

if (typeof document !== 'undefined') {
  // While the page scrolls, things slide under a pointer that is not moving. That must not pop up
  // tooltips (for example the stock health bars sliding past), so tooltips only open after a real
  // pointer move, and any open one closes as soon as scrolling starts.
  let lastX = -1;
  let lastY = -1;
  let scrolled = false;
  const wantTip = (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t || t === tipFor || !t.dataset.tip) return;
    clearTimeout(tipTimer);
    if (follows(t)) showTip(t, e);
    else tipTimer = setTimeout(() => showTip(t), tipFor ? 0 : 300);   // a short wait, like the browser's
  };
  document.addEventListener('pointerover', (e) => {
    if (scrolled && e.pointerType === 'mouse') return;
    wantTip(e);
  });
  document.addEventListener('pointermove', (e) => {
    const moved = e.clientX !== lastX || e.clientY !== lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (!moved) return;
    if (scrolled) { scrolled = false; wantTip(e); }
    if (tipFor && follows(tipFor)) placeAtPointer(e);
  });
  document.addEventListener('pointerout', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (t && !t.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener('pointerdown', () => { if (tipFor && !follows(tipFor)) hideTip(); }, true);
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (t && !follows(t) && e.target.matches(':focus-visible')) showTip(t);
  });
  document.addEventListener('focusout', (e) => { if (tipFor?.contains(e.target)) hideTip(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); }, true);
  // Any scroll closes an open tooltip (it would be left in the wrong place).
  document.addEventListener('scroll', () => { if (tipFor) hideTip(); }, true);
  // Scrolling by wheel, touchpad or keys moves the page under a still pointer: ignore the
  // pointerover events that causes until the pointer really moves again.
  const scrolling = () => { scrolled = true; clearTimeout(tipTimer); if (tipFor) hideTip(); };
  document.addEventListener('wheel', scrolling, { passive: true, capture: true });
  document.addEventListener('keydown', (e) => {
    if (['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' '].includes(e.key) && !e.target.closest?.('input, textarea, select, [role=listbox], [contenteditable]')) scrolling();
  }, true);
}

/* ------------------------------------------------------------ page scroll progress */
// The page hides the browser's own scrollbar (so pages never shift sideways when one page
// scrolls and the next does not). In its place, a thin red bar along the top shows how far
// down the page you are. It hides itself when the page is too short to scroll.
if (typeof document !== 'undefined') {
  const track = document.createElement('div');
  track.className = 'scroll-progress is-off';
  track.setAttribute('aria-hidden', 'true');
  track.innerHTML = '<span></span>';
  const fill = track.firstChild;
  let frame = 0;
  const paint = () => {
    frame = 0;
    const max = document.documentElement.scrollHeight - innerHeight;
    track.classList.toggle('is-off', max < 8);
    fill.style.transform = `scaleX(${max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0})`;
  };
  const soon = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const start = () => {
    document.body.append(track);
    paint();
    if ('ResizeObserver' in window) new ResizeObserver(soon).observe(document.body);
  };
  addEventListener('scroll', soon, { passive: true });
  addEventListener('resize', soon);
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
}

/* ------------------------------------------------------------ action buttons in neat columns */
// Row buttons (Log stock / Edit, Update / Used up / Discard…) line up like columns: every
// button in a table or list gets the same width (its longest label), and each row's buttons
// start at the same place, so a different label never pushes a status pill or another button
// out of line. Runs by itself whenever a list is redrawn.
const ACTION_GROUPS = '.row-actions, .stack-actions, .row-acts, .day-list .acts';
const wideScreen = typeof matchMedia !== 'undefined' ? matchMedia('(min-width: 761px)') : null;
let alignFrame = 0;

export function alignActions() {
  alignFrame = 0;
  const scopes = new Map();
  for (const g of document.querySelectorAll(ACTION_GROUPS)) {
    const scope = g.closest('table, ul, [data-view-body], .card, dialog') || document.body;
    if (!scopes.has(scope)) scopes.set(scope, []);
    scopes.get(scope).push(g);
  }
  for (const groups of scopes.values()) {
    const rows = groups.map((g) => [...g.children].filter((c) => c.classList.contains('btn')));
    rows.flat().forEach((b) => { b.style.minWidth = ''; });
    groups.forEach((g) => { g.style.minWidth = ''; });
    if (!wideScreen?.matches) continue;
    // one size for every button in the list (as wide as the longest label), so they line up as neat boxes
    const widest = Math.max(0, ...rows.flat().filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect().width));
    if (widest) rows.flat().forEach((b) => { b.style.minWidth = `${Math.ceil(widest)}px`; });
    // groups that sit in their own grid column get one width, so whatever is before them lines up too
    const boxes = groups.filter((g) => g.tagName !== 'TD' && g.offsetParent);
    const groupWidth = Math.max(0, ...boxes.map((g) => g.getBoundingClientRect().width));
    if (groupWidth) boxes.forEach((g) => { g.style.minWidth = `${Math.ceil(groupWidth)}px`; });
  }
}

if (typeof document !== 'undefined') {
  const queue = () => { if (!alignFrame) alignFrame = requestAnimationFrame(alignActions); };
  const watch = () => new MutationObserver((list) => {
    if (tipFor && !tipFor.isConnected) hideTip();   // its element was redrawn (e.g. the chart): no stale tooltip
    if (list.some((m) => m.target.closest?.('#content, dialog'))) queue();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
  if (document.body) watch(); else document.addEventListener('DOMContentLoaded', watch);
  wideScreen?.addEventListener('change', queue);
  addEventListener('resize', queue);
  document.fonts?.ready.then(queue);
}

/* ------------------------------------------------------------ fold-away sections */
// A card with data-fold="name" gets a Hide / Show button in its header. Its body folds away
// smoothly, so long sections can be put away until needed. The choice is remembered on
// this browser. Clicking the card's title does the same.
const FOLD_KEY = 'stockwise.fold.';
const remembered = (k) => { try { return localStorage.getItem(FOLD_KEY + k) === '1'; } catch { return false; } };
const remember = (k, on) => { try { on ? localStorage.setItem(FOLD_KEY + k, '1') : localStorage.removeItem(FOLD_KEY + k); } catch { /* private mode */ } };

export function foldable(root) {
  root.querySelectorAll('[data-fold]').forEach((card) => {
    if (card.querySelector(':scope > .fold-body')) return;
    const head = card.querySelector(':scope > .card-head');
    const body = document.createElement('div');
    body.className = 'fold-body';
    body.id = `fold-${card.dataset.fold}`;
    const inner = document.createElement('div');
    inner.className = 'fold-inner';
    [...card.children].filter((c) => c !== head).forEach((c) => inner.append(c));
    body.append(inner);
    card.append(body);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fold-btn';
    btn.setAttribute('aria-controls', body.id);
    btn.innerHTML = `<span></span>${icon('up')}`;
    // its own spot at the end of the header row, after anything already on the right
    const right = head.querySelector(':scope > .right');
    const sub = head.querySelector(':scope > .sub');
    if (right) right.after(btn);
    else if (sub) head.insertBefore(btn, sub);
    else head.append(btn);
    if (!right) btn.classList.add('push');
    const set = (folded, save = true) => {
      card.classList.toggle('is-folded', folded);
      body.inert = folded;
      btn.setAttribute('aria-expanded', String(!folded));
      btn.firstChild.textContent = folded ? 'Show' : 'Hide';
      btn.dataset.tip = `${folded ? 'Show' : 'Hide'} this section`;
      if (save) remember(card.dataset.fold, folded);
      if (!folded) card.dispatchEvent(new CustomEvent('unfold'));
    };
    btn.addEventListener('click', () => { set(!card.classList.contains('is-folded')); refreshTip(btn); });
    head.querySelector('h2')?.addEventListener('click', () => set(!card.classList.contains('is-folded')));
    set(remembered(card.dataset.fold), false);
  });
}

/** Play a soft fade-in on a part of the page that just switched to a different view. */
export function fadeIn(node) {
  if (!node) return;
  node.classList.remove('view-in');
  void node.offsetWidth;   // restart the animation
  node.classList.add('view-in');
}

/* ------------------------------------------------------------ icons (inline SVG) */
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M4 4l16 16M10.6 6.1c.45-.06.92-.1 1.4-.1 6 0 9.5 6 9.5 6a17 17 0 0 1-2.9 3.6M6.6 6.9A16.7 16.7 0 0 0 2.5 12S6 18 12 18c1.9 0 3.5-.6 4.9-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  print: '<path d="M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  box: '<path d="M4 8l8-4 8 4-8 4-8-4zM4 8v8l8 4 8-4V8M12 12v8"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="1"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  list: '<path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01"/>',
  tag: '<path d="M3.5 12.3V4.5a1 1 0 0 1 1-1h7.8l8.2 8.2a1 1 0 0 1 0 1.4l-7.4 7.4a1 1 0 0 1-1.4 0z"/><circle cx="8.2" cy="8.2" r="1.4"/>',
  overview: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  bowl: '<path d="M3.5 11.5h17a8.5 8.5 0 0 1-17 0z"/><path d="M8 8c0-1.4 1-1.8 1-3.2M12 8c0-1.4 1-1.8 1-3.2M16 8c0-1.4 1-1.8 1-3.2"/>',
  storage: '<path d="M3 9.5 12 4l9 5.5V20H3z"/><path d="M7 20v-7h10v7M7 16.5h10"/>',
  jar: '<path d="M7.5 9h9v10a1.5 1.5 0 0 1-1.5 1.5H9A1.5 1.5 0 0 1 7.5 19z"/><path d="M6.5 6.8l10.6-2.6"/><path d="M10.5 13h3"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8.5 16.5v-4M12.5 16.5V8M16.5 16.5v-6"/>',
  forecast: '<path d="M3.5 17.5l5.5-5.5 4 4 7.5-8"/><path d="M14.5 8h6v6"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 3-5 5.5-5s4.7 1.8 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 14.2c2.3.1 4 1.7 4.6 4.3"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.9-3.6 3.6-5.5 7-5.5s6.1 1.9 7 5.5"/>',
  admin: '<circle cx="10" cy="7.8" r="3.4"/><path d="M3.5 20c.8-3.6 3.4-5.6 6.5-5.6 1.3 0 2.5.3 3.5.9"/><path d="M17.6 12.2l3.6 1.4v2.7c0 2.4-1.5 4-3.6 4.8-2.1-.8-3.6-2.4-3.6-4.8v-2.7z"/><path d="M16.1 16.7l1.1 1.1 2.1-2.3"/>',
  torii: '<path d="M3 5.5c6 1.2 12 1.2 18 0"/><path d="M4.5 9.5h15"/><path d="M7 6.6V21M17 6.6V21"/><path d="M12 7v2.5"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10.5 11v5M13.5 11v5"/>',
  edit: '<path d="M15.5 4.5l4 4L9 19H5v-4z"/><path d="M13 7l4 4"/>',
  undo: '<path d="M9 7 4.5 11.5 9 16"/><path d="M5 11.5h9.5a5 5 0 0 1 0 10H11"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5"/>',
  mail: '<rect x="3" y="5.5" width="18" height="13" rx="1.5"/><path d="M3.5 6.5l8.5 6.5 8.5-6.5"/>',
  send: '<path d="M21 3 10 14"/><path d="M21 3l-7 18-4-7-7-4 18-7z"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  alert: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2h.01"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z"/><path d="M5 19l7-7"/>',
  heart: '<path d="M12 19.5s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.5c0 5.6-7.5 10-7.5 10z"/>',
  freezer: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5 12 6l2.5-1.5M9.5 19.5 12 18l2.5 1.5"/>',
  chiller: '<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 10v6.2"/>',
  pantry: '<rect x="4.5" y="3.5" width="15" height="17" rx="1"/><path d="M4.5 9.2h15M4.5 14.8h15"/><path d="M8 6.4h2.5M8 12h3.5M8 17.6h2.5"/>',
  dry: '<path d="M7 7.5c0-2 1.8-3.5 5-3.5s5 1.5 5 3.5"/><path d="M6 8h12l-1.2 11.5a1.5 1.5 0 0 1-1.5 1.5H8.7a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M9.5 12.5h5"/>',
};
export const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

/* ------------------------------------------------------------ activity vocabulary */
export const ACTIVITY = {
  usage: { label: 'Used', kind: 'usage', icon: 'minus' },
  waste: { label: 'Wasted', kind: 'waste', icon: 'trash' },
  restock: { label: 'Restocked', kind: 'restock', icon: 'plus' },
  adjustment: { label: 'Count corrected', kind: 'restock', icon: 'edit' },
  opened: { label: 'Opened', kind: 'inuse', icon: 'jar' },
  returned: { label: 'Returned to storage', kind: 'inuse', icon: 'undo' },
  in_use_updated: { label: 'Opened item edited', kind: 'inuse', icon: 'edit' },
  ingredient_added: { label: 'Ingredient added', kind: 'ingredient', icon: 'bowl' },
  ingredient_updated: { label: 'Ingredient edited', kind: 'ingredient', icon: 'edit' },
  ingredient_removed: { label: 'Ingredient removed', kind: 'ingredient', icon: 'trash' },
  lot_updated: { label: 'Stack edited', kind: 'ingredient', icon: 'edit' },
  user_created: { label: 'Account created', kind: 'account', icon: 'user' },
  user_updated: { label: 'Account edited', kind: 'account', icon: 'user' },
  user_removed: { label: 'Account removed', kind: 'account', icon: 'user' },
  password_reset: { label: 'Password reset', kind: 'account', icon: 'key' },
};
export const activity = (action) => ACTIVITY[action] || { label: action.replace(/_/g, ' '), kind: 'other', icon: 'list' };
export const TRANSFER_TYPES = ['opened', 'returned'];

/* ------------------------------------------------------------ storage places */
export const STORAGE = ['Freezer', 'Chiller', 'Pantry', 'Dry Storage'];
const STORAGE_KEY = { Freezer: 'freezer', Chiller: 'chiller', Pantry: 'pantry', 'Dry Storage': 'dry' };
export const storageKey = (loc) => STORAGE_KEY[loc] || 'dry';
export const storageTag = (loc) =>
  `<span class="storage-tag s-${storageKey(loc)}">${icon(storageKey(loc))}${esc(loc)}</span>`;
export const storageOptions = (selected) =>
  STORAGE.map((s) => `<option value="${s}"${s === selected ? ' selected' : ''}>${s}</option>`).join('');

/** Standard panel header: icon, title, subtitle, action buttons. */
export function panelHead({ id, icon: iconName, title, sub, actions = '' }) {
  return `
    <header class="panel-head" data-icon-name="${iconName}">
      <div class="panel-title">
        <h1 id="h-${id}">${title}</h1>
        ${sub ? `<p>${sub}</p>` : ''}
      </div>
      ${actions ? `<div class="panel-actions">${actions}</div>` : ''}
    </header>`;
}

/** Account picture: a person for staff, a person with a shield badge for admins. */
export const avatarIcon = (role) => icon(role === 'admin' ? 'admin' : 'user');
export const avatar = (role) =>
  `<span class="avatar ${role === 'admin' ? 'is-admin' : 'is-staff'}" aria-hidden="true">${avatarIcon(role)}</span>`;

export const initials = (name) =>
  String(name || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('') || '?';

/* ------------------------------------------------------------ password fields: show / hide */
// Every password box gets its own eye button that always stays visible
// (the browser's built-in eye vanishes once you click away, so it is hidden in CSS).
function paintReveal(btn, input) {
  const shown = input.type === 'text';
  btn.innerHTML = icon(shown ? 'eye-off' : 'eye');
  btn.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
  btn.setAttribute('aria-pressed', String(shown));
  btn.dataset.tip = shown ? 'Hide password' : 'Show password';
  refreshTip(btn);
}
export function passwordToggles(root = document) {
  root.querySelectorAll('input[type=password]:not([data-has-reveal])').forEach((input) => {
    input.dataset.hasReveal = '1';
    let wrap = input.parentElement;
    if (!wrap.classList.contains('password-wrap')) {
      wrap = document.createElement('div');
      wrap.className = 'password-wrap';
      input.before(wrap);
      wrap.append(input);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reveal';
    wrap.append(btn);
    paintReveal(btn, input);
    btn.addEventListener('mousedown', (e) => e.preventDefault());   // keep the cursor in the box
    btn.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      paintReveal(btn, input);
    });
    // Hide it again whenever the form is cleared or its dialog closes.
    const hide = () => { input.type = 'password'; paintReveal(btn, input); };
    input.form?.addEventListener('reset', hide);
    input.closest('dialog')?.addEventListener('close', hide);
  });
}
passwordToggles();

/* ------------------------------------------------------------ number boxes */
// Clicking or tabbing into a number box selects what is in it, so typing replaces it
// instead of being added next to it.
let selectOnUp = null;
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || el.type !== 'number' || el.readOnly) return;
  selectOnUp = el;
  el.select();
});
document.addEventListener('mouseup', (e) => {
  if (selectOnUp && e.target === selectOnUp) { e.preventDefault(); selectOnUp.select(); }
  selectOnUp = null;
});
document.addEventListener('keyup', () => { selectOnUp = null; });

/* ------------------------------------------------------------ footer year */
document.querySelectorAll('[data-year]').forEach((el) => (el.textContent = String(new Date().getFullYear())));

/* ------------------------------------------------------------ date boxes say "Today" */
export function paintDateInput(input) {
  const wrap = input.parentElement;
  if (!wrap?.classList.contains('date-wrap')) return;
  const v = input.value;
  const today = isToday(v);
  wrap.classList.toggle('is-today', today);
  let text = 'Today';
  if (today && input.type === 'datetime-local' && v.length >= 16) text = `Today, ${fmtTime(parseDateTime(`${v.slice(0, 10)} ${v.slice(11, 16)}:00`))}`;
  wrap.querySelector('.date-today').textContent = today ? text : '';
}
function enhanceDateInput(input) {
  if (input.parentElement?.classList.contains('date-wrap')) return;
  const wrap = document.createElement('span');
  wrap.className = 'date-wrap';
  input.before(wrap);
  wrap.append(input);
  const label = document.createElement('span');
  label.className = 'date-today';
  label.setAttribute('aria-hidden', 'true');
  wrap.append(label);
  // keep the label right when code changes the value, not only when a person types
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() { return proto.get.call(this); },
    set(v) { proto.set.call(this, v); paintDateInput(this); },
  });
  input.addEventListener('input', () => paintDateInput(input));
  input.addEventListener('change', () => paintDateInput(input));
  input.form?.addEventListener('reset', () => setTimeout(() => paintDateInput(input)));
  paintDateInput(input);
}
export function labelDateInputs(root = document) {
  root.querySelectorAll('input[type=date], input[type=datetime-local]').forEach(enhanceDateInput);
}
if (document.body?.classList.contains('app')) {      // the dashboard only, not the sign-in pages
  labelDateInputs();
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches?.('input[type=date], input[type=datetime-local]')) enhanceDateInput(n);
      else labelDateInputs(n);
    }
  }).observe(document.body, { childList: true, subtree: true });
}
