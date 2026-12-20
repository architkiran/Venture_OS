import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, advance } from './helpers.js';
import { all, get as dbGet } from '../src/db.js';

const BRIEF = { product_purpose: 'Digest emails for release notes', user_roles: ['admin'], functional_requirements: ['send a weekly digest'], user_journeys: [], data_model_expectations: 'repos, digests', integrations: [], security_privacy_requirements: 'no PII beyond email', design_direction: 'plain', acceptance_criteria: ['a digest arrives'], testing_requirements: 'unit', deployment_expectations: 'single region' };
// Dates here are read back by the server from its own clock, so they are
// built from the same one. Deriving them from Date.now() made the suite pass
// or fail depending on how far the real date had drifted from the fixture.
const BASE = new Date('2026-12-18T12:00:00Z').getTime();
const day = (n) => new Date(BASE + n * 864e5).toISOString().slice(0, 10);

async function setup(level = 3) {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  await t.f('PUT', '/integrations/ai_company', { mode: 'mock' });
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'PM', role: 'product_manager', objective: 'Ship builds', autonomy_level: level, tools: ['aicompany.submit_brief', 'aicompany.poll'] })).data;
  const submit = (budget, extra = {}) => t.f('POST', '/tasks', { venture_id: vid, title: 'Submit brief', agent_id: agent.id, tool_name: 'aicompany.submit_brief', tool_input: { brief: BRIEF, ...(budget === null ? {} : { budget_cents: budget }) }, approval: { rationale: 'Validated with three teams', expected_benefit: 'A usable build', downside: 'Spend on a build we may change' }, ...extra });
  return { t, vid, agent, submit };
}

test('level 3 with no policy in force behaves exactly as level 2, and says so', async () => {
  const { t, agent, submit } = await setup(3);
  const task = (await submit(null)).data;
  assert.equal(task.status, 'awaiting_approval', 'an external action still stops at the founder');
  const appr = (await t.f('GET', '/approvals')).data.find((a) => a.task_id === task.id);
  assert.match(appr.policy_note, /no policy covers this tool/);
  const view = (await t.f('GET', `/ventures/${agent.venture_id}/agents`)).data[0];
  assert.equal(view.policy.effective, 0);
  assert.match(view.policy.warning, /behaves exactly as level 2/);
  t.close();
});

test('a policy lets one tool run unattended inside its limits, and every use is counted and audited', async () => {
  const { t, vid, agent, submit } = await setup(3);
  const pol = (await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Small builds', reason: 'Recurring small builds we already budgeted for', max_per_day: 2, max_amount_cents: 50000, max_spend_cents_per_month: 80000, expires_on: day(30) })).data;
  assert.equal(pol.effective, true);

  const first = (await submit(40000)).data;
  assert.equal(first.status, 'queued', 'the policy authorised it without a founder decision');
  assert.equal((await t.f('GET', '/approvals')).data.length, 0, 'no approval was created');

  const uses = (await t.f('GET', `/policies/${pol.id}/uses`)).data;
  assert.equal(uses.length, 1);
  assert.equal(uses[0].amount_cents, 40000);
  const applied = all(t.ctx.db, `SELECT * FROM audit_events WHERE action='policy.applied'`);
  assert.equal(applied.length, 1, 'the use is on the audit trail');

  const view = (await t.f('GET', '/policies')).data[0];
  assert.equal(view.used_today, 1);
  assert.equal(view.spent_this_month_cents, 40000);
  assert.equal(view.state, 'active');

  await t.f('POST', '/runtime/tick', {});
  assert.equal(dbGet(t.ctx.db, 'SELECT status FROM tasks WHERE id=?', first.id).status, 'completed');
  assert.equal(all(t.ctx.db, 'SELECT id FROM ai_company_jobs WHERE venture_id=?', vid).length, 1);
  t.close();
});

test('each limit sends the next action back to the founder and names the limit that stopped it', async () => {
  const { t, agent, submit } = await setup(3);
  await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Small builds', reason: 'Recurring small builds we already budgeted for', max_per_day: 2, max_amount_cents: 50000, max_spend_cents_per_month: 70000, expires_on: day(30) });

  const over = (await submit(60000)).data;
  assert.equal(over.status, 'awaiting_approval');
  let appr = (await t.f('GET', '/approvals')).data.find((a) => a.task_id === over.id);
  assert.match(appr.policy_note, /above the per-action limit/);

  const missing = (await submit(null)).data;
  assert.equal(missing.status, 'awaiting_approval', 'a tool input with no amount cannot satisfy an amount cap');

  await submit(40000);
  const overMonth = (await submit(40000)).data;
  assert.equal(overMonth.status, 'awaiting_approval');
  appr = (await t.f('GET', '/approvals')).data.find((a) => a.task_id === overMonth.id);
  assert.match(appr.policy_note, /monthly spending limit/);

  await submit(10000);
  const overDay = (await submit(10000)).data;
  assert.equal(overDay.status, 'awaiting_approval');
  appr = (await t.f('GET', '/approvals')).data.find((a) => a.task_id === overDay.id);
  assert.match(appr.policy_note, /used its 2 runs for today/);
  t.close();
});

test('a policy cannot cover a high-impact action, cannot outlive a year, and cannot name a tool the agent lacks', async () => {
  const { t, vid, agent } = await setup(3);
  const gm = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'GM', role: 'general_manager', objective: 'Run the venture', autonomy_level: 3, tools: ['venture.strategy_change'] })).data;
  const high = await t.f('POST', '/policies', { agent_id: gm.id, tool_name: 'venture.strategy_change', name: 'Pivot freely', reason: 'Trying to delegate strategy entirely', max_per_day: 1, expires_on: day(30) });
  assert.equal(high.status, 400);
  assert.match(high.data.error, /always need a human decision/);

  const forever = await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Forever', reason: 'An open-ended grant', max_per_day: 1, expires_on: day(400) });
  assert.equal(forever.status, 400);
  assert.match(forever.data.error, /at most 365 days/);
  assert.equal((await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Past', reason: 'Already over with', max_per_day: 1, expires_on: day(-1) })).status, 400);

  const notMine = await t.f('POST', '/policies', { agent_id: gm.id, tool_name: 'aicompany.submit_brief', name: 'Wrong tool', reason: 'The agent does not hold this tool', max_per_day: 1, expires_on: day(10) });
  assert.equal(notMine.status, 400);
  assert.match(notMine.data.error, /before writing a policy/);
  t.close();
});

test('a policy expires on its own, and revoking one takes effect at once', async () => {
  const { t, agent, submit } = await setup(3);
  const pol = (await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Short run', reason: 'A two day window for the launch push', max_per_day: 5, expires_on: day(2) })).data;
  assert.equal((await submit(null)).data.status, 'queued');

  advance(t, 3);
  const after = (await submit(null)).data;
  assert.equal(after.status, 'awaiting_approval', 'an expired policy does not renew itself');
  assert.match((await t.f('GET', '/approvals')).data.find((a) => a.task_id === after.id).policy_note, /expired on/);
  assert.equal((await t.f('GET', '/policies')).data[0].state, 'expired');

  t.ctx.now = () => new Date();
  assert.equal((await t.f('POST', `/policies/${pol.id}/revoke`, {})).status, 400, 'a revocation needs a reason');
  assert.equal((await t.f('POST', `/policies/${pol.id}/revoke`, { reason: 'Launch push is over' })).status, 200);
  assert.equal((await submit(null)).data.status, 'awaiting_approval');
  assert.equal((await t.f('GET', '/policies')).data[0].state, 'revoked');
  assert.equal(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='policy.revoked'`).length, 1);
  t.close();
});

test('policies are the founder alone, and an explicit approval request still wins over one', async () => {
  const { t, vid, agent, submit } = await setup(3);
  await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Small builds', reason: 'Recurring small builds we already budgeted for', max_per_day: 5, expires_on: day(30) });
  const forced = (await submit(null, { require_approval: true })).data;
  assert.equal(forced.status, 'awaiting_approval');
  assert.match((await t.f('GET', '/approvals')).data.find((a) => a.task_id === forced.id).policy_note, /no policy was considered/);

  const admin = await t.member('vadmin@example.com', vid, 'venture_admin');
  assert.equal((await admin('GET', '/policies')).status, 403);
  assert.equal((await admin('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Mine now', reason: 'A member should not be able to grant autonomy', max_per_day: 1, expires_on: day(5) })).status, 403);
  t.close();
});

test('a policy is tied to one agent and one venture, and raising a level later is what switches it on', async () => {
  const { t, vid, agent, submit } = await setup(2);
  const pol = (await t.f('POST', '/policies', { agent_id: agent.id, tool_name: 'aicompany.submit_brief', name: 'Small builds', reason: 'Recurring small builds we already budgeted for', max_per_day: 5, expires_on: day(30) })).data;
  assert.equal(pol.effective, false);
  assert.match(pol.note, /does nothing until you raise it to level 3/);
  assert.equal((await submit(null)).data.status, 'awaiting_approval');

  const other = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'PM two', role: 'product_manager', objective: 'Ship other builds', autonomy_level: 3, tools: ['aicompany.submit_brief'] })).data;
  const theirs = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Submit brief', agent_id: other.id, tool_name: 'aicompany.submit_brief', tool_input: { brief: BRIEF }, approval: { rationale: 'Second build', expected_benefit: 'A usable build', downside: 'Spend' } })).data;
  assert.equal(theirs.status, 'awaiting_approval', 'one agent\u2019s policy never covers another');

  await t.f('PATCH', `/agents/${agent.id}`, { autonomy_level: 3 });
  assert.equal((await submit(null)).data.status, 'queued');
  assert.equal(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='agent.autonomy_changed'`).length, 1, 'raising a level is audited under its own name, never silent');
  t.close();
});
