// Team (admins only): who can log in, who is signed in right now, and password reset requests.
// Ingredient categories are managed in Ingredient tracking → Categories.
import { api } from '../api.js?v=2.19';
import { store, changed } from '../store.js?v=2.19';
import {
  $, esc, toast, openDialog, closeDialog, formValues, clearErrors, showErrors, withBusy,
  confirmAction, panelHead, icon, avatar, fmtWhen, fmtTime, parseDateTime,
} from '../ui.js?v=2.19';

let el;
let users = [];
let requests = [];
let activeMinutes = 3;

const userDlg = document.getElementById('dlg-user');
const userForm = $('form', userDlg);
const codeDlg = document.getElementById('dlg-reset-code');

const panel = {
  id: 'team',
  crumb: 'Team',
  adminOnly: true,
  live: true,            // refresh every 30 seconds: who is active, new reset requests

  mount(root) {
    el = root;
    el.innerHTML = panelHead({
      id: 'team',
      icon: 'users',
      title: 'Team',
      sub: 'Accounts, who is signed in right now, and password reset requests.',
      actions: `<button class="btn btn-primary" type="button" data-act="new-user">${icon('plus')} Create account</button>`,
    }) + `
      <section class="card" data-requests-card>
        <div class="card-head">
          <h2>Password reset requests</h2>
          <div class="right"><span class="count-tag neutral" data-req-count>0 waiting</span></div>
          <p class="sub">Approve only when you know it is really them. Approving makes a one-time 6-digit code.</p>
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th scope="col">Person</th><th scope="col">Asked</th><th scope="col">From</th><th scope="col">Status</th><th scope="col" class="actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody data-reset-requests><tr><td colspan="5" class="loading">Loading requests…</td></tr></tbody>
        </table></div>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>Accounts</h2>
          <div class="right"><span class="count-tag neutral" data-online></span></div>
          <p class="sub" data-accounts-sub>Active means signed in on a phone or computer right now.</p>
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Last seen</th><th scope="col" class="num">Entries</th><th scope="col" class="actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody data-users><tr><td colspan="6" class="loading">Loading accounts…</td></tr></tbody>
        </table></div>
      </section>`;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = Number(b.dataset.id);
      const req = requests.find((r) => r.id === id);
      if (b.dataset.act === 'new-user') openUser(null);
      if (b.dataset.act === 'edit-user') openUser(users.find((u) => u.id === id));
      if (b.dataset.act === 'approve' && req) approve(req, false);
      if (b.dataset.act === 'new-code' && req) approve(req, true);
      if (b.dataset.act === 'decline' && req) decline(req);
      if (b.dataset.act === 'edit-req' && req) openUser(users.find((u) => u.id === req.user_id));
      if (b.dataset.act === 'remove-req' && req) removeRequest(req);
    });

    userForm.addEventListener('submit', saveUser);
    $('[data-remove]', userDlg).addEventListener('click', removeUser);
    $('[data-copy-code]', codeDlg).addEventListener('click', async (e) => {
      try {
        await navigator.clipboard.writeText(codeDlg.dataset.code || '');
        e.currentTarget.textContent = 'Copied';
      } catch {
        toast('Copy didn’t work here. Read the code out instead.', 'error');
      }
    });
  },

  async show() {
    await this.refresh();
  },

  async refresh() {
    try {
      const d = await api.get('users.php');
      users = d.users;
      requests = d.requests || [];
      activeMinutes = d.active_minutes || 3;
    } catch (err) {
      $('[data-users]', el).innerHTML = `<tr><td colspan="6"><div class="empty"><strong>Couldn’t load accounts.</strong><span>${esc(err.message)}</span></div></td></tr>`;
      return;
    }
    renderRequests();
    renderUsers();
  },
};

const person = (name, role, sub1, sub2 = '', me = false) => `<div class="person">${avatar(role)}
  <div><b>${esc(name)}</b>${me ? ' <span class="item-sub">(you)</span>' : ''}<small>${esc(sub1)}</small>${sub2 ? `<small>${esc(sub2)}</small>` : ''}</div></div>`;

/* ---------------------------------------------------------------- reset requests */
function renderRequests() {
  const waiting = requests.filter((r) => r.status === 'pending' && !r.is_me).length;
  const tag = $('[data-req-count]', el);
  tag.textContent = `${waiting} waiting`;
  tag.classList.toggle('neutral', !waiting);
  tag.classList.toggle('warn', Boolean(waiting));

  const body = $('[data-reset-requests]', el);
  if (!requests.length) {
    body.innerHTML = `<tr><td colspan="5"><div class="empty compact">${icon('key')}<span>No reset requests right now. New ones show up here, and you get a notice on any page.</span></div></td></tr>`;
    return;
  }
  body.innerHTML = requests.map((r) => {
    let status;
    let acts;
    if (r.status === 'pending') {
      status = r.is_me
        ? '<span class="pill pill-neutral">Waiting for another admin</span>'
        : '<span class="pill pill-wait">Waiting for you</span>';
      acts = r.is_me ? '' : `
        <button class="btn btn-primary btn-sm" type="button" data-act="approve" data-id="${r.id}">${icon('check')} Approve</button>
        <button class="btn btn-text danger" type="button" data-act="decline" data-id="${r.id}">Decline</button>`;
    } else if (r.status === 'used') {
      status = `<span class="pill pill-done">Password changed</span><small class="cell-sub">${esc(fmtWhen(r.used_at))}${r.handled_by ? `, approved by ${esc(r.handled_by)}` : ''}</small>`;
      acts = `
        <button class="btn btn-text" type="button" data-act="edit-req" data-id="${r.id}" data-tip="Open ${esc(r.full_name)}’s account">Edit</button>
        <button class="btn btn-text danger" type="button" data-act="remove-req" data-id="${r.id}" data-tip="Clear this finished request from the list">Remove</button>`;
    } else {
      status = `<span class="pill pill-ok">Code made</span><small class="cell-sub">Works until ${esc(fmtTime(parseDateTime(r.expires_at)))}${r.handled_by ? `, approved by ${esc(r.handled_by)}` : ''}</small>`;
      acts = r.is_me ? '' : `
        <button class="btn btn-outline btn-sm" type="button" data-act="new-code" data-id="${r.id}">New code</button>
        <button class="btn btn-text danger" type="button" data-act="decline" data-id="${r.id}">Cancel</button>`;
    }
    return `<tr class="${r.status === 'pending' && !r.is_me ? 'is-waiting' : ''}${r.status === 'used' ? ' is-done' : ''}">
      <td>${person(r.full_name, r.role, r.email, '', r.is_me)}</td>
      <td class="nowrap">${esc(fmtWhen(r.created_at))}</td>
      <td class="nowrap">${esc(r.device || 'Unknown device')}</td>
      <td><div class="status-cell">${status}</div></td>
      <td class="actions row-actions">${acts}</td>
    </tr>`;
  }).join('');
}

async function approve(r, again) {
  const first = r.full_name.split(' ')[0];
  const ok = await confirmAction({
    title: again ? `Make a new code for ${r.full_name}?` : `Approve the reset for ${r.full_name}?`,
    message: again
      ? 'The code made before stops working. Give the new one to them.'
      : `Only approve it if you know ${first} asked for it, for example they told you in person or called you. This makes a one-time 6-digit code that ${first} needs to set a new password.`,
    confirmLabel: again ? 'Make a new code' : 'Approve and make code',
    seal: 'key',
  });
  if (!ok) return;
  try {
    const res = await api.post(`users.php?action=approve-reset&id=${r.id}`);
    showCode(res);
    await panel.refresh();
  } catch (err) {
    toast(err.message, 'error');
    await panel.refresh();
  }
}

async function decline(r) {
  const approved = r.status === 'approved';
  const ok = await confirmAction({
    title: approved ? `Cancel ${r.full_name}’s code?` : `Decline the request from ${r.full_name}?`,
    message: approved
      ? 'The code stops working right away. They can send a new request if they still need one.'
      : 'No code is made and the request closes. If they really forgot their password, they can send a new request.',
    confirmLabel: approved ? 'Cancel the code' : 'Decline request',
    danger: true,
    seal: 'close',
  });
  if (!ok) return;
  try {
    const res = await api.post(`users.php?action=decline-reset&id=${r.id}`);
    toast(res.message);
  } catch (err) {
    toast(err.message, 'error');
  }
  await panel.refresh();
}

/** A finished request (the password was changed): clear it from the list. */
async function removeRequest(r) {
  const ok = await confirmAction({
    title: `Remove ${r.full_name}’s request?`,
    message: 'Their new password stays as it is. This only clears the finished request from this list.',
    confirmLabel: 'Remove request',
    danger: true,
    seal: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api.post(`users.php?action=remove-reset&id=${r.id}`);
    toast(res.message);
  } catch (err) {
    toast(err.message, 'error');
  }
  await panel.refresh();
}

/** After approving: the code to hand over (or where it was emailed). */
function showCode(res) {
  const first = res.name.split(' ')[0];
  const until = fmtTime(parseDateTime(res.expires_at));
  $('[data-title]', codeDlg).textContent = `Reset approved for ${res.name}`;
  $('[data-subtitle]', codeDlg).textContent = res.emailed ? `Code emailed to ${res.email}` : 'Give this code to them';
  const box = $('[data-code-box]', codeDlg);
  box.hidden = !res.code;
  $('[data-copy-code]', codeDlg).hidden = !res.code;
  $('[data-copy-code]', codeDlg).textContent = 'Copy code';
  codeDlg.dataset.code = res.code || '';
  if (res.code) {
    $('[data-code]', codeDlg).textContent = `${res.code.slice(0, 3)} ${res.code.slice(3)}`;
    $('[data-until]', codeDlg).textContent = `Works until ${until}, one time only`;
  }
  $('[data-code-help]', codeDlg).textContent = res.emailed
    ? `${first} got the 6-digit code by email. It works until ${until}. They enter it on the Reset password page with their new password.`
    : `Tell ${first} this code in person or by message. They enter it on the Reset password page with their new password. Don’t share it with anyone else.`;
  openDialog(codeDlg);
}

/* ---------------------------------------------------------------- accounts */
function renderUsers() {
  const online = users.filter((u) => u.online).length;
  $('[data-online]', el).textContent = `${online} of ${users.length} active now`;
  $('[data-online]', el).classList.toggle('ok', online > 0);
  $('[data-users]', el).innerHTML = users.map((u) => {
    let status;
    let seen;
    if (!u.is_active) {
      status = '<span class="pill pill-neutral no-dot">Turned off</span>';
      seen = u.last_seen_at || u.last_login_at;
      seen = seen ? esc(fmtWhen(seen)) : '<span class="item-sub">Never</span>';
    } else if (u.online) {
      const n = Math.max(u.devices.length, 1);
      const where = u.devices.length ? u.devices.join('<br>') : 'This device';
      status = '<span class="pill pill-ok">Active</span>';
      seen = `<span data-tip="${esc(where)}">Now<small class="cell-sub">${n === 1 ? esc(u.devices[0] || 'This device') : `On ${n} devices`}</small></span>`;
    } else {
      status = '<span class="pill pill-later">Inactive</span>';
      const last = u.last_seen_at || u.last_login_at;
      seen = last ? esc(fmtWhen(last)) : '<span class="item-sub">Never</span>';
    }
    return `<tr>
      <td>${person(u.full_name, u.role, `@${u.username}`, u.email, u.is_me)}</td>
      <td>${u.role === 'admin' ? '<span class="pill pill-over no-dot">Admin</span>' : '<span class="pill pill-neutral no-dot">Staff</span>'}</td>
      <td>${status}</td>
      <td class="nowrap">${seen}</td>
      <td class="num">${u.entries.toLocaleString('en-US')}</td>
      <td class="actions"><button class="btn btn-text" type="button" data-act="edit-user" data-id="${u.id}">Edit</button></td>
    </tr>`;
  }).join('');
}

/* ---------------------------------------------------------------- accounts */
function openUser(u) {
  userForm.reset();
  clearErrors(userForm);
  userForm.dataset.id = u ? u.id : '';
  $('[data-title]', userDlg).textContent = u ? `Edit ${u.full_name}` : 'Create account';
  $('[data-subtitle]', userDlg).textContent = u ? `@${u.username}` : 'New staff can log in right away.';
  $('[data-submit]', userDlg).textContent = u ? 'Save changes' : 'Create account';
  $('[data-edit-only]', userDlg).hidden = !u;
  $('[data-remove]', userDlg).hidden = !u || u.is_me;
  userForm.username.readOnly = !!u;
  $('[data-password-label]', userDlg).innerHTML = u ? 'New password' : 'Password<span class="req">•</span>';
  $('[data-password-hint]', userDlg).textContent = u
    ? 'Leave blank to keep the current password.'
    : 'At least 8 characters with letters and numbers.';
  if (u) {
    userForm.full_name.value = u.full_name;
    userForm.username.value = u.username;
    userForm.email.value = u.email;
    userForm.role.value = u.role;
    userForm.is_active.checked = u.is_active;
  }
  openDialog(userDlg);
}

async function saveUser(e) {
  e.preventDefault();
  clearErrors(userForm);
  const id = userForm.dataset.id;
  const data = formValues(userForm);
  data.is_active = userForm.is_active.checked;
  await withBusy($('[data-submit]', userDlg), async () => {
    try {
      const res = id ? await api.put(`users.php?id=${id}`, data) : await api.post('users.php', data);
      closeDialog(userDlg);
      toast(res.message);
      changed();
    } catch (err) {
      showErrors(userForm, err);
    }
  });
}

async function removeUser() {
  const u = users.find((x) => x.id === Number(userForm.dataset.id));
  if (!u) return;
  closeDialog(userDlg);
  const ok = await confirmAction({
    title: `Remove ${u.full_name}?`,
    message: 'They won’t be able to log in. Their past entries stay in the history as “Removed user”. To pause access instead, turn the account off.',
    confirmLabel: 'Remove account',
    danger: true,
    seal: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api.del(`users.php?id=${u.id}`);
    toast(res.message);
    await changed();
  } catch (err) {
    toast(err.message, 'error');
  }
}

export default panel;
