import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { run } from '../src/db.js';

const TODAY = '2026-12-18';
const ago = (n) => new Date(Date.parse(TODAY + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);
const find = (d, key) => d.results.find((r) => r.key === key);

test('a clean venture passes every check, and passing is reported rather than left silent', async () => {
  const t = await start();
  await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' });
  const d = (await t.f('GET', '/checks')).data;
  assert.equal(d.totals.critical, 0);
  assert.equal(d.totals.warn, 0);
  assert.equal(d.results.length, d.totals.passed, 'with nothing wrong, every check is listed as passed');
  assert.ok(d.results.every((r) => r.means && r.action), 'each check says what it means and what to do');
  assert.match(d.note, /changes nothing/);
  t.close();
});

test('checks catch contradictions in the records rather than guessing past them', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;

  await t.f('POST', `/ventures/${vid}/finance/revenue`, { kind: 'one_time', amount_cents: 5000, currency: 'EUR', occurred_on: TODAY });
  const cust = (await t.f('POST', `/ventures/${vid}/customers`, { name: 'Backwards Ltd', started_at: TODAY })).data;
  const refused = await t.f('POST', `/ventures/${vid}/customers/${cust.id}/churn`, { date: ago(30) });
  assert.equal(refused.status, 400, 'the churn endpoint refuses a date before the customer started');
  assert.match(refused.data.error, /cannot have churned on/);
  assert.equal((await t.f('POST', `/ventures/${vid}/customers/${cust.id}/churn`, { date: '2099-01-01' })).status, 400, 'nor a date in the future');
  // The check is a net for rows that arrived another way, so plant one directly to prove the net works.
  run(t.ctx.db, `UPDATE customers SET status='churned', churned_at=? WHERE id=?`, ago(30), cust.id);
  await t.f('POST', `/ventures/${vid}/deals`, { title: 'Late deal', amount_cents: 1000, currency: 'USD', expected_close_on: ago(5) });
  const won = (await t.f('POST', `/ventures/${vid}/deals`, { title: 'Won but unlinked', amount_cents: 1000, currency: 'USD' })).data.id;
  await t.f('POST', `/ventures/${vid}/deals/${won}/close`, { outcome: 'won', create_customer: false });
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' })).data.id;
  await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Digest email', kind: 'functional', priority: 'must' });

  const d = (await t.f('GET', '/checks')).data;
  assert.equal(find(d, 'revenue_currency_without_rate').count, 1);
  assert.match(find(d, 'revenue_currency_without_rate').findings[0].label, /EUR has no rate to USD/);
  assert.equal(find(d, 'customer_dates_impossible').count, 1);
  assert.equal(find(d, 'customer_dates_impossible').severity, 'critical');
  assert.equal(find(d, 'deal_past_expected_close').count, 1);
  assert.equal(find(d, 'won_deal_without_customer').count, 1);
  assert.equal(find(d, 'must_requirement_without_evidence').count, 1);
  assert.equal(d.results[0].severity, 'critical', 'the worst finding sorts first');
  assert.equal(find(d, 'customer_dates_impossible').findings[0].venture_name, 'Shiplog');

  await t.f('PUT', '/fx', { from: 'EUR', to: 'USD', rate: 1.08, as_of: TODAY, source: 'manual entry' });
  assert.equal(find((await t.f('GET', '/checks')).data, 'revenue_currency_without_rate').count, 0, 'entering the rate clears it');
  t.close();
});

test('checks notice an agent that looks more autonomous than it is, and an altered audit log', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'PM', role: 'product_manager', objective: 'Ship builds', autonomy_level: 3, tools: ['aicompany.submit_brief'] })).data;

  let d = (await t.f('GET', '/checks')).data;
  const lvl = find(d, 'level3_agent_without_policy');
  assert.equal(lvl.count, 1);
  assert.match(lvl.means, /behaves exactly as level 2/);

  await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Small builds', reason: 'Recurring small builds we already budgeted for', max_per_day: 2, expires_on: '2026-12-27' });
  d = (await t.f('GET', '/checks')).data;
  assert.equal(find(d, 'level3_agent_without_policy').count, 0, 'a policy settles it');
  assert.equal(find(d, 'policy_expiring_soon').count, 1, 'and a policy ending within a fortnight is worth knowing');

  run(t.ctx.db, `UPDATE audit_events SET detail_json='{"tampered":true}' WHERE seq=2`);
  d = (await t.f('GET', '/checks')).data;
  const chain = find(d, 'audit_chain_broken');
  assert.equal(chain.count, 1);
  assert.equal(chain.severity, 'critical');
  assert.match(chain.findings[0].label, /Chain breaks at event 2/);
  t.close();
});

test('a member sees checks only for their own ventures, and portfolio checks stay with the founder', async () => {
  const t = await start();
  const mine = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const other = (await t.f('POST', '/ventures', { name: 'Elsewhere', description: 'A different venture entirely' })).data.id;
  await t.f('POST', `/ventures/${other}/deals`, { title: 'Their late deal', amount_cents: 1000, currency: 'USD', expected_close_on: ago(5) });
  await t.f('POST', `/ventures/${mine}/agents`, { name: 'PM', role: 'product_manager', objective: 'Ship', autonomy_level: 3, tools: ['aicompany.submit_brief'] });

  const member = await t.member('admin@example.com', mine, 'venture_admin');
  const d = (await member('GET', '/checks')).data;
  assert.equal(d.ventures_covered, 1);
  assert.equal(find(d, 'deal_past_expected_close').count, 0, 'another venture\u2019s deals are not theirs to see');
  assert.equal(find(d, 'level3_agent_without_policy'), undefined, 'portfolio-wide checks are the founder\u2019s');
  assert.equal((await member('GET', `/ventures/${other}/checks`)).status, 404);
  assert.equal((await t.f('GET', '/checks')).data.ventures_covered, 2);
  t.close();
});

test('an agent can run the checks and gets back only what failed', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  await t.f('POST', `/ventures/${vid}/deals`, { title: 'Late deal', amount_cents: 1000, currency: 'USD', expected_close_on: ago(5) });
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Finance', role: 'finance', objective: 'Flag discrepancies', autonomy_level: 0, tools: ['checks.run'] })).data;
  const task = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Check the records', agent_id: agent.id, tool_name: 'checks.run' })).data;
  assert.equal(task.status, 'queued', 'reading is allowed even at level 0');
  await t.f('POST', '/runtime/tick', {});
  const done = (await t.f('GET', `/tasks/${task.id}`)).data;
  assert.equal(done.status, 'completed');
  assert.equal(done.output.results.length, 1);
  assert.equal(done.output.results[0].key, 'deal_past_expected_close');
  assert.ok(done.output.passed_checks.length > 5, 'the checks that passed are named too');
  t.close();
});
