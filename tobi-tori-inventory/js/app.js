// Dashboard shell: session check, navigation, header, live status and polling.
import { api, getSession } from './api.js?v=2.19';
import { store, onChange } from './store.js?v=2.19';
import { styleSelects } from './select.js?v=2.19';
import {
  $, $$, esc, icon, toast, avatarIcon, parseYmd, setToday,
  openDialog, closeDialog, formValues, clearErrors, showErrors, withBusy,
} from './ui.js?v=2.19';
import overview from './panels/overview.js?v=2.19';
import ingredients from './panels/ingredients.js?v=2.19';
import inuse from './panels/inuse.js?v=2.19';
import expiry from './panels/expiry.js?v=2.19';
import reports from './panels/reports.js?v=2.19';
import team from './panels/team.js?v=2.19';
import supplier from './panels/supplier.js?v=2.19';
import { openStock } from './forms.js?v=2.19';

const PANELS = { overview, ingredients, inuse, expiry, supplier, reports, team };
// Pages that moved: old links and bookmarks still land in the right place.
const MOVED = { storage: ['ingredients', { view: 'storage' }] };
const POLL_MS = 30_000;
let current = null;

async function boot() {
  let session;
  try {
    session = await getSession();
  } catch (err) {
    document.getElementById('content').innerHTML =
      `<div class="card"><div class="empty"><strong>Can’t reach the server.</strong><span>${esc(err.message)}</span></div></div>`;
    return;
  }
  if (!session.user) {
    location.replace('login.html');
    return;
  }
  store.user = session.user;
  store.today = session.today;
  setToday(store.today);
  store.soonDays = session.soon_days;

  setupShell();
  setupStatusMenu();
  for (const p of Object.values(PANELS)) {
    p.mount($(`[data-panel="${p.id}"]`));
  }
  styleSelects();   // every dropdown uses the same designed list (new ones are styled automatically)
  // Load shared data in the background; panels load what they need themselves.
  // Categories first (small): their colors are used on every page.
  await store.loadCategories().catch(() => {});
  store.loadIngredients().catch(() => {});

  onChange(async () => {
    await refreshStatus();
    if (current) await PANELS[current].refresh();
  });

  window.addEventListener('hashchange', route);
  // A link to the page you are already on (sidebar, Kitchen status) opens it fresh again,
  // so filters reset or apply even when the address doesn't change.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const href = a.getAttribute('href');
    const id = href.slice(1).split('?')[0];
    if ((PANELS[id] || MOVED[id]) && href === location.hash) { e.preventDefault(); route(); }
  });
  await route();
  refreshStatus();
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

/* ---------------------------------------------------------------- routing */
function parseHash() {
  const raw = location.hash.replace(/^#/, '');
  const [id, query = ''] = raw.split('?');
  return { id: id.replace(/^panel-/, ''), params: Object.fromEntries(new URLSearchParams(query)) };
}

const calmMotion = matchMedia('(prefers-reduced-motion: reduce)');

async function route() {
  let { id, params } = parseHash();
  if (MOVED[id]) {
    [id, params] = [MOVED[id][0], { ...MOVED[id][1], ...params }];
    history.replaceState(null, '', `#${id}?${new URLSearchParams(params)}`);
  }
  if (!PANELS[id] || (PANELS[id].adminOnly && !store.isAdmin())) {
    id = 'overview';
    params = {};
    if (location.hash && location.hash !== '#overview') history.replaceState(null, '', '#overview');
  }
  const changedPanel = current !== id;
  const from = changedPanel && current ? $(`[data-panel="${current}"]`) : null;
  current = id;

  $$('[data-nav]').forEach((a) => {
    if (a.dataset.nav === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('[data-crumb]').textContent = PANELS[id].crumb;
  $('[data-crumb-group]').textContent = $(`[data-nav="${id}"]`)?.dataset.group || 'Stock';
  document.title = `${PANELS[id].crumb} | Stockwise Kitchen Inventory`;
  document.body.classList.remove('nav-open');

  // Seamless switch: the old page fades out quickly, then the new one fades in (CSS panel-in).
  if (from && !from.hidden && !calmMotion.matches) {
    from.classList.add('is-leaving');
    await new Promise((r) => setTimeout(r, 140));
    from.classList.remove('is-leaving');
    if (current !== id) return;   // another page was picked while this one was fading out
  }
  $$('[data-panel]').forEach((s) => (s.hidden = s.dataset.panel !== id));
  if (changedPanel) window.scrollTo({ top: 0, behavior: 'instant' });

  await PANELS[id].show(params);
}

/* ---------------------------------------------------------------- live status */
async function refreshStatus() {
  try {
    const d = await api.get('overview.php');
    store.stats = d.stats;
    noticeResets(d.reset_requests || []);
    if (d.today !== store.today) {
      store.today = d.today;
      setToday(store.today);
      paintDate();
    }
    paintStatus(d.stats);
  } catch { /* keep the last known status */ }
}

/* Kitchen status: one line in the sidebar. The dot is red for expired or low stock,
   orange for something expiring today or tomorrow, green otherwise. When more than one
   thing needs attention, it opens a small list upward with a link for each. */
let statusOpen = false;
let statusHtml = '';

// Only things that need action now: expired, running low, expiring today or tomorrow.
function statusIssues(s) {
  const today = s.expiring_today ?? 0;
  const tomorrow = s.expiring_tomorrow ?? 0;
  return [
    s.expired && { tone: 'red', text: `${s.expired} expired`, hint: 'Past the expiry date. Check and throw out.', href: '#expiry?view=list' },
    s.low && { tone: 'red', text: `${s.low} running low`, hint: s.out ? `${s.out} already out of stock. Reorder soon.` : 'At or below the reorder point.', href: '#ingredients?status=low' },
    today && { tone: 'orange', text: `${today} expiring today`, hint: 'Use these first today.', href: '#expiry?view=list' },
    tomorrow && { tone: 'orange', text: `${tomorrow} expiring tomorrow`, hint: 'Plan to use these first.', href: '#expiry?view=list' },
  ].filter(Boolean);
}

function paintStatus(s) {
  const issues = statusIssues(s);
  const tone = issues.some((i) => i.tone === 'red') ? 'alert' : issues.some((i) => i.tone === 'orange') ? 'warn' : '';
  // With nothing urgent, a calm green note about the rest of the week (never listed next to today/tomorrow).
  const later = Math.max(0, (s.expiring_soon ?? 0) - (s.expiring_today ?? 0) - (s.expiring_tomorrow ?? 0));
  if (!issues.length && later) issues.push({ tone: 'green', text: `${later} expiring this week`, href: '#expiry' });
  const many = issues.length > 1;
  if (!many) statusOpen = false;
  const text = !issues.length ? 'All stock in range'
    : many ? `${issues.slice(0, 2).map((i) => i.text).join(', ')}${issues.length > 2 ? `, +${issues.length - 2} more` : ''}`
    : issues[0].text;
  const inner = `<span class="status-dot" aria-hidden="true"></span>
    <span><strong>Kitchen status</strong><small data-kitchen-text>${esc(text)}</small></span>`;

  const html = many
    ? `<div class="status-menu" id="status-menu" data-status-menu ${statusOpen ? '' : 'hidden'}>
         <p class="status-menu-head">Needs attention</p>
         ${issues.map((i) => `<a class="status-item" href="${i.href}" data-status-link>
           <span class="status-dot tone-${i.tone}" aria-hidden="true"></span>
           <span><b>${esc(i.text)}</b><small>${esc(i.hint)}</small></span></a>`).join('')}
       </div>
       <button class="kitchen-status ${tone}" type="button" data-kitchen-status aria-expanded="${statusOpen}" aria-controls="status-menu">
         ${inner}<span class="status-caret" aria-hidden="true">${icon('up')}</span></button>`
    : `<a class="kitchen-status ${tone}" href="${issues[0]?.href || '#overview'}" data-kitchen-status>${inner}</a>`;
  if (html !== statusHtml) {          // only redraw when something changed (keeps focus during polling)
    statusHtml = html;
    const wrap = $('[data-kitchen-wrap]');
    const hadFocus = wrap.contains(document.activeElement);
    wrap.innerHTML = html;
    if (hadFocus) $('[data-kitchen-status]', wrap).focus();
  }

  const badge = (key, n, label) => {
    const b = $(`[data-badge="${key}"]`);
    b.hidden = !n;
    b.textContent = n;
    b.setAttribute('aria-label', label);
  };
  badge('ingredients', s.low, `${s.low} running low`);
  badge('expiry', s.expired + (s.urgent ?? 0), `${s.expired} expired`);
}

function setStatusOpen(open) {
  const btn = $('button[data-kitchen-status]');
  if (!btn) return;
  statusOpen = open;
  btn.setAttribute('aria-expanded', String(open));
  $('[data-status-menu]').hidden = !open;
  statusHtml = '';                    // the saved markup no longer matches; redraw next time
}

function setupStatusMenu() {
  const wrap = $('[data-kitchen-wrap]');
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('button[data-kitchen-status]')) {
      setStatusOpen(!statusOpen);
      if (statusOpen) $('[data-status-link]', wrap)?.focus();
    } else if (e.target.closest('[data-status-link]')) {
      setStatusOpen(false);
    }
  });
  document.addEventListener('click', (e) => {
    if (statusOpen && !wrap.contains(e.target)) setStatusOpen(false);
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && statusOpen) {
      e.stopPropagation();
      setStatusOpen(false);
      $('button[data-kitchen-status]').focus();
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && statusOpen) {
      const links = $$('[data-status-link]', wrap);
      const i = links.indexOf(document.activeElement);
      if (i === -1) return;
      e.preventDefault();
      links[(i + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length].focus();
    }
  });
}

async function poll() {
  // In a background tab, or while a form is open, only check in, so this person
  // still shows as Active in Team (and nothing refreshes underneath the form).
  if (document.hidden || $$('dialog[open]').length) {
    api.get('auth.php?action=ping').catch(() => {});
    return;
  }
  await refreshStatus();
  const panel = PANELS[current];
  if (panel?.live) await panel.refresh();
}

/* Admins: a red count on Team, and a notice when someone asks to reset their password. */
let seenResets = null;
function noticeResets(list) {
  if (!store.isAdmin()) return;
  const b = $('[data-badge="team"]');
  b.hidden = !list.length;
  b.textContent = list.length;
  b.setAttribute('aria-label', `${list.length} password reset request${list.length === 1 ? '' : 's'} waiting`);
  const onTeam = current === 'team';
  if (seenResets === null) {                       // first check after opening the dashboard
    if (list.length && !onTeam) {
      toast(list.length === 1 ? `${list[0].name} asked to reset their password.` : `${list.length} password reset requests are waiting for you.`,
        'notice', { label: 'Open Team', href: '#team' });
    }
  } else {
    for (const r of list) {
      if (seenResets.has(r.id)) continue;
      toast(`${r.name} asked to reset their password.`, 'notice', onTeam ? null : { label: 'Open Team', href: '#team' });
      if (onTeam) PANELS.team.refresh();
    }
  }
  seenResets = new Set(list.map((r) => r.id));
}

/* ---------------------------------------------------------------- header, menu, dialogs */
function paintDate() {
  const d = parseYmd(store.today);
  $('[data-today-en]').textContent = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase();
}

function setupShell() {
  // icons
  $$('.modal-close').forEach((b) => (b.innerHTML = icon('close')));
  $$('.nav-icon[data-icon], .topbar [data-icon]').forEach((n) => (n.innerHTML = icon(n.dataset.icon)));
  // one Log stock button, always in the same place at the top of every page
  $('[data-global-stock]').addEventListener('click', () => openStock(null, 'usage'));
  $('[data-open-nav]').innerHTML = icon('menu');

  paintDate();
  const userBtn = $('[data-user-btn]');
  userBtn.className = `avatar ${store.isAdmin() ? 'is-admin' : 'is-staff'}`;
  userBtn.innerHTML = avatarIcon(store.user.role);
  userBtn.setAttribute('aria-label', `Account menu: ${store.user.full_name}, ${store.isAdmin() ? 'admin' : 'staff'}`);
  $('[data-user-name]').textContent = store.user.full_name;
  $('[data-user-role]').textContent = `${store.user.role === 'admin' ? 'Admin' : 'Staff'}, @${store.user.username}`;
  $$('[data-admin-only]').forEach((n) => (n.hidden = !store.isAdmin()));

  // mobile navigation
  $('[data-open-nav]').addEventListener('click', () => document.body.classList.add('nav-open'));
  $('[data-close-nav]').addEventListener('click', () => document.body.classList.remove('nav-open'));

  // account menu
  const btn = $('[data-user-btn]');
  const menu = $('[data-user-menu]');
  const setMenu = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(menu.hidden); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); btn.focus(); } });

  menu.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    setMenu(false);
    if (action === 'logout') {
      try { await api.post('auth.php?action=logout'); } catch { /* leaving anyway */ }
      location.replace('login.html?out=1');
    }
    if (action === 'change-password') {
      const dlg = $('#dlg-password');
      $('form', dlg).reset();
      clearErrors($('form', dlg));
      openDialog(dlg);
    }
  });

  const pwForm = $('#dlg-password form');
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(pwForm);
    await withBusy($('[data-submit]', pwForm), async () => {
      try {
        const res = await api.post('auth.php?action=change-password', formValues(pwForm));
        closeDialog($('#dlg-password'));
        toast(res.message);
      } catch (err) {
        showErrors(pwForm, err);
      }
    });
  });
}

boot();
