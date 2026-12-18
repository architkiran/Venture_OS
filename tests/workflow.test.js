import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { get as dbGet, all } from '../src/db.js';

async function setup() {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const gm = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Ops', role: 'operations', objective: 'Keep the weekly rhythm', autonomy_level: 2, tools: ['venture.read_summary', 'report.weekly_generate'] })).data;
  return { t, vid, gm };
}

test('a workflow run turns its steps into ordered tasks that the task engine owns', async () => {
  const { t, vid, gm } = await setup();
  const wf = (await t.f('POST', `/ventures/${vid}/workflows`, {
    name: 'Monday review', description: 'The weekly rhythm', cadence: 'weekly',
    steps: [
      { title: 'Read the venture summary', agent_id: gm.id, tool_name: 'venture.read_summary' },
      { title: 'Generate the weekly report', agent_id: gm.id, tool_name: 'report.weekly_generate' },
      { title: 'Read the report and decide priorities', assignee_user_id: (await t.f('GET', '/me')).data.user.id, due_days: 1, waits_for_previous: true },
    ],
  })).data;
  assert.ok(wf.next_due_on, 'a weekly workflow gets a due date');

  const started = (await t.f('POST', `/ventures/${vid}/workflows/${wf.id}/runs`, {})).data;
  assert.equal(started.task_ids.length, 3);
  const tasks = started.task_ids.map((tid) => dbGet(t.ctx.db, 'SELECT * FROM tasks WHERE id=?', tid));
  assert.equal(tasks[0].status, 'queued');
  assert.deepEqual(all(t.ctx.db, 'SELECT depends_on_id FROM task_dependencies WHERE task_id=?', tasks[1].id).map((d) => d.depends_on_id), [tasks[0].id], 'step two waits for step one');
  assert.equal(tasks[2].agent_id, null, 'a human step has no agent');

  let view = (await t.f('GET', `/ventures/${vid}/workflows/runs/${started.run_id}`)).data;
  assert.equal(view.status, 'running');
  assert.equal(view.steps_total, 3);

  for (let i = 0; i < 4; i++) await t.f('POST', '/runtime/tick', {});
  view = (await t.f('GET', `/ventures/${vid}/workflows/runs/${started.run_id}`)).data;
  assert.equal(view.steps_done, 2, 'the two tool steps ran in order');
  assert.equal(view.status, 'running', 'the human step keeps the run open');
  assert.equal((await t.f('POST', `/ventures/${vid}/workflows/${wf.id}/runs`, {})).status, 409, 'one run at a time');
  t.close();
});

test('a workflow refuses steps nobody can do', async () => {
  const { t, vid, gm } = await setup();
  const bad = (steps) => t.f('POST', `/ventures/${vid}/workflows`, { name: 'W' + Math.random(), steps });
  assert.match((await bad([{ title: 'Do a thing', tool_name: 'venture.read_summary' }])).data.error, /no agent to run it/);
  assert.match((await bad([{ title: 'Do a thing' }])).data.error, /an agent or a person/);
  assert.match((await bad([{ title: 'Send email', agent_id: gm.id, tool_name: 'outreach.send_email' }])).data.error, /does not hold/);
  const other = (await t.f('POST', '/ventures', { name: 'Elsewhere', description: 'A different venture entirely' })).data.id;
  const stranger = (await t.f('POST', `/ventures/${other}/agents`, { name: 'Theirs', role: 'operations', objective: 'Their rhythm', autonomy_level: 2, tools: ['venture.read_summary'] })).data;
  assert.match((await bad([{ title: 'Borrow an agent', agent_id: stranger.id, tool_name: 'venture.read_summary' }])).data.error, /does not belong to this venture/);
  t.close();
});

test('a step that needs approval stops the run there, and the run says so', async () => {
  const { t, vid } = await setup();
  const sales = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Sales', role: 'sales', objective: 'Pipeline', autonomy_level: 1, tools: ['document.draft', 'outreach.send_email'] })).data;
  const wf = (await t.f('POST', `/ventures/${vid}/workflows`, { name: 'Outreach push', steps: [
    { title: 'Draft the note', agent_id: sales.id, tool_name: 'document.draft', tool_input: { title: 'Pilot note', kind: 'other', body: 'Hello, we are opening pilots this month.' } },
    { title: 'Send it', agent_id: sales.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@example.com'], subject: 'Pilot', body: 'Hello there' } },
  ] })).data;
  const started = (await t.f('POST', `/ventures/${vid}/workflows/${wf.id}/runs`, {})).data;
  await t.f('POST', '/runtime/tick', {});
  const view = (await t.f('GET', `/ventures/${vid}/workflows/runs/${started.run_id}`)).data;
  assert.equal(view.steps_awaiting_approval, 1);
  assert.match(view.note_on_status, /waiting for your approval/);
  assert.equal((await t.f('GET', '/approvals')).data.length, 1, 'a workflow does not bypass the inbox');
  t.close();
});

test('an automatic workflow starts itself on the tick, once, and only when the founder turned it on', async () => {
  const { t, vid, gm } = await setup();
  const wf = (await t.f('POST', `/ventures/${vid}/workflows`, { name: 'Weekly summary', cadence: 'weekly', steps: [{ title: 'Read the venture summary', agent_id: gm.id, tool_name: 'venture.read_summary' }] })).data;

  t.ctx.now = () => new Date(Date.now() + 8 * 864e5);
  let r = (await t.f('POST', '/runtime/tick', {})).data;
  assert.deepEqual(r.started_workflows, [], 'a due workflow does not start itself unless asked to');
  const overview = (await t.f('GET', `/ventures/${vid}/workflows`)).data;
  assert.equal(overview.workflows[0].overdue, true);
  assert.match(overview.notes.join(' '), /do not start themselves/);

  await t.f('PATCH', `/ventures/${vid}/workflows/${wf.id}`, { auto_start: true });
  r = (await t.f('POST', '/runtime/tick', {})).data;
  assert.equal(r.started_workflows.length, 1);
  r = (await t.f('POST', '/runtime/tick', {})).data;
  assert.equal(r.started_workflows.length, 0, 'it does not start a second run while one is open');
  assert.equal(all(t.ctx.db, 'SELECT id FROM workflow_runs WHERE workflow_id=?', wf.id).length, 1);

  const after = (await t.f('GET', `/ventures/${vid}/workflows`)).data;
  assert.equal(after.workflows[0].overdue, false, 'the due date moved forward');
  assert.match(after.notes.join(' '), /only while the server is running/);
  assert.equal(dbGet(t.ctx.db, `SELECT trigger FROM workflow_runs WHERE workflow_id=?`, wf.id).trigger, 'schedule');
  t.close();
});

test('an archived workflow cannot be run and a failed step leaves the run incomplete', async () => {
  const { t, vid } = await setup();
  const sales = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Sales', role: 'sales', objective: 'Pipeline', autonomy_level: 2, tools: ['outreach.send_email'] })).data;
  const wf = (await t.f('POST', `/ventures/${vid}/workflows`, { name: 'Doomed', steps: [
    { title: 'Send the note', agent_id: sales.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@example.com'], subject: 'Hi', body: 'Hello there' } },
    { title: 'Log the result', assignee_user_id: (await t.f('GET', '/me')).data.user.id },
  ] })).data;
  const started = (await t.f('POST', `/ventures/${vid}/workflows/${wf.id}/runs`, {})).data;
  const appr = (await t.f('GET', '/approvals')).data[0];
  await t.f('POST', `/approvals/${appr.id}/approve`, { note: 'go' });
  for (let i = 0; i < 3; i++) await t.f('POST', '/runtime/tick', {});
  const view = (await t.f('GET', `/ventures/${vid}/workflows/runs/${started.run_id}`)).data;
  assert.equal(view.steps_blocked, 2, 'the failed send cancelled the step that depended on it');
  assert.equal(view.status, 'incomplete');
  assert.match(view.note_on_status, /The run stopped there/);
  assert.match(view.tasks[0].error, /No email was sent/);

  await t.f('PATCH', `/ventures/${vid}/workflows/${wf.id}`, { status: 'archived' });
  assert.equal((await t.f('POST', `/ventures/${vid}/workflows/${wf.id}/runs`, {})).status, 409);
  t.close();
});
