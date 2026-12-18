import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { seedDemo } from '../src/seed.js';
import { verifyChain } from '../src/audit.js';
import { all } from '../src/db.js';

test('demo seed is flagged, isolated per role, and leaves the audit chain intact', async () => {
  const t = await start({ now: () => new Date() });
  const out = await seedDemo(t.ctx);
  assert.ok(out.demo_member_token);
  assert.equal((await seedDemo(t.ctx)).skipped, true);
  const ventures = (await t.f('GET', '/ventures')).data;
  assert.ok(ventures.every((v) => v.is_demo === 1 && v.name.startsWith('[Demo]')));
  assert.ok(all(t.ctx.db, 'SELECT is_demo FROM revenue_records').every((r) => r.is_demo === 1));
  const me = (await t.f('GET', '/me')).data;
  assert.equal(me.user.role, 'founder');
  const mk = t.as(out.demo_member_token);
  const mine = (await mk('GET', '/ventures')).data;
  assert.deepEqual(mine.map((v) => v.name), ['[Demo] TraceBatch']);
  assert.equal((await mk('GET', `/ventures/${mine[0].id}/finance`)).status, 403);
  const overview = (await mk('GET', '/portfolio/overview')).data;
  assert.equal(overview.ventures.length, 1);
  assert.equal(overview.ventures[0].revenue, null, 'marketing role sees no revenue');
  assert.equal(verifyChain(t.ctx).ok, true);
  t.close();
});
