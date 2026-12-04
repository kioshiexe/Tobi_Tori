// Notify supplier: pick what is running low, and the restock email writes itself.
// The usage forecast also ticks items that will run low soon, and suggests amounts
// that cover the next few days of use.
// Send it from the system (when email is set up), or open it in Gmail / the email app.
import { api } from '../api.js?v=2.19';
import { store, changed } from '../store.js?v=2.19';
import {
  $, $$, esc, qty, fmtQty, fmtDate, fmtWhen, toast, openDialog, closeDialog, formValues,
  clearErrors, showErrors, withBusy, confirmAction, panelHead, icon, lastsText, useRate, forecastTip, catDot,
} from '../ui.js?v=2.19';

const FINE_UNITS = ['kg', 'L'];          // amounts with decimals; everything else is counted whole
const LOW = ['out', 'low'];

let el;
let data = null;                         // { suppliers, requests, mail, restaurant, me }
let showAll = false;
const picks = new Map();                 // ingredient id -> { checked, qty }
const form = { supplierId: '', to: '', delivery: '', subject: '', body: '', copyMe: false };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
let subjectEdited = false;
let bodyEdited = false;

const supDlg = document.getElementById('dlg-supplier');
const supForm = $('form', supDlg);
const reqDlg = document.getElementById('dlg-request');
let viewing = null;

const panel = {
  id: 'supplier',
  crumb: 'Notify supplier',

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'supplier',
      icon: 'mail',
      title: 'Notify supplier',
      sub: 'Tick what to order, check the email that is written for you, then send it.',
      actions: `<button class="btn btn-outline" type="button" data-act="new-supplier">${icon('plus')} Add supplier</button>`,
    }) + `
      <div class="notify-grid">
        <section class="card notify-items" aria-labelledby="h-notify-items">
          <div class="card-head">
            <h2 id="h-notify-items">What to order</h2>
            <div class="right"><label class="switch"><input type="checkbox" data-show-all> Show all ingredients</label></div>
            <p class="sub" data-items-sub>Low and out-of-stock items are ticked for you. Change the amounts if needed.</p>
          </div>
          <div class="table-wrap"><table class="table order-table">
            <thead><tr>
              <th scope="col" class="pick"><span class="sr-only">Order</span></th>
              <th scope="col">Ingredient</th>
              <th scope="col">Stock now</th>
              <th scope="col" class="order">Order amount</th>
            </tr></thead>
            <tbody data-order-rows><tr><td colspan="4" class="loading">Loading…</td></tr></tbody>
          </table></div>
          <div class="order-space" data-order-space hidden>
            <p>Only items that are low, out of stock or will run low soon are listed.<br>Need something else?
              <button class="btn btn-text" type="button" data-act="show-all">Show all ingredients</button></p>
          </div>
          <div class="order-foot">
            <div class="field deliver-field">
              <label for="nt-delivery">Deliver by</label>
              <input class="input" id="nt-delivery" type="date" data-delivery>
              <p class="field-hint">Optional. Adds "please deliver on or before…" to the email.</p>
            </div>
            <p class="order-count" data-order-count></p>
          </div>
        </section>

        <section class="card notify-mail" aria-labelledby="h-notify-mail">
          <div class="card-head"><h2 id="h-notify-mail">The email</h2>
            <p class="sub">Check it, change anything you like, then send.</p></div>
          <div class="notify-body">
            <p class="mail-status" data-mail-status></p>
            <p class="form-alert" data-mail-alert hidden></p>
            <div class="field">
              <label for="nt-to">Send to<span class="req">•</span></label>
              <input class="input" id="nt-to" type="email" maxlength="120" placeholder="supplier@gmail.com" autocomplete="off" data-to>
              <p class="field-hint">Any email address, like a Gmail address. Picking a saved supplier below fills it in.</p>
            </div>
            <div class="field">
              <label for="nt-supplier">Saved supplier</label>
              <div class="supplier-pick">
                <select class="select" id="nt-supplier" data-supplier></select>
                <button class="btn btn-outline" type="button" data-act="edit-supplier" data-tip="Edit this supplier">Edit</button>
                <button class="btn btn-outline" type="button" data-act="save-supplier" data-tip="Save the email above as a supplier">${icon('plus')} Save supplier</button>
              </div>
              <p class="field-hint" data-supplier-info>Optional.</p>
            </div>
            <div class="field">
              <label for="nt-subject">Subject</label>
              <input class="input" id="nt-subject" maxlength="200" data-subject>
            </div>
            <div class="field msg-field">
              <div class="label-row"><label for="nt-body">Message</label>
                <button class="btn btn-text btn-sm" type="button" data-act="rewrite" hidden>${icon('undo')} Rewrite from the list</button></div>
              <textarea class="textarea mail-text" id="nt-body" rows="9" maxlength="8000" data-body></textarea>
              <p class="field-hint" data-body-hint>Written from the ticked items. It updates as you change them, until you type in it.</p>
            </div>
            <label class="switch" data-copy-row hidden><input type="checkbox" data-copy-me> <span data-copy-label>Send me a copy</span></label>
            <div class="mail-actions" data-mail-actions></div>
          </div>
        </section>
      </div>

      <section class="card" aria-labelledby="h-notify-history">
        <div class="card-head"><h2 id="h-notify-history">Restock requests</h2>
          <p class="sub" data-requests-sub>The last 30 emails sent from here or opened in Gmail.</p></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th scope="col">Date &amp; time</th><th scope="col">Supplier</th><th scope="col">Items</th>
            <th scope="col">By</th><th scope="col">How</th><th scope="col" class="actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody data-requests></tbody>
        </table></div>
      </section>`;

    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onInput);
    supForm.addEventListener('submit', saveSupplier);
    $('[data-remove]', supDlg).addEventListener('click', removeSupplier);
    $('[data-reuse]', reqDlg).addEventListener('click', reuseRequest);
    $('[data-delete-request]', reqDlg).addEventListener('click', () => deleteRequest(viewing));
  },

  async show() {
    await this.refresh();
  },

  async refresh() {
    try {
      const [d] = await Promise.all([api.get('suppliers.php'), store.ingredients.length ? null : store.loadIngredients()]);
      data = d;
    } catch (err) {
      $('[data-order-rows]', el).innerHTML = `<tr><td colspan="4"><div class="empty"><strong>Couldn’t load suppliers.</strong><span>${esc(err.message)}</span></div></td></tr>`;
      return;
    }
    if (form.supplierId && !data.suppliers.some((s) => String(s.id) === form.supplierId)) form.supplierId = '';
    if (!form.supplierId && !form.to && data.suppliers.length === 1) form.supplierId = String(data.suppliers[0].id);
    if (supplier() && !form.to) form.to = supplier().email;
    renderItems();
    renderMailCard();
    renderHistory();
    writeEmail();
  },
};
export default panel;

/* ---------------------------------------------------------------- items */
/** Forecast-based when there is enough usage history, otherwise up to the target stock. */
function suggested(i) {
  const f = i.forecast;
  const need = f?.state === 'ok' && f.order > 0 ? f.order
    : i.target_stock > 0 ? i.target_stock - i.on_hand : Math.max(i.reorder_point * 2 - i.on_hand, i.reorder_point);
  const fine = FINE_UNITS.includes(i.unit);
  const q = Math.max(need, 0);
  const rounded = fine ? Math.round(q * 100) / 100 : Math.ceil(q);
  return rounded > 0 ? rounded : 1;
}

const soon = (i) => Boolean(i.forecast?.low_soon);
const needed = (i) => LOW.includes(i.status) || soon(i);

function pickFor(i) {
  if (!picks.has(i.id)) picks.set(i.id, { checked: needed(i), qty: suggested(i) });
  return picks.get(i.id);
}

function visibleItems() {
  const rank = (i) => (i.status === 'out' ? 0 : i.status === 'low' ? 1 : soon(i) ? 2 : 3);
  return store.ingredients
    .filter((i) => showAll || needed(i) || picks.get(i.id)?.checked)
    .slice()
    .sort((a, b) => rank(a) - rank(b) || (soon(a) && soon(b) ? a.forecast.low_in - b.forecast.low_in : 0) || a.name.localeCompare(b.name));
}

/** How long the stock lasts once this order arrives ("Then lasts about 12 days"), from the forecast. */
function whyText(i, amount) {
  const f = i.forecast;
  if (f?.state !== 'ok' || !(f.daily > 0)) return '';
  return `Then lasts ${lastsText((Math.max(0, i.on_hand) + Math.max(0, Number(amount) || 0)) / f.daily)}`;
}

/** Ticked items with an amount, in the order shown. */
function chosen() {
  return visibleItems()
    .map((i) => ({ i, p: pickFor(i) }))
    .filter(({ p }) => p.checked && Number(p.qty) > 0)
    .map(({ i, p }) => ({ ingredient_id: i.id, name: i.name, quantity: Number(p.qty), unit: i.unit }));
}

const STATUS = {
  out: '<span class="pill pill-out">Out of stock</span>',
  low: '<span class="pill pill-low">Low stock</span>',
  over: '<span class="pill pill-over">Overstocked</span>',
  in_range: '<span class="pill pill-ok">In range</span>',
};

function renderItems() {
  const body = $('[data-order-rows]', el);
  const list = visibleItems();
  const lowCount = store.ingredients.filter((i) => LOW.includes(i.status)).length;
  const soonCount = store.ingredients.filter(soon).length;
  $('[data-show-all]', el).checked = showAll;
  // a short list leaves room under the table: use it to point to "Show all ingredients"
  $('[data-order-space]', el).hidden = showAll || !list.length || list.length > 5;
  const parts = [];
  if (lowCount) parts.push(`${lowCount} ${lowCount === 1 ? 'is' : 'are'} low or out of stock`);
  if (soonCount) parts.push(`${soonCount} will run low within ${store.planDays} days`);
  $('[data-items-sub]', el).textContent = parts.length
    ? `${parts.join(' and ')}. They're ticked, with amounts that cover about ${store.planDays} days of use. Change them if needed.`
    : 'Nothing is low or about to run low. Show all ingredients to order something anyway.';

  if (!store.ingredients.length) {
    body.innerHTML = `<tr><td colspan="4"><div class="empty"><strong>No ingredients yet.</strong><span>Add ingredients first, then come back to order more.</span></div></td></tr>`;
    return;
  }
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="4"><div class="empty"><strong>Nothing is running low.</strong>
      <span>Every ingredient is above its reorder point.</span>
      <button class="btn btn-outline btn-sm" type="button" data-act="show-all">Show all ingredients</button></div></td></tr>`;
    return;
  }
  body.innerHTML = list.map((i) => {
    const p = pickFor(i);
    const fine = FINE_UNITS.includes(i.unit);
    return `<tr class="${p.checked ? 'is-picked' : ''}" data-row="${i.id}">
      <td class="pick"><input type="checkbox" class="check" data-pick="${i.id}" ${p.checked ? 'checked' : ''} aria-label="Order ${esc(i.name)}"></td>
      <td><div class="item-name">${catDot(i.category_id, i.category)}${esc(i.name)}</div><div class="item-sub">${esc(i.category)}</div></td>
      <td>${statusPill(i)}
        <div class="item-sub nowrap">${esc(qty(i.on_hand, i.unit))} on hand · reorder at ${fmtQty(i.reorder_point)}</div>
        ${i.forecast?.state === 'ok' ? `<div class="item-sub nowrap"><span tabindex="0" data-tip="${esc(forecastTip(i.forecast, i.unit, store.forecastDays))}">Uses ${useRate(i.forecast, i.unit)}</span></div>` : ''}</td>
      <td class="order"><div class="with-unit">
        <input class="input" type="number" min="0" step="${fine ? '0.01' : '1'}" inputmode="decimal" value="${p.qty}" data-qty="${i.id}" aria-label="Amount of ${esc(i.name)} to order" ${p.checked ? '' : 'disabled'}>
        <span class="unit">${esc(i.unit)}</span></div>
        <small class="order-why" data-why="${i.id}">${whyText(i, p.qty)}</small></td>
    </tr>`;
  }).join('');
}

function statusPill(i) {
  if (soon(i) && !LOW.includes(i.status)) {
    const f = i.forecast;
    return `<span class="pill pill-soon">${f.low_in < 1 ? 'Low within a day' : `Low in ${lastsText(f.low_in)}`}</span>`;
  }
  return STATUS[i.status] || '';
}

/* ---------------------------------------------------------------- the email */
function supplier() {
  return data?.suppliers.find((s) => String(s.id) === form.supplierId) || null;
}

function renderMailCard() {
  const ready = data.mail.ready;
  const gmail = data.restaurant.gmail;
  const status = $('[data-mail-status]', el);
  status.innerHTML = ready
    ? `${icon('check')} <span>Emails are sent from <b>${esc(data.mail.from)}</b>.</span>`
    : gmail
      ? `${icon('mail')} <span><b>Open in Gmail</b> opens this email in <b>${esc(gmail)}</b>, ready to go. Check it there and press Send.
         Sign in to that Gmail in this browser the first time.</span>`
      : `${icon('mail')} <span><b>Open in Gmail</b> opens this email in your Gmail, ready to go. Check it there and press Send.</span>`;
  status.classList.toggle('is-ready', ready);
  status.classList.toggle('is-gmail', !ready);

  // With direct sending set up, "Send email" is the main button; otherwise "Open in Gmail" is.
  const btn = (act, label, ico, cls) => `<button class="btn ${cls}" type="button" data-act="${act}">${icon(ico)} ${label}</button>`;
  const gmailLabel = 'Open in Gmail';
  $('[data-mail-actions]', el).innerHTML = ready
    ? `${btn('send', 'Send email', 'send', 'btn-primary')}${btn('gmail', gmailLabel, 'external', 'btn-outline')}${btn('copy', 'Copy', 'copy', 'btn-outline')}`
    : `${btn('gmail', gmailLabel, 'external', 'btn-primary')}${btn('copy', 'Copy', 'copy', 'btn-outline')}`;

  const sel = $('[data-supplier]', el);
  sel.innerHTML = '<option value="">None (just the email above)</option>' +
    data.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  sel.value = form.supplierId;
  sel.disabled = !data.suppliers.length;
  $('[data-to]', el).value = form.to;
  $('[data-act="edit-supplier"]', el).disabled = !form.supplierId;
  paintSupplierInfo();

  $('[data-delivery]', el).min = store.today;
  $('[data-delivery]', el).value = form.delivery;
  const copyRow = $('[data-copy-row]', el);
  const myEmail = data.me.email;
  copyRow.hidden = !ready || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(myEmail);
  $('[data-copy-label]', el).textContent = `Send me a copy (${myEmail})`;
  $('[data-copy-me]', el).checked = form.copyMe;
}

function paintSupplierInfo() {
  const s = supplier();
  $('[data-supplier-info]', el).innerHTML = !data.suppliers.length
    ? 'Optional. Use <b>Save supplier</b> to keep this email for next time and greet them by name.'
    : s ? [esc(s.email), s.phone && esc(s.phone), s.notes && `Supplies: ${esc(s.notes)}`].filter(Boolean).join(' · ')
      : 'Optional. Pick one to fill in the email and greet them by name.';
}

function longDate(ymd) {
  return fmtDate(ymd, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }, false);
}

/** The automatic subject and message, from the ticked items and the supplier. */
function template() {
  const r = data.restaurant;
  const shop = [r.name, r.branch].filter(Boolean).join(' – ');
  const s = supplier();
  const items = chosen();
  const greet = s ? `Good day, ${s.contact_person || s.name},` : 'Good day,';
  const lines = items.length
    ? items.map((it, n) => `  ${n + 1}. ${it.name} – ${fmtQty(it.quantity)} ${it.unit}`).join('\n')
    : '  (tick the items to order)';
  const sign = [data.me.full_name, shop, r.address, r.phone].filter(Boolean).join('\n');
  return {
    subject: `Restock request – ${shop} – ${fmtDate(store.today, { month: 'short', day: 'numeric', year: 'numeric' }, false)}`,
    body: `${greet}\n\n`
      + `${shop} would like to order the following item${items.length === 1 ? '' : 's'}:\n\n${lines}\n\n`
      + (form.delivery ? `Please deliver on or before ${longDate(form.delivery)}.\n\n` : '')
      + 'Kindly reply to confirm availability, the total price, and the delivery schedule.\n\n'
      + `Thank you,\n${sign}`,
  };
}

function writeEmail() {
  if (!data) return;
  const n = chosen().length;
  $('[data-order-count]', el).textContent = n ? `${n} item${n === 1 ? '' : 's'} in the email` : 'No items ticked yet';
  const t = template();
  if (!subjectEdited) form.subject = t.subject;
  if (!bodyEdited) form.body = t.body;
  $('[data-subject]', el).value = form.subject;
  const ta = $('[data-body]', el);
  if (ta.value !== form.body) ta.value = form.body;
  $('[data-act="rewrite"]', el).hidden = !(subjectEdited || bodyEdited);
  $('[data-body-hint]', el).textContent = bodyEdited
    ? 'You changed the message, so it no longer updates from the list. Use “Rewrite from the list” to start over.'
    : 'Written from the ticked items. It updates as you change them, until you type in it.';
}

/* ---------------------------------------------------------------- events */
function onInput(e) {
  const t = e.target;
  if (t.matches('[data-pick]')) {
    const p = picks.get(Number(t.dataset.pick));
    p.checked = t.checked;
    const row = t.closest('tr');
    row.classList.toggle('is-picked', t.checked);
    $('[data-qty]', row).disabled = !t.checked;
    writeEmail();
  } else if (t.matches('[data-qty]')) {
    const id = Number(t.dataset.qty);
    picks.get(id).qty = t.value === '' ? 0 : Number(t.value);
    const why = $(`[data-why="${id}"]`, el);
    if (why) why.textContent = whyText(store.ingredient(id), picks.get(id).qty);
    writeEmail();
  } else if (t.matches('[data-show-all]') && e.type === 'change') {
    showAll = t.checked;
    renderItems();
    writeEmail();
  } else if (t.matches('[data-supplier]') && e.type === 'change') {
    form.supplierId = t.value;
    const s = supplier();
    if (s) { form.to = s.email; $('[data-to]', el).value = s.email; }
    $('[data-act="edit-supplier"]', el).disabled = !form.supplierId;
    paintSupplierInfo();
    writeEmail();
  } else if (t.matches('[data-to]') && e.type === 'input') {
    form.to = t.value.trim();
    const s = supplier();
    if (s && s.email.toLowerCase() !== form.to.toLowerCase()) {
      // a different address than the saved supplier's: send to just this email
      form.supplierId = '';
      $('[data-supplier]', el).value = '';
      $('[data-act="edit-supplier"]', el).disabled = true;
      paintSupplierInfo();
      writeEmail();
    }
  } else if (t.matches('[data-delivery]')) {
    form.delivery = t.value;
    writeEmail();
  } else if (t.matches('[data-subject]') && e.type === 'input') {
    form.subject = t.value;
    subjectEdited = true;
    $('[data-act="rewrite"]', el).hidden = false;
  } else if (t.matches('[data-body]') && e.type === 'input') {
    form.body = t.value;
    if (!bodyEdited) { bodyEdited = true; writeEmail(); }
  } else if (t.matches('[data-copy-me]')) {
    form.copyMe = t.checked;
  }
}

function onClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'new-supplier') openSupplier(null);
  if (act === 'save-supplier') openSupplier(null, form.to);
  if (act === 'delete-request') deleteRequest(data.requests.find((r) => r.id === Number(b.dataset.id)));
  if (act === 'edit-supplier') openSupplier(supplier());
  if (act === 'show-all') { showAll = true; renderItems(); writeEmail(); }
  if (act === 'rewrite') { subjectEdited = false; bodyEdited = false; writeEmail(); }
  if (act === 'send') sendEmail(b);
  if (act === 'gmail' || act === 'mailapp') openElsewhere(act);
  if (act === 'copy') copyEmail();
  if (act === 'view') openRequest(data.requests.find((r) => r.id === Number(b.dataset.id)));
}

/** Checks before sending; shows what is missing. Returns the request or null. */
function ready() {
  const alert = $('[data-mail-alert]', el);
  const s = supplier();
  const items = chosen();
  const to = form.to.trim();
  const problem = !to ? 'Type the email address to send to.'
    : !EMAIL_RE.test(to) ? `“${to}” doesn’t look like an email address.`
    : !items.length ? 'Tick at least one item and give it an amount.'
    : !form.subject.trim() ? 'Write a subject.'
    : !form.body.trim() ? 'Write the message.'
    : '';
  alert.hidden = !problem;
  alert.textContent = problem;
  if (problem) {
    alert.className = 'form-alert';
    (!to || !EMAIL_RE.test(to) ? $('[data-to]', el) : $('[data-subject]', el)).focus();
    return null;
  }
  return { supplier_id: s ? s.id : null, to_email: to, subject: form.subject.trim(), body: form.body, items, label: s ? s.name : to };
}

async function sendEmail(btn) {
  const req = ready();
  if (!req) return;
  const n = req.items.length;
  const ok = await confirmAction({
    title: `Send to ${req.label}?`,
    message: `The restock request for ${n} item${n === 1 ? '' : 's'} will be emailed to ${req.to_email} now.`,
    confirmLabel: 'Send email',
    seal: 'send',
  });
  if (!ok) return;
  await withBusy(btn, async () => {
    try {
      const res = await api.post('suppliers.php?action=send', { ...req, label: undefined, copy_me: form.copyMe });
      toast(res.message);
      subjectEdited = false;
      bodyEdited = false;
      await changed();
    } catch (err) {
      const alert = $('[data-mail-alert]', el);
      alert.className = 'form-alert';
      alert.textContent = err.fields && Object.values(err.fields)[0] || err.message;
      alert.hidden = false;
    }
  });
}

/** Gmail or the email app: open the ready-made email there, and keep a note of it here. */
function openElsewhere(act) {
  const req = ready();
  if (!req) return;
  const enc = encodeURIComponent;
  if (act === 'gmail') {
    // authuser picks the restaurant's Gmail when the browser is signed in to more than one Google account
    const as = data.restaurant.gmail ? `authuser=${enc(data.restaurant.gmail)}&` : '';
    const url = `https://mail.google.com/mail/?${as}view=cm&fs=1&to=${enc(req.to_email)}&su=${enc(req.subject)}&body=${enc(req.body)}`;
    window.open(url, '_blank', 'noopener');
  } else {
    location.href = `mailto:${req.to_email}?subject=${enc(req.subject)}&body=${enc(req.body.replace(/\n/g, '\r\n'))}`;
  }
  api.post('suppliers.php?action=log', { ...req, label: undefined, method: act === 'gmail' ? 'gmail' : 'email_app' })
    .then((res) => { toast(res.message); return changed(); })
    .catch((err) => toast(err.message, 'error'));
}

async function copyEmail() {
  const text = `${form.to ? `To: ${form.to}\n` : ''}Subject: ${form.subject}\n\n${form.body}`;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('Email copied. Paste it into any email app.');
}

/* ---------------------------------------------------------------- history */
const HOW = {
  sent: '<span class="pill pill-ok">Sent</span>',
  gmail: '<span class="pill pill-neutral no-dot">Opened in Gmail</span>',
  email_app: '<span class="pill pill-neutral no-dot">Opened in email app</span>',
};

function itemsText(items, max = 3) {
  const parts = items.map((it) => `${it.name} ${qty(it.quantity, it.unit)}`);
  return parts.length > max ? `${parts.slice(0, max).join(', ')} +${parts.length - max} more` : parts.join(', ');
}

function renderHistory() {
  $('[data-requests]', el).innerHTML = data.requests.length ? data.requests.map((r) => `<tr>
      <td class="nowrap">${esc(fmtWhen(r.created_at))}</td>
      <td><div class="item-name">${esc(r.supplier_name)}</div><div class="item-sub">${esc(r.supplier_email)}</div></td>
      <td>${esc(itemsText(r.items))}</td>
      <td>${esc(r.sent_by_name || 'Removed account')}</td>
      <td>${HOW[r.method] || ''}</td>
      <td class="actions"><button class="btn btn-text" type="button" data-act="view" data-id="${r.id}">View</button>${store.isAdmin()
        ? `<button class="btn btn-text danger" type="button" data-act="delete-request" data-id="${r.id}">Delete</button>` : ''}</td>
    </tr>`).join('')
    : `<tr><td colspan="6"><div class="empty"><strong>No restock requests yet.</strong><span>Emails you send or open in Gmail show up here.</span></div></td></tr>`;
}

function openRequest(r) {
  if (!r) return;
  viewing = r;
  $('[data-title]', reqDlg).textContent = r.subject;
  $('[data-subtitle]', reqDlg).textContent = `${fmtWhen(r.created_at)} · ${r.sent_by_name || 'Removed account'}`;
  $('[data-meta]', reqDlg).innerHTML = `
    <dt>To</dt><dd>${esc(r.supplier_name)} &lt;${esc(r.supplier_email)}&gt;</dd>
    <dt>How</dt><dd>${HOW[r.method] || ''}</dd>
    <dt>Items</dt><dd>${esc(itemsText(r.items, 99))}</dd>`;
  $('[data-body]', reqDlg).textContent = r.body;
  $('[data-reuse]', reqDlg).hidden = !r.items.some((it) => store.ingredient(it.ingredient_id));
  $('[data-delete-request]', reqDlg).hidden = !store.isAdmin();
  openDialog(reqDlg);
}

/** Admins only: remove a request from the history (the email itself is not unsent). */
async function deleteRequest(r) {
  if (!r) return;
  const ok = await confirmAction({
    title: 'Delete this restock request?',
    message: `The ${fmtWhen(r.created_at)} request to ${r.supplier_name} is removed from the history. An email that was already sent stays in the supplier's inbox.`,
    confirmLabel: 'Delete request',
    danger: true,
    seal: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api.del(`suppliers.php?request=${r.id}`);
    toast(res.message);
    if (reqDlg.open) closeDialog(reqDlg);
    await panel.refresh();
  } catch (err) {
    toast(err.message, 'error');
  }
}

/** Tick the same items and amounts again, for the same supplier. */
function reuseRequest() {
  if (!viewing) return;
  for (const p of picks.values()) p.checked = false;
  for (const it of viewing.items) {
    const i = store.ingredient(it.ingredient_id);
    if (i) picks.set(i.id, { checked: true, qty: it.quantity });
  }
  form.supplierId = viewing.supplier_id && data.suppliers.some((s) => s.id === viewing.supplier_id) ? String(viewing.supplier_id) : '';
  form.to = viewing.supplier_email;
  subjectEdited = false;
  bodyEdited = false;
  closeDialog(reqDlg);
  renderItems();
  renderMailCard();
  writeEmail();
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast('Items ticked again. Check the amounts, then send.');
}

/* ---------------------------------------------------------------- suppliers */
function openSupplier(s, email = '') {
  supForm.reset();
  clearErrors(supForm);
  supForm.dataset.id = s ? s.id : '';
  $('[data-title]', supDlg).textContent = s ? `Edit ${s.name}` : 'Add supplier';
  $('[data-remove]', supDlg).hidden = !s || !store.isAdmin();
  if (s) {
    for (const k of ['name', 'contact_person', 'email', 'phone', 'notes']) supForm[k].value = s[k] || '';
  } else if (email) {
    supForm.email.value = email;                    // "Save supplier" keeps the address typed in Send to
  }
  openDialog(supDlg);
}

async function saveSupplier(e) {
  e.preventDefault();
  clearErrors(supForm);
  const id = supForm.dataset.id;
  await withBusy($('[data-submit]', supDlg), async () => {
    try {
      const res = id ? await api.put(`suppliers.php?id=${id}`, formValues(supForm)) : await api.post('suppliers.php', formValues(supForm));
      closeDialog(supDlg);
      toast(res.message);
      form.supplierId = String(res.id);
      form.to = supForm.email.value.trim().toLowerCase();
      await panel.refresh();
    } catch (err) {
      showErrors(supForm, err);
    }
  });
}

async function removeSupplier() {
  const s = data.suppliers.find((x) => String(x.id) === supForm.dataset.id);
  if (!s) return;
  const ok = await confirmAction({
    title: `Remove ${s.name}?`,
    message: 'Past restock requests stay in the history. You can add the supplier again later.',
    confirmLabel: 'Remove supplier',
    danger: true,
    seal: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api.del(`suppliers.php?id=${s.id}`);
    closeDialog(supDlg);
    toast(res.message);
    if (form.supplierId === String(s.id)) form.supplierId = '';
    await panel.refresh();
  } catch (err) {
    toast(err.message, 'error');
  }
}
