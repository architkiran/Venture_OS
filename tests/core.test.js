import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, TODAY } from './helpers.js';
import { tick } from '../src/runtime.js';
import { verifyChain } from '../src/audit.js';
import { all, get, run } from '../src/db.js';

let t, A, B, agentsA;
const drain = async (n = 6) => { for (let i = 0; i < n; i++) await tick(t.ctx); };

before(async () => {
  t = await start();
  A = (await t.f('POST', '/ventures', { name: 'Alpha Foods', description: 'Batch tracing', agent_roles: ['general_manager', 'market_research', 'marketing', 'finance'] })).data;
  B = (await t.f('POST', '/ventures', { name: 'Beta Logistics', agent_roles: ['general_manager'] })).data;
  agentsA = Object.fromEntries((await t.f('GET', `/ventures/${A.id}/agents`)).data.map((a) => [a.role, a]));
});
after(() => t.close());

test('requests without a valid token are rejected', async () => {
  assert.equal((await t.anon('GET', '/ventures')).status, 401);
  assert.equal((await t.as('vos_bogus')('GET', '/ventures')).status, 401);
  assert.equal((await t.anon('POST', '/auth/login', { token: 'nope' })).status, 401);
});

test('venture members cannot see other ventures or exceed their role', async () => {
  const mk = await t.member('mk@x.io', A.id, 'marketing');
  assert.equal((await mk('GET', `/ventures/${B.id}`)).status, 404);
  assert.equal((await mk('GET', `/ventures/${A.id}`)).status, 200);
  assert.equal((await mk('GET', `/ventures/${A.id}/finance`)).status, 403);
  assert.equal((await mk('GET', `/ventures/${A.id}/customers`)).status, 403);
  assert.equal((await mk('GET', '/approvals')).status, 403);
  assert.equal((await mk('PATCH', `/agents/${agentsA.marketing.id}`, { autonomy_level: 4 })).status, 403);
  const list = (await mk('GET', '/ventures')).data;
  assert.deepEqual(list.map((v) => v.name), ['Alpha Foods']);
  assert.equal((await mk('POST', '/tasks', { venture_id: B.id, title: 'x' })).status, 404);
});

test('level 0 agents cannot run draft tools and the denial is audited', async () => {
  const r = await t.f('POST', '/tasks', { venture_id: A.id, title: 'draft', agent_id: agentsA.finance.id, tool_name: 'document.draft', tool_input: { title: 'x', kind: 'memo', body: 'y' } });
  assert.equal(r.status, 403);
  assert.ok(get(t.ctx.db, `SELECT 1 x FROM audit_events WHERE action='task.denied'`));
});

test('agent cannot use a tool outside its allow-list or another venture scope', async () => {
  const r = await t.f('POST', '/tasks', { venture_id: A.id, title: 'x', agent_id: agentsA.market_research.id, tool_name: 'venture.strategy_change', tool_input: { primary_objective: 'Take over' } });
  assert.equal(r.status, 403);
  const gmB = (await t.f('GET', `/ventures/${B.id}/agents`)).data[0];
  const r2 = await t.f('POST', '/tasks', { venture_id: A.id, title: 'x', agent_id: gmB.id, tool_name: 'venture.read_summary' });
  assert.equal(r2.status, 403);
});

test('level 1 draft runs on the next tick and writes a draft document', async () => {
  const r = await t.f('POST', '/tasks', { venture_id: A.id, title: 'Draft positioning', agent_id: agentsA.marketing.id, tool_name: 'document.draft', tool_input: { title: 'Positioning', kind: 'positioning', body: 'For small food makers...' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'queued');
  await drain();
  const done = (await t.f('GET', `/tasks/${r.data.id}`)).data;
  assert.equal(done.status, 'completed');
  const docs = (await t.f('GET', `/ventures/${A.id}/documents`)).data;
  assert.equal(docs[0].status, 'draft');
  assert.deepEqual(done.logs.map((l) => l.message.split(':')[0]).slice(0, 3), ['created -> planned', 'planned -> queued', 'queued -> running']);
});

test('level 1 internal writes and all high-impact actions wait for founder approval; decisions are recorded', async () => {
  const gm = agentsA.general_manager; // level 2
  const hi = await t.f('POST', '/tasks', { venture_id: A.id, title: 'Pivot', agent_id: gm.id, tool_name: 'venture.strategy_change', tool_input: { primary_objective: 'Serve bakeries' }, approval: { rationale: 'Bakeries ask for it', expected_benefit: 'Shorter sales cycle', downside: 'Narrower market', reversible: true } });
  assert.equal(hi.data.status, 'awaiting_approval');
  await drain();
  assert.equal(get(t.ctx.db, 'SELECT primary_objective o FROM ventures WHERE id=?', A.id).o, null, 'must not run before approval');
  const [ap] = (await t.f('GET', '/approvals?status=pending')).data;
  assert.equal(ap.rationale, 'Bakeries ask for it');
  assert.equal(ap.reversible, true);
  assert.deepEqual(ap.payload.tool_input, { primary_objective: 'Serve bakeries' });
  assert.equal((await t.f('POST', `/approvals/${ap.id}/reject`, {})).status, 400, 'note required');
  const ok = await t.f('POST', `/approvals/${ap.id}/approve`, { note: 'Go' });
  assert.equal(ok.data.status, 'approved');
  assert.ok(ok.data.decided_by);
  assert.equal((await t.f('POST', `/approvals/${ap.id}/approve`, {})).status, 409);
  await drain();
  assert.equal(get(t.ctx.db, 'SELECT primary_objective o FROM ventures WHERE id=?', A.id).o, 'Serve bakeries');
});

test('reject cancels the task and request-changes returns it to planned', async () => {
  const mk = (title) => t.f('POST', '/tasks', { venture_id: A.id, title, agent_id: agentsA.general_manager.id, tool_name: 'venture.strategy_change', tool_input: { description: title }, approval: { rationale: 'because', expected_benefit: 'gain', downside: 'loss' } });
  const a = (await mk('first change request')).data, b = (await mk('second change request')).data;
  const pend = (await t.f('GET', '/approvals?status=pending')).data;
  const apA = pend.find((p) => p.task_id === a.id), apB = pend.find((p) => p.task_id === b.id);
  await t.f('POST', `/approvals/${apA.id}/reject`, { note: 'no' });
  await t.f('POST', `/approvals/${apB.id}/request-changes`, { note: 'narrow it' });
  assert.equal((await t.f('GET', `/tasks/${a.id}`)).data.status, 'cancelled');
  assert.equal((await t.f('GET', `/tasks/${b.id}`)).data.status, 'planned');
});

test('agent-created gated work without approval context is refused', async () => {
  const gm = agentsA.general_manager;
  const parent = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'planner', agent_id: gm.id, tool_name: 'task.create', tool_input: { title: 'Pivot again', agent_id: gm.id, tool_name: 'venture.strategy_change', tool_input: { description: 'x y z' } }, max_attempts: 1 })).data;
  await drain();
  const done = (await t.f('GET', `/tasks/${parent.id}`)).data;
  assert.equal(done.status, 'failed');
  assert.match(done.error, /approval/i);
});

test('reassignment cannot inherit an approval from a different agent', async () => {
  const ops = (await t.f('POST', `/ventures/${A.id}/agents`, { role: 'operations' })).data;
  const gm = agentsA.general_manager;
  const task = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'strategy', agent_id: gm.id, tool_name: 'venture.strategy_change', tool_input: { description: 'strategy text' }, approval: { rationale: 'why', expected_benefit: 'what', downside: 'cost' } })).data;
  const pend = (await t.f('GET', '/approvals?status=pending')).data.find((p) => p.task_id === task.id);
  await t.f('POST', `/approvals/${pend.id}/approve`, { note: 'ok' });
  const re = await t.f('POST', `/tasks/${task.id}/reassign`, { agent_id: ops.id });
  assert.equal(re.status, 403, 'operations agent has no strategy_change tool');
});

test('dependencies delay execution and a cancelled dependency cancels dependents', async () => {
  const mkr = agentsA.marketing.id;
  await drain();
  const first = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'first', agent_id: mkr, tool_name: 'document.draft', tool_input: { title: 'a', kind: 'k', body: 'b' } })).data;
  const second = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'second', agent_id: mkr, tool_name: 'document.draft', tool_input: { title: 'c', kind: 'k', body: 'd' }, depends_on: [first.id] })).data;
  const r = await tick(t.ctx, { max: 1 });
  assert.equal(r.ran[0].task_id, first.id);
  await drain();
  assert.equal((await t.f('GET', `/tasks/${second.id}`)).data.status, 'completed');
  const x = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'x', agent_id: mkr, tool_name: 'document.draft', tool_input: { title: 'a', kind: 'k', body: 'b' } })).data;
  const y = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'y', agent_id: mkr, tool_name: 'document.draft', tool_input: { title: 'a', kind: 'k', body: 'b' }, depends_on: [x.id] })).data;
  await t.f('POST', `/tasks/${x.id}/cancel`, {});
  await drain();
  assert.equal((await t.f('GET', `/tasks/${y.id}`)).data.status, 'cancelled');
});

test('paused agents do not run queued work until resumed', async () => {
  const a = agentsA.marketing;
  const task = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'paused one', agent_id: a.id, tool_name: 'document.draft', tool_input: { title: 'p', kind: 'k', body: 'b' } })).data;
  await t.f('PATCH', `/agents/${a.id}`, { status: 'paused' });
  await drain();
  assert.equal((await t.f('GET', `/tasks/${task.id}`)).data.status, 'queued');
  await t.f('PATCH', `/agents/${a.id}`, { status: 'idle' });
  await drain();
  assert.equal((await t.f('GET', `/tasks/${task.id}`)).data.status, 'completed');
});

test('retries are bounded and unavailable tools fail without retry', async () => {
  t.ctx.tools['test.flaky'] = { name: 'test.flaky', impact: 'read', scope: 'venture', input: (await import('zod')).z.object({}), describe: () => 'flaky', run() { throw new Error('boom'); } };
  const gmA = agentsA.general_manager;
  run(t.ctx.db, 'UPDATE agents SET tools_json=? WHERE id=?', JSON.stringify([...JSON.parse(get(t.ctx.db, 'SELECT tools_json j FROM agents WHERE id=?', gmA.id).j), 'test.flaky', 'outreach.send_email']), gmA.id);
  const f = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'flaky', agent_id: gmA.id, tool_name: 'test.flaky', max_attempts: 3 })).data;
  await drain(8);
  const d = (await t.f('GET', `/tasks/${f.id}`)).data;
  assert.equal(d.status, 'failed');
  assert.equal(d.attempt, 3);
  const mail = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'mail', agent_id: gmA.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@b.co'], subject: 's', body: 'b' }, approval: { rationale: 'Follow up leads', expected_benefit: 'More pilots', downside: 'Spam risk' } })).data;
  assert.equal(mail.status, 'awaiting_approval', JSON.stringify(mail));
  const ap = (await t.f('GET', '/approvals?status=pending')).data.find((p) => p.task_id === mail.id);
  await t.f('POST', `/approvals/${ap.id}/approve`, { note: 'send' });
  await drain();
  const m = (await t.f('GET', `/tasks/${mail.id}`)).data;
  assert.equal(m.status, 'failed');
  assert.equal(m.attempt, 1, 'non-retryable');
  assert.match(m.error, /No email was sent/);
});

test('delegation depth and fan-out are capped', async () => {
  const gm = agentsA.general_manager.id;
  let parent = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'd0', agent_id: gm, tool_name: 'venture.read_summary' })).data;
  for (let i = 1; i <= 3; i++) parent = (await t.f('POST', '/tasks', { venture_id: A.id, title: `d${i}`, agent_id: gm, tool_name: 'venture.read_summary', parent_task_id: parent.id })).data;
  assert.equal(parent.depth, 3, JSON.stringify(parent));
  assert.equal((await t.f('POST', '/tasks', { venture_id: A.id, title: 'd4', agent_id: gm, tool_name: 'venture.read_summary', parent_task_id: parent.id })).status, 409);
  const root = (await t.f('POST', '/tasks', { venture_id: A.id, title: 'wide', agent_id: gm, tool_name: 'venture.read_summary' })).data;
  for (let i = 0; i < 5; i++) assert.equal((await t.f('POST', '/tasks', { venture_id: A.id, title: `c${i}`, agent_id: gm, tool_name: 'venture.read_summary', parent_task_id: root.id })).status, 200);
  assert.equal((await t.f('POST', '/tasks', { venture_id: A.id, title: 'c6', agent_id: gm, tool_name: 'venture.read_summary', parent_task_id: root.id })).status, 409);
});

test('idempotency key returns the same task', async () => {
  const body = { venture_id: A.id, title: 'once', agent_id: agentsA.general_manager.id, tool_name: 'venture.read_summary', idempotency_key: 'k1' };
  const a = (await t.f('POST', '/tasks', body)).data, b = (await t.f('POST', '/tasks', body)).data;
  assert.equal(a.id, b.id);
});

test('evidence rules block unsourced and overconfident vendor claims', async () => {
  const base = { claim: 'Buyers pay 200/mo', confidence: 'medium' };
  assert.equal((await t.f('POST', `/ventures/${A.id}/evidence`, { ...base, kind: 'primary' })).status, 400);
  assert.equal((await t.f('POST', `/ventures/${A.id}/evidence`, { ...base, kind: 'vendor_claim', source_url: 'https://vendor.example/pricing', confidence: 'high' })).status, 400);
  assert.equal((await t.f('POST', `/ventures/${A.id}/evidence`, { ...base, kind: 'primary', source_note: 'Interview with QA lead, 2026-12-10' })).status, 200);
  assert.equal((await t.f('POST', `/ventures/${A.id}/evidence`, { ...base, kind: 'assumption' })).status, 200);
});

test('finance: metrics carry definitions, cash is unavailable, CSV import is all-or-nothing', async () => {
  await t.f('POST', `/ventures/${A.id}/finance/revenue`, { kind: 'one_time', amount_cents: 50000, currency: 'USD', occurred_on: '2026-12-10' });
  await t.f('POST', `/ventures/${A.id}/finance/revenue`, { kind: 'refund', amount_cents: 5000, currency: 'USD', occurred_on: '2026-12-11' });
  await t.f('POST', `/ventures/${A.id}/finance/revenue`, { kind: 'one_time', amount_cents: 40000, currency: 'EUR', occurred_on: '2026-12-12' });
  await t.f('POST', `/ventures/${A.id}/finance/expenses`, { category: 'hosting', amount_cents: 10000, currency: 'USD', occurred_on: '2026-12-12' });
  await t.f('POST', `/ventures/${A.id}/finance/revenue`, { kind: 'one_time', amount_cents: 99999, currency: 'USD', occurred_on: '2026-12-12', basis: 'forecast' });
  const f = (await t.f('GET', `/ventures/${A.id}/finance?days=30`)).data;
  const m = Object.fromEntries(f.metrics.map((x) => [x.key, x]));
  assert.deepEqual(m.revenue.value, { USD: 50000, EUR: 40000 });
  assert.deepEqual(m.net_operating_result.value, { USD: 35000, EUR: 40000 });
  assert.equal(m.revenue.converted.cents, null, 'no EUR rate yet');
  assert.deepEqual(m.revenue.converted.missing_rates, ['EUR->USD']);
  assert.equal(m.cash_balance.value, null);
  assert.match(m.cash_balance.unavailable_reason, /verified financial source/);
  assert.ok(m.revenue.definition && m.revenue.period && m.revenue.last_updated);
  assert.equal(m.gross_margin_pct.value.USD, 77.8);
  await t.f('PUT', '/fx', { from: 'EUR', to: 'USD', rate: 1.1, as_of: TODAY, source: 'manual' });
  const f2 = (await t.f('GET', `/ventures/${A.id}/finance?days=30`)).data;
  assert.equal(f2.metrics.find((x) => x.key === 'revenue').converted.cents, 94000);
  const before = (await t.f('GET', `/ventures/${A.id}/finance/records`)).data.revenue.length;
  const bad = await t.f('POST', `/ventures/${A.id}/finance/import`, { kind: 'revenue', csv: 'kind,amount,currency,date\none_time,10,USD,2026-12-01\none_time,abc,USD,2026-12-02' });
  assert.equal(bad.status, 400);
  assert.equal((await t.f('GET', `/ventures/${A.id}/finance/records`)).data.revenue.length, before);
  const good = await t.f('POST', `/ventures/${A.id}/finance/import`, { kind: 'revenue', csv: 'kind,amount,currency,date,description\none_time,10.50,USD,2026-12-01,csv row' });
  assert.equal(good.data.imported, 1);
});

test('MRR normalises annual plans and churn needs a starting base', async () => {
  const c = (await t.f('POST', `/ventures/${B.id}/customers`, { name: 'Old Co', started_at: '2026-10-01' })).data;
  await t.f('POST', `/ventures/${B.id}/finance/subscriptions`, { customer_id: c.id, amount_cents: 120000, currency: 'USD', interval: 'year', started_at: '2026-10-01' });
  await t.f('POST', `/ventures/${B.id}/finance/subscriptions`, { amount_cents: 5000, currency: 'USD', interval: 'month', started_at: '2026-11-01' });
  let f = (await t.f('GET', `/ventures/${B.id}/finance?days=30`)).data;
  assert.equal(f.metrics.find((m) => m.key === 'mrr').value.USD, 15000);
  assert.equal(f.metrics.find((m) => m.key === 'arr').value.USD, 180000);
  await t.f('POST', `/ventures/${B.id}/customers/${c.id}/churn`, { date: '2026-12-05' });
  f = (await t.f('GET', `/ventures/${B.id}/finance?days=30`)).data;
  assert.equal(f.metrics.find((m) => m.key === 'churn_pct').value, 100);
  const fa = (await t.f('GET', `/ventures/${A.id}/finance?days=30`)).data;
  assert.equal(fa.metrics.find((m) => m.key === 'churn_pct').value, null);
});

test('weekly report is built from stored records and states when data is missing', async () => {
  const rid = (await t.f('POST', `/ventures/${A.id}/reports/weekly`, { end_date: TODAY })).data.report_id;
  const rep = (await t.f('GET', `/ventures/${A.id}/reports`)).data.find((r) => r.id === rid);
  assert.deepEqual(rep.data.sections.outcomes.revenue, { EUR: 40000 }, 'the 12-10 USD sale is outside the 7-day window');
  assert.deepEqual(rep.data.sections.outcomes.expenses, { USD: 10000 });
  assert.match(rep.markdown, /## 8\. Next week's priorities/);
  assert.equal(rep.data.sections.customer_evidence.items.length, 2);
  const empty = (await t.f('POST', '/ventures', { name: 'Empty Co' })).data;
  const rid2 = (await t.f('POST', `/ventures/${empty.id}/reports/weekly`, { end_date: TODAY })).data.report_id;
  const rep2 = (await t.f('GET', `/ventures/${empty.id}/reports`)).data.find((r) => r.id === rid2);
  assert.match(rep2.data.sections.outcomes.note, /No actual financial records/);
  assert.match(rep2.data.sections.risks.note, /not evidence of no risk/);
});

test('intake keeps unknowns explicit and creates human discovery tasks', async () => {
  const r = (await t.f('POST', '/ventures/intake', { name: 'TraceBatch', problem: 'Small food makers cannot trace batches', customer: 'Food manufacturers under 50 staff' })).data;
  assert.ok(r.unknowns.includes('budget') && r.unknowns.includes('geography'));
  assert.ok(!r.unknowns.includes('problem'));
  const tasks = (await t.f('GET', `/ventures/${r.venture.id}/tasks`)).data;
  assert.ok(tasks.some((x) => /Customer discovery/.test(x.title) && x.assigned_user_id));
  assert.equal(r.venture.status, 'research');
});

test('AI Company mock: brief needs approval, then job progresses to handover', async () => {
  const pm = (await t.f('POST', `/ventures/${A.id}/agents`, { role: 'product_manager' })).data;
  const brief = { product_purpose: 'Batch traceability for small food makers', user_roles: ['QA lead'], functional_requirements: ['Record batches'], security_privacy_requirements: 'Tenant isolation', acceptance_criteria: ['Trace a lot in under 1 minute'] };
  const mk = () => t.f('POST', '/tasks', { venture_id: A.id, title: 'Submit brief', agent_id: pm.id, tool_name: 'aicompany.submit_brief', tool_input: { brief }, approval: { rationale: 'Validated with 5 interviews', expected_benefit: 'MVP', downside: 'Build cost', reversible: false } });
  const unconfigured = (await mk()).data;
  const ap0 = (await t.f('GET', '/approvals?status=pending')).data.find((p) => p.task_id === unconfigured.id);
  assert.equal(ap0.reversible, false);
  await t.f('POST', `/approvals/${ap0.id}/approve`, { note: 'go' });
  await drain();
  assert.match((await t.f('GET', `/tasks/${unconfigured.id}`)).data.error, /not configured/);
  assert.equal((await t.f('PUT', '/integrations/ai_company', { mode: 'mock' })).status, 200);
  const sub = (await mk()).data;
  const ap = (await t.f('GET', '/approvals?status=pending')).data.find((p) => p.task_id === sub.id);
  await t.f('POST', `/approvals/${ap.id}/approve`, { note: 'go' });
  await drain();
  assert.equal((await t.f('GET', `/ventures/${A.id}`)).data.status, 'building');
  for (let i = 0; i < 4; i++) { await t.f('POST', '/tasks', { venture_id: A.id, title: 'poll', agent_id: pm.id, tool_name: 'aicompany.poll' }); await drain(); }
  const jobs = (await t.f('GET', `/ventures/${A.id}/ai-company/jobs`)).data;
  assert.equal(jobs[0].status, 'deployed');
  assert.match(jobs[0].handover_json, /Mock handover/);
  assert.equal((await t.f('GET', `/ventures/${A.id}`)).data.stage, 'launch_readiness');
});

test('integration credential_ref must be an env var name, not a secret', async () => {
  const r = await t.f('PUT', '/integrations/ai_company', { mode: 'http', base_url: 'https://ai.example.com', credential_ref: 'sk-live-abc123' });
  assert.equal(r.status, 400);
});

test('audit chain verifies, redacts secrets, and detects tampering', async () => {
  assert.equal(verifyChain(t.ctx).ok, true);
  const { audit } = await import('../src/audit.js');
  audit(t.ctx, { actor: { type: 'system' }, action: 'test.secret', detail: { api_key: 'sk-123', nested: { password: 'p', ok: 1 } } });
  const row = get(t.ctx.db, `SELECT detail_json FROM audit_events WHERE action='test.secret'`);
  assert.ok(!row.detail_json.includes('sk-123') && !row.detail_json.includes('"p"'));
  assert.equal((await t.f('GET', '/audit/verify')).data.ok, true);
  run(t.ctx.db, `UPDATE audit_events SET action='tampered' WHERE seq=(SELECT MIN(seq) FROM audit_events WHERE action='venture.created')`);
  assert.equal(verifyChain(t.ctx).ok, false);
});

test('portfolio overview and intelligence use stored data and say what is missing', async () => {
  const o = (await t.f('GET', '/portfolio/overview?days=30')).data;
  assert.ok(o.ventures.length >= 3);
  assert.equal(o.finance.cash_balance.value, null);
  const q = (await t.f('GET', '/intelligence/fastest_growing')).data;
  assert.ok(q.missing_data.length > 0);
  assert.match(q.answer, /Not enough data/);
  const cap = (await t.f('GET', '/intelligence/shared_capabilities')).data;
  assert.match(cap.answer, /No supplier records exist yet/, 'with nothing recorded it says so rather than answering none');
  assert.equal((await t.f('GET', '/intelligence/nonsense')).status, 404);
});

test('archiving a venture blocks new tasks', async () => {
  const v = (await t.f('POST', '/ventures', { name: 'Doomed' })).data;
  await t.f('PATCH', `/ventures/${v.id}`, { status: 'archived' });
  assert.equal((await t.f('POST', '/tasks', { venture_id: v.id, title: 'x' })).status, 409);
});

test('the portfolio views read the pipeline, support and workflow records too', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  await t.f('POST', `/ventures/${vid}/deals`, { title: 'Kestrel Foods', amount_cents: 240000, currency: 'USD', expected_close_on: '2026-12-22' });
  await t.f('POST', `/ventures/${vid}/tickets`, { subject: 'Export fails', body: 'It times out on long ranges.', channel: 'email' });

  const row = (await t.f('GET', '/portfolio/overview')).data.ventures.find((v) => v.id === vid);
  assert.equal(row.pipeline.open_deals, 1);
  assert.equal(row.pipeline.value_cents, 240000);
  assert.match(row.pipeline.note, /Not revenue/);
  assert.equal(row.support.awaiting_first_reply, 1);
  assert.match(row.next_action, /ticket\(s\) nobody has replied to/);

  const a = (await t.f('GET', '/intelligence/needs_attention')).data;
  const mine = a.evidence.find((e) => e.venture.id === vid);
  assert.equal(mine.tickets_awaiting_first_reply, 1);
  assert.equal(mine.deals_closing_soon, 1);
  assert.ok(mine.attention_score >= 5, 'an unanswered ticket and a deal closing soon both count');
  assert.match(a.answer, /tickets awaiting first reply/);
  assert.match(a.missing_data.join(' '), /not a judgement about which business matters most/);

  const week = (await t.f('GET', '/intelligence/this_week')).data;
  assert.match(week.answer, /a customer is holding/);
  t.close();
});

test('alerts are written when work fails or waits, and read state is per person', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const sales = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Sales', role: 'sales', objective: 'Pipeline', autonomy_level: 1, tools: ['outreach.send_email'] })).data;
  const task = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Send the pilot note', agent_id: sales.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@example.com'], subject: 'Pilot', body: 'Hello there' }, approval: { rationale: 'They asked for a pilot', expected_benefit: 'A pilot starts', downside: 'Email is not implemented' } })).data;

  let n = (await t.f('GET', '/notifications')).data;
  assert.equal(n.unread, 1);
  assert.match(n.notifications[0].message, /Approval needed/);
  assert.equal(n.notifications[0].venture_name, 'Shiplog');

  const appr = (await t.f('GET', '/approvals')).data.find((a) => a.task_id === task.id);
  await t.f('POST', `/approvals/${appr.id}/approve`, { note: 'go' });
  await t.f('POST', '/runtime/tick', {});
  n = (await t.f('GET', '/notifications')).data;
  assert.equal(n.unread, 2);
  assert.ok(n.notifications.some((x) => x.kind === 'task_failed' && /No email was sent/.test(x.message)));

  const member = await t.member('viewer@example.com', vid, 'venture_admin');
  assert.equal((await member('GET', '/notifications')).data.unread, 2, 'a member sees alerts for their own ventures');
  await t.f('POST', '/notifications/read', {});
  assert.equal((await t.f('GET', '/notifications')).data.unread, 0);
  assert.equal((await member('GET', '/notifications')).data.unread, 2, 'one person reading does not clear it for another');

  const outsider = await t.member('nobody@example.com', (await t.f('POST', '/ventures', { name: 'Elsewhere', description: 'A different venture entirely' })).data.id, 'product');
  assert.equal((await outsider('GET', '/notifications')).data.unread, 0, 'alerts do not leak across ventures');
  t.close();
});
