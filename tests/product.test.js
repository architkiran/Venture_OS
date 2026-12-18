import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { get as dbGet, all } from '../src/db.js';

const venture = async (f) => (await f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;

test('requirements move only through legal states and record whether evidence backs them', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web', summary: 'The web app' })).data.id;
  const ev = (await t.f('POST', `/ventures/${vid}/evidence`, { claim: 'Three teams asked for per-repo digests', kind: 'primary', source_note: 'Interviews, Dec 2026', observed_on: '2026-12-02', confidence: 'medium' })).data.id;

  const backed = await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Per-repo digest email', kind: 'functional', priority: 'must', evidence_id: ev });
  const guessed = await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Dark mode', kind: 'non_functional', priority: 'could' });
  assert.equal(backed.data.status, 'proposed', 'a new requirement is proposed, never accepted');

  assert.equal((await t.f('POST', `/ventures/${vid}/requirements/${backed.data.id}/status`, { status: 'built' })).status, 409, 'proposed cannot jump to built');
  assert.equal((await t.f('POST', `/ventures/${vid}/requirements/${backed.data.id}/status`, { status: 'accepted' })).status, 200);

  const bogus = await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Bad evidence link', kind: 'functional', priority: 'should', evidence_id: 'nope' });
  assert.equal(bogus.status, 400);

  const p = (await t.f('GET', `/ventures/${vid}/product`)).data;
  assert.equal(p.counts.unevidenced, 1);
  assert.match(p.notes.join(' '), /cite no recorded evidence/);
  assert.equal(p.requirements.find((r) => r.id === guessed.data.id).evidence_id, null);
  t.close();
});

test('a roadmap item cannot build on unaccepted scope and cannot ship without a release', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' })).data.id;
  const r1 = (await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Digest email', kind: 'functional', priority: 'must' })).data.id;
  const r2 = (await t.f('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Weekly schedule picker', kind: 'functional', priority: 'should' })).data.id;
  const item = (await t.f('POST', `/ventures/${vid}/roadmap`, { product_id: pid, title: 'Digest v1', horizon: 'now', requirement_ids: [r1, r2] })).data.id;

  assert.equal((await t.f('POST', `/ventures/${vid}/roadmap/${item}/status`, { status: 'planned' })).status, 200);
  const blocked = await t.f('POST', `/ventures/${vid}/roadmap/${item}/status`, { status: 'in_build' });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /Digest email/, 'the error names the requirements still open');

  for (const r of [r1, r2]) await t.f('POST', `/ventures/${vid}/requirements/${r}/status`, { status: 'accepted' });
  assert.equal((await t.f('POST', `/ventures/${vid}/roadmap/${item}/status`, { status: 'in_build' })).status, 200);

  const rel = (await t.f('POST', `/ventures/${vid}/releases`, { product_id: pid, version: 'v0.1.0', title: 'First digest' })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/roadmap/${item}/status`, { status: 'shipped', release_id: rel })).status, 409, 'the release is not released yet');
  assert.equal((await t.f('POST', `/ventures/${vid}/roadmap/${item}/status`, { status: 'shipped' })).status, 400, 'shipping needs a release');

  await t.f('POST', `/ventures/${vid}/releases/${rel}/status`, { status: 'released' });
  assert.equal((await t.f('POST', `/ventures/${vid}/roadmap/${item}/status`, { status: 'shipped', release_id: rel })).status, 200);
  const p = (await t.f('GET', `/ventures/${vid}/product`)).data;
  assert.deepEqual(p.requirements.map((r) => r.status), ['built', 'built'], 'shipping marks the accepted requirements built');
  t.close();
});

test('a deployment is only live when it has a URL, and roles split product work from release authority', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' })).data.id;
  const rel = (await t.f('POST', `/ventures/${vid}/releases`, { product_id: pid, version: 'v1', title: 'Launch' })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/releases/${rel}/deployments`, { environment: 'production', status: 'live' })).status, 400);
  assert.equal((await t.f('POST', `/ventures/${vid}/releases/${rel}/deployments`, { environment: 'production', status: 'live', url: 'https://shiplog.example.com' })).status, 200);

  const pmUser = await t.member('pm@example.com', vid, 'product');
  assert.equal((await pmUser('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Search', kind: 'functional', priority: 'should' })).status, 200);
  assert.equal((await pmUser('POST', `/ventures/${vid}/releases`, { version: 'v2', title: 'Sneaky' })).status, 403, 'product role cannot declare a release');

  const marketer = await t.member('mk@example.com', vid, 'marketing');
  assert.equal((await marketer('GET', `/ventures/${vid}/product`)).status, 200, 'marketing can read the roadmap');
  assert.equal((await marketer('POST', `/ventures/${vid}/requirements`, { product_id: pid, title: 'Landing page copy', kind: 'functional', priority: 'could' })).status, 403);
  t.close();
});

test('a deployed AI Company build creates one release and does not claim a URL it was not given', async () => {
  const t = await start();
  const vid = await venture(t.f);
  await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' });
  await t.f('PUT', '/integrations/ai_company', { mode: 'mock' });
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'PM', role: 'product_manager', objective: 'Ship the first build', autonomy_level: 2, tools: ['aicompany.submit_brief', 'aicompany.poll'] })).data;

  const brief = { product_purpose: 'Digest emails for release notes', user_roles: ['admin'], functional_requirements: ['send a weekly digest'], user_journeys: [], data_model_expectations: 'repos, digests', integrations: [], security_privacy_requirements: 'no PII beyond email', design_direction: 'plain', acceptance_criteria: ['a digest arrives'], testing_requirements: 'unit', deployment_expectations: 'single region' };
  const submit = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Submit brief', agent_id: agent.id, tool_name: 'aicompany.submit_brief', tool_input: { brief }, approval: { rationale: 'Validated with three teams', expected_benefit: 'First usable build', downside: 'Spend on a build we may change' } })).data;
  assert.equal(submit.status, 'awaiting_approval', 'an external call waits for the founder');
  const appr = (await t.f('GET', '/approvals')).data.find((a) => a.task_id === submit.id);
  await t.f('POST', `/approvals/${appr.id}/approve`, { note: 'go' });
  await t.f('POST', '/runtime/tick', {});

  for (let i = 0; i < 5; i++) {
    await t.f('POST', '/tasks', { venture_id: vid, title: `Poll ${i}`, agent_id: agent.id, tool_name: 'aicompany.poll' });
    await t.f('POST', '/runtime/tick', {});
  }
  const job = dbGet(t.ctx.db, 'SELECT * FROM ai_company_jobs WHERE venture_id=?', vid);
  assert.equal(job.status, 'deployed');

  const p = (await t.f('GET', `/ventures/${vid}/product`)).data;
  assert.equal(p.releases.length, 1, 'repeated polls create exactly one release');
  assert.equal(p.releases[0].ai_company_job_id, job.id);
  assert.equal(p.deployments[0].status, 'pending', 'the mock returned no URL, so nothing is called live');
  assert.equal(p.deployments[0].url, null);
  assert.match(p.releases[0].notes, /No software was built/);
  assert.match(p.notes.join(' '), /no URL/);
  assert.equal((await t.f('GET', `/ventures/${vid}`)).data.status, 'launch');
  assert.equal(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='release.from_ai_company'`).length, 1);
  t.close();
});

test('an agent proposing a requirement needs the tool and gets no say in whether it is accepted', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' })).data.id;
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Researcher', role: 'market_researcher', objective: 'Find what users need', autonomy_level: 1, tools: ['product.propose_requirement'] })).data;
  const task = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Propose digest requirement', agent_id: agent.id, tool_name: 'product.propose_requirement', tool_input: { product_id: pid, title: 'Per-repo digest', kind: 'functional', priority: 'must' } })).data;
  assert.equal(task.status, 'queued', 'a draft-impact tool runs at level 1 without approval');
  await t.f('POST', '/runtime/tick', {});
  const p = (await t.f('GET', `/ventures/${vid}/product`)).data;
  assert.equal(p.requirements.length, 1);
  assert.equal(p.requirements[0].status, 'proposed');
  assert.equal(p.requirements[0].source, 'agent');

  const noTool = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Plan roadmap', agent_id: agent.id, tool_name: 'product.plan_roadmap_item', tool_input: { product_id: pid, title: 'Digest v1', horizon: 'now' } }));
  assert.equal(noTool.status, 403, 'the agent has no roadmap tool');
  t.close();
});
