// Small wrapper around fetch() for the PHP API in /api.
// Every request that changes data sends the session's CSRF token.

const BASE = new URL('../api/', import.meta.url);
let csrf = null;

export class ApiError extends Error {
  constructor(message, status = 0, fields = {}) {
    super(message);
    this.status = status;
    this.fields = fields || {};
  }
}

async function send(path, { method = 'GET', body } = {}, retried = false) {
  if (method !== 'GET' && !csrf) await getSession();

  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf;

  let res;
  try {
    res = await fetch(new URL(path, BASE), {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      location.protocol === 'file:'
        ? 'Open this site through a web server (XAMPP or "php -S"), not by double-clicking the file.'
        : 'Cannot reach the server. Check that it is running.',
      0,
    );
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new ApiError('The server sent an unexpected reply. Make sure PHP is running and the API files are in place.', res.status);
  }

  if (data && data.csrf) csrf = data.csrf;

  if (res.status === 419 && !retried) {
    await getSession();
    return send(path, { method, body }, true);
  }
  if (res.status === 401 && document.body.dataset.page === 'dashboard') {
    location.replace('login.html?expired=1');
  }
  if (!res.ok || !data.ok) {
    throw new ApiError(data.error || 'Something went wrong.', res.status, data.fields);
  }
  return data;
}

export async function getSession() {
  const data = await send('auth.php?action=session');
  csrf = data.csrf;
  return data;
}

export const api = {
  get: (path) => send(path),
  post: (path, body = {}) => send(path, { method: 'POST', body }),
  put: (path, body = {}) => send(path, { method: 'PUT', body }),
  del: (path) => send(path, { method: 'DELETE' }),
};

/** Absolute URL for links that download files (CSV exports). */
export const apiUrl = (path) => new URL(path, BASE).toString();
