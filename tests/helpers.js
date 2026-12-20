import { bootstrap } from '../src/app.js';
import { createApp } from '../src/server.js';

export async function start({ now = () => new Date('2026-12-18T12:00:00Z') } = {}) {
  const { ctx, founderToken } = bootstrap({ now, env: {} });
  const server = await new Promise((res) => { const s = createApp(ctx).listen(0, '127.0.0.1', () => res(s)); });
  server.unref(); // a failing assertion skips close(); an unref'd server must not hold the run open
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const as = (token) => async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  const f = as(founderToken);
  const anon = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => null) }; };
  async function member(email, ventureId, role) {
    const u = await f('POST', '/users', { email, name: email.split('@')[0] });
    await f('POST', `/ventures/${ventureId}/members`, { email, role });
    return as(u.data.token);
  }
  return { ctx, f, anon, as, member, base, founderToken, close: () => server.close() };
}

export const TODAY = '2026-12-18';

/**
 * Move a context's clock forward by whole days from where it already is.
 * Stepping from Date.now() instead makes the size of the step depend on how
 * far the real date has drifted from the fixture, which is how a passing
 * suite turns into a failing one overnight.
 */
export function advance(t, days) {
  const to = t.ctx.now().getTime() + days * 864e5;
  t.ctx.now = () => new Date(to);
}
