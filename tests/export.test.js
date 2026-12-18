import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { toCsv } from '../src/export.js';
import { run, all } from '../src/db.js';

test('an export carries the records and no secret, and says whether the audit chain verified', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  await t.f('POST', `/ventures/${vid}/finance/revenue`, { kind: 'one_time', amount_cents: 12345, currency: 'USD', occurred_on: '2026-12-10', description: 'A real sale' });
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' })).data.id;
  await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Digest email', kind: 'functional', priority: 'must' });
  await t.f('PUT', '/integrations/ai_company', { mode: 'http', base_url: 'https://build.example.com', credential_ref: 'AI_COMPANY_TOKEN' });

  const e = (await t.f('GET', '/export')).data;
  assert.equal(e.format, 'venture-os-export');
  assert.equal(e.format_version, 1);
  assert.equal(e.ventures.length, 1);
  assert.equal(e.ventures[0].records.revenue_records[0].amount_cents, 12345);
  assert.equal(e.ventures[0].records.requirements.length, 1);
  assert.equal(e.ventures[0].counts.products, 1);
  assert.ok(e.ventures[0].records.audit_events.length > 0, 'the venture history comes with it');
  assert.equal(e.audit_chain.verified, true);
  assert.match(e.note, /verified at export time/);

  const text = JSON.stringify(e);
  assert.doesNotMatch(text, /token_hash/, 'no password or token hash leaves the system');
  assert.equal(e.portfolio.users.some((u) => 'token_hash' in u), false);
  assert.equal(e.portfolio.integrations[0].credential_ref, 'AI_COMPANY_TOKEN', 'the environment variable name is exported, because that is all that is stored');
  assert.ok(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='data.exported'`).length, 'exporting is itself recorded');
  t.close();
});

test('an export of a tampered store says so instead of looking clean', async () => {
  const t = await start();
  await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' });
  run(t.ctx.db, `UPDATE audit_events SET detail_json='{"tampered":true}' WHERE seq=2`);
  const e = (await t.f('GET', '/export')).data;
  assert.equal(e.audit_chain.verified, false);
  assert.equal(e.audit_chain.broken_at_seq, 2);
  assert.match(e.note, /did NOT verify/);
  t.close();
});

test('a member exports only their own venture, with no portfolio section', async () => {
  const t = await start();
  const mine = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const other = (await t.f('POST', '/ventures', { name: 'Elsewhere', description: 'A different venture entirely' })).data.id;
  const member = await t.member('admin@example.com', mine, 'venture_admin');
  const e = (await member('GET', '/export')).data;
  assert.equal(e.ventures.length, 1);
  assert.equal(e.ventures[0].venture.id, mine);
  assert.equal(e.portfolio, null, 'the portfolio section is the founder\u2019s');
  assert.equal((await member('GET', `/ventures/${other}/export`)).status, 404);
  t.close();
});

test('finance exports as CSV, and a cell that looks like a formula cannot become one', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'hosting', amount_cents: 4500, currency: 'USD', occurred_on: '2026-12-10', description: 'Servers, "prod", December' });
  const res = await fetch(`${t.base}/ventures/${vid}/export/expenses.csv`, { headers: { authorization: `Bearer ${t.founderToken}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename=/);
  const body = await res.text();
  assert.match(body.split('\n')[0], /^occurred_on,category,amount_cents/);
  assert.match(body, /"Servers, ""prod"", December"/, 'commas and quotes survive a round trip');

  assert.equal(toCsv([{ a: '=SUM(A1:A9)', b: 'plain' }]), "a,b\n'=SUM(A1:A9),plain\n", 'a leading = is defused so a spreadsheet will not run it');
  assert.equal(toCsv([{ a: '+1-800-000' }]), "a\n'+1-800-000\n");
  t.close();
});
