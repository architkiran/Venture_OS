import { toast } from './ui.js';
export class ApiError extends Error { constructor(status, msg, body) { super(msg); this.status = status; this.body = body; } }
const csrfToken = () => (document.cookie.match(/(?:^|;\s*)vos_csrf=([^;]*)/)?.[1] ?? '');

export async function api(method, path, body, { quiet = false } = {}) {
  const headers = body ? { 'content-type': 'application/json' } : {};
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['x-csrf-token'] = csrfToken();
  const res = await fetch('/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.issues ? ': ' + data.issues.map((i) => `${i.path ? i.path + ' ' : ''}${i.message}`).join('; ') : '';
    const err = new ApiError(res.status, (data?.error ?? res.statusText) + detail, data);
    if (!quiet && res.status !== 401) toast(err.message, true);
    throw err;
  }
  return data;
}
export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b) => api('POST', p, b ?? {});
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);

export const del = (p, b, o) => api('DELETE', p, b, o);
