import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

const setup = async () => {
  const t = await start({ now: () => new Date() });
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  return { t, vid };
};

test('a major incident cannot be closed in silence', async () => {
  const { t, vid } = await setup();
  const inc = (await t.f('POST', `/ventures/${vid}/incidents`, { title: 'Digest emails stopped sending', severity: 'sev1', customer_impact: 'No digests delivered since 09:00' })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/incidents/${inc}/status`, { status: 'resolved' })).status, 400);
  const refused = await t.f('POST', `/ventures/${vid}/incidents/${inc}/status`, { status: 'resolved', root_cause: 'short' });
  assert.match(refused.data.error, /needs a root cause/);
  assert.match(refused.data.error, /If none was found, say so/);

  assert.equal((await t.f('POST', `/ventures/${vid}/incidents/${inc}/status`, { status: 'resolved', root_cause: 'Not established. The queue drained before we could capture it.' })).status, 200,
    'saying no cause was found is itself a recorded fact');

  const minor = (await t.f('POST', `/ventures/${vid}/incidents`, { title: 'One stale avatar image', severity: 'sev4' })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/incidents/${minor}/status`, { status: 'resolved' })).status, 200, 'a minor incident needs no postmortem');
  t.close();
});

test('incident timings are measured from what was entered, and the page says so', async () => {
  const { t, vid } = await setup();
  const detected = new Date(Date.now() - 2 * 3600e3).toISOString();
  const inc = (await t.f('POST', `/ventures/${vid}/incidents`, { title: 'Export job wedged', severity: 'sev2', detected_at: detected })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/incidents`, { title: 'From the future entirely', severity: 'sev3', detected_at: new Date(Date.now() + 864e5).toISOString() })).status, 400);

  await t.f('POST', `/ventures/${vid}/incidents/${inc}/updates`, { note: 'Restarted the worker, watching the queue.' });
  await t.f('POST', `/ventures/${vid}/incidents/${inc}/status`, { status: 'mitigated' });
  await t.f('POST', `/ventures/${vid}/incidents/${inc}/status`, { status: 'resolved', root_cause: 'A deadlock between the export worker and the nightly vacuum.' });

  const o = (await t.f('GET', `/ventures/${vid}/incidents`)).data;
  const i = o.incidents.find((x) => x.id === inc);
  assert.ok(i.time_to_resolve_minutes >= 119 && i.time_to_resolve_minutes <= 125, `measured from the detected time, got ${i.time_to_resolve_minutes}`);
  assert.equal(i.updates.length, 4, 'opening, the note, and each status change are all on the timeline');
  assert.equal(o.median_time_to_resolve_minutes.basis, 'measured');
  assert.equal(o.median_time_to_resolve_minutes.sample, 1);
  assert.match(o.notes.join(' '), /Nothing watches your software/);
  t.close();
});

test('an incident can name the release it is suspected to come from, but only a real one', async () => {
  const { t, vid } = await setup();
  const pid = (await t.f('POST', `/ventures/${vid}/products`, { name: 'Shiplog Web' })).data.id;
  const rel = (await t.f('POST', `/ventures/${vid}/releases`, { product_id: pid, version: 'v1.2.0', title: 'Digest scheduling' })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/incidents`, { title: 'Digests arriving twice', severity: 'sev3', suspected_release_id: 'nope' })).status, 400);
  const inc = (await t.f('POST', `/ventures/${vid}/incidents`, { title: 'Digests arriving twice', severity: 'sev3', suspected_release_id: rel })).data.id;
  const o = (await t.f('GET', `/ventures/${vid}/incidents`)).data;
  assert.equal(o.incidents.find((x) => x.id === inc).suspected_release_id, rel);
  assert.equal(o.open_count, 1);
  assert.equal(o.by_severity.find((s) => s.severity === 'sev3').open, 1);
  t.close();
});

test('the engineering agent opens incidents and a support role cannot', async () => {
  const { t, vid } = await setup();
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Engineering', role: 'engineering', objective: 'Track builds and incidents', autonomy_level: 2, tools: ['engineering.open_incident'] })).data;
  const task = (await t.f('POST', '/tasks', { venture_id: vid, title: 'Open an incident for the failed deploy', agent_id: agent.id, tool_name: 'engineering.open_incident', tool_input: { title: 'Deploy rolled back automatically', severity: 'sev2' } })).data;
  assert.equal(task.status, 'queued', 'an internal write runs at level 2');
  await t.f('POST', '/runtime/tick', {});
  assert.equal((await t.f('GET', `/ventures/${vid}/incidents`)).data.incidents.length, 1);

  const helper = await t.member('help@example.com', vid, 'support');
  assert.equal((await helper('GET', `/ventures/${vid}/incidents`)).status, 200, 'support can read them');
  assert.equal((await helper('POST', `/ventures/${vid}/incidents`, { title: 'Something looks wrong today', severity: 'sev3' })).status, 403);
  t.close();
});
