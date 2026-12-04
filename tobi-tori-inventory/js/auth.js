// Log in, create account and reset password pages.
import { api, getSession, ApiError } from './api.js?v=2.19';
import { $, $$, formValues, clearErrors, showErrors, withBusy } from './ui.js?v=2.19';

const page = document.body.dataset.page;
const params = new URLSearchParams(location.search);

/* Fit the curtain + card in the window with no scrolling: when the window is too short,
   shrink the whole block evenly (CSS zoom) instead of showing a scrollbar. */
const stage = $('[data-fit]');
function fit() {
  if (!stage) return;
  stage.style.zoom = '';                                   // measure at full size
  if (window.innerWidth <= 560) return;                    // phones: keep full size (the keyboard changes the height)
  const natural = stage.getBoundingClientRect().height;
  const scale = Math.max(0.6, Math.min(1, window.innerHeight / natural));
  if (scale < 0.999) stage.style.zoom = scale.toFixed(3);
}
if (stage) {
  new ResizeObserver(fit).observe(stage);
  window.addEventListener('resize', fit);
  document.fonts?.ready.then(fit);
  fit();
}

function notice(form, message, kind = 'ok') {
  const el = $('[data-form-alert]', form);
  el.className = `form-alert ${kind}`;
  el.textContent = message;
  el.hidden = false;
}

function serverProblem(form, err) {
  const el = $('[data-form-alert]', form);
  el.className = 'form-alert';
  el.textContent = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
  el.hidden = false;
}

async function start() {
  let session;
  try {
    session = await getSession();
  } catch (err) {
    const form = $('form');
    serverProblem(form, err);
    return;
  }

  if (session.user && (page === 'login' || page === 'register')) {
    location.replace('dashboard.html');
    return;
  }
  if (!session.allow_signup) {
    $$('[data-signup-link]').forEach((el) => (el.hidden = true));
    if (page === 'register') {
      const form = $('#register-form');
      notice(form, 'Sign-up is turned off. Ask an admin to create your account.', 'info');
      $$('input, button[type=submit]', form).forEach((el) => (el.disabled = true));
    }
  }

  if (page === 'login') setupLogin();
  if (page === 'register') setupRegister();
  if (page === 'forgot') setupForgot();
}

/* ------------------------------------------------------------ log in */
function setupLogin() {
  const form = $('#login-form');
  if (params.has('created')) {
    form.login.value = params.get('created');
    notice(form, 'Account created. Log in to continue.');
    form.password.focus();
  } else if (params.has('reset')) {
    notice(form, 'Password updated. Log in with your new password.');
  } else if (params.has('expired')) {
    notice(form, 'Your session ended. Log in again.', 'info');
  } else if (params.has('out')) {
    notice(form, 'You are logged out.', 'info');
  } else {
    form.login.focus();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    const btn = $('button[type=submit]', form);
    await withBusy(btn, async () => {
      try {
        await api.post('auth.php?action=login', formValues(form));
        location.replace('dashboard.html');
      } catch (err) {
        if (err.status === 401) {
          showErrors(form, new ApiError(err.message, 401, {}));
          form.password.select();
        } else {
          showErrors(form, err);
        }
      }
    });
  });
}

/* ------------------------------------------------------------ create account */
function setupRegister() {
  const form = $('#register-form');
  form.full_name.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    const data = formValues(form);
    if (data.password && data.password !== data.confirm_password) {
      showErrors(form, new ApiError('', 422, { confirm_password: 'Passwords do not match.' }));
      return;
    }
    await withBusy($('button[type=submit]', form), async () => {
      try {
        const res = await api.post('auth.php?action=register', data);
        location.replace(`login.html?created=${encodeURIComponent(res.email)}`);
      } catch (err) {
        showErrors(form, err);
      }
    });
  });
}

/* ------------------------------------------------------------ forgot / reset password */
// 1. The person asks for a reset with their email. 2. An admin approves it in Team, which makes a
// one-time 6-digit code (given in person, or emailed when email is set up). 3. They enter it here.
function setupForgot() {
  const ask = $('#forgot-form');
  const reset = $('#reset-form');
  const box = $('[data-code-notice]', reset);
  ask.email.focus();

  const showReset = (message, devCode = '') => {
    reset.email.value = ask.email.value.trim();
    box.textContent = message;
    if (devCode) {
      const code = document.createElement('span');
      code.className = 'dev-code';
      code.textContent = devCode;
      box.append(code);
    }
    clearErrors(ask);
    ask.hidden = true;
    reset.hidden = false;
    reset.code.focus();
  };

  ask.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(ask);
    await withBusy($('button[type=submit]', ask), async () => {
      try {
        const res = await api.post('auth.php?action=forgot', formValues(ask));
        showReset(res.message, res.dev_code);
      } catch (err) {
        showErrors(ask, err);
      }
    });
  });

  // Came back after the admin approved: go straight to the code.
  $('[data-have-code]').addEventListener('click', (e) => {
    e.preventDefault();
    const email = ask.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showErrors(ask, new ApiError('', 422, { email: 'Enter the email you asked with first.' }));
      ask.email.focus();
      return;
    }
    showReset('Enter the 6-digit code from the admin (or from your email) and choose a new password.');
  });

  reset.code.addEventListener('input', () => {
    reset.code.value = reset.code.value.replace(/\D/g, '').slice(0, 6);
  });

  reset.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(reset);
    const data = formValues(reset);
    if (data.password && data.password !== data.confirm_password) {
      showErrors(reset, new ApiError('', 422, { confirm_password: 'Passwords do not match.' }));
      return;
    }
    await withBusy($('button[type=submit]', reset), async () => {
      try {
        await api.post('auth.php?action=reset', data);
        location.replace('login.html?reset=1');
      } catch (err) {
        showErrors(reset, err);
      }
    });
  });

  $('[data-restart]').addEventListener('click', (e) => {
    e.preventDefault();
    reset.hidden = true;
    ask.hidden = false;
    clearErrors(reset);
    reset.reset();
    ask.email.focus();
  });
}

start();
