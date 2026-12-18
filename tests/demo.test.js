import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { seedDemo } from '../src/seed.js';
import { verifyChain } from '../src/audit.js';
import { all, get } from '../src/db.js';

test('removing the demo data takes every demo row and nothing of yours', async () => {
  const t = await start({ now: () => new Date() });
  await seedDemo(t.ctx); // the seed only runs on an empty store, so real work starts after it
  const mine = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  await t.f('POST', `/ventures/${mine}/finance/revenue`, { kind: 'one_time', amount_cents: 12345, currency: 'USD', occurred_on: '2026-12-10' });
  await t.f('POST', `/ventures/${mine}/deals`, { title: 'A real deal', amount_cents: 500000, currency: 'USD' });
  const realAgent = (await t.f('POST', `/ventures/${mine}/agents`, { name: 'Mine', role: 'operations', objective: 'My rhythm', autonomy_level: 2, tools: ['venture.read_summary'] })).data.id;

  const before = (await t.f('GET', '/admin/demo-data')).data;
  assert.equal(before.present, true);
  assert.equal(before.demo_ventures.length, 3);
  assert.ok(before.total_rows > 100);
  assert.match(before.keeps, /append-only/);

  const out = (await t.f('DELETE', '/admin/demo-data', {})).data;
  assert.equal(out.ventures, 3);
  assert.equal(out.total_rows, before.total_rows);

  const after = (await t.f('GET', '/admin/demo-data')).data;
  assert.equal(after.present, false);
  assert.equal(after.total_rows, 0);

  const left = (await t.f('GET', '/ventures')).data;
  assert.deepEqual(left.map((v) => v.name), ['Shiplog'], 'only the real venture is left');
  assert.equal(all(t.ctx.db, 'SELECT id FROM revenue_records').length, 1, 'the demo revenue is gone and mine is not');
  assert.equal(get(t.ctx.db, 'SELECT amount_cents a FROM revenue_records').a, 12345);
  assert.equal(all(t.ctx.db, 'SELECT id FROM deals').length, 1);
  assert.equal(get(t.ctx.db, 'SELECT id FROM agents WHERE id=?', realAgent)?.id, realAgent);
  assert.equal(all(t.ctx.db, 'SELECT email FROM users').length, 1, 'the demo collaborator goes with the demo data');

  assert.equal(verifyChain(t.ctx).ok, true, 'the audit chain still verifies after the deletions');
  assert.equal(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='demo.removed'`).length, 1);
  assert.ok(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='seed.demo'`).length, 'the log still records that demo data existed');

  assert.equal((await t.f('DELETE', '/admin/demo-data', {})).status, 409, 'there is nothing left to remove');
  t.close();
});

test('only the founder can remove demo data, and the checks stop mentioning it afterwards', async () => {
  const t = await start({ now: () => new Date() });
  await seedDemo(t.ctx);
  const mine = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const member = await t.member('admin@example.com', mine, 'venture_admin');
  assert.equal((await member('GET', '/admin/demo-data')).status, 403);
  assert.equal((await member('DELETE', '/admin/demo-data', {})).status, 403);

  const before = (await t.f('GET', '/checks')).data.results.find((r) => r.key === 'demo_data_present');
  assert.equal(before.count, 1);
  assert.match(before.action, /Integrations and settings/);
  await t.f('DELETE', '/admin/demo-data', {});
  assert.equal((await t.f('GET', '/checks')).data.results.find((r) => r.key === 'demo_data_present').count, 0);
  t.close();
});
