import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

const mk = async (t, name = 'Shiplog') => (await t.f('POST', '/ventures', { name, description: `${name} is a venture worth describing properly` })).data;
const crit = (t, vid, body) => t.f('POST', `/ventures/${vid}/criteria`, body);
const decide = (t, vid, body) => t.f('POST', `/ventures/${vid}/decisions`, body);
const GATE = (t, vid) => t.f('GET', `/ventures/${vid}/gate`);
const WHY = 'We have enough signal to justify the next stage of work here.';

test('a criterion is counted from records, not asserted', async () => {
  const t = await start();
  const v = await mk(t);
  const c = await crit(t, v.id, { stage: 'intake', title: 'Ten customer interviews', measure: 'customer_interviews', target_value: 10 });
  assert.equal(c.status, 200);
  assert.equal(c.data.state, 'not_met');
  assert.equal(c.data.actual_value, 0);
  assert.match(c.data.basis, /Counted from stored records/);

  for (let i = 0; i < 10; i++) {
    await t.f('POST', `/ventures/${v.id}/knowledge`, { title: `Interview ${i}`, kind: 'interview', credibility: 'medium', accessed_on: '2026-12-01' });
  }
  const after = (await GATE(t, v.id)).data;
  assert.equal(after.criteria[0].state, 'met');
  assert.equal(after.criteria[0].actual_value, 10);
  assert.equal(after.can_advance_cleanly, true);
  await t.close();
});

test('a measurable criterion cannot be marked met by hand', async () => {
  const t = await start();
  const v = await mk(t);
  const c = (await crit(t, v.id, { stage: 'intake', title: 'Five won deals', measure: 'won_deals', target_value: 5 })).data;
  const r = await t.f('POST', `/ventures/${v.id}/criteria/${c.id}/judge`, { judged: 'met', note: 'Feels about right to me' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /read from records/);
  await t.close();
});

test('a judgement needs a person and a reason', async () => {
  const t = await start();
  const v = await mk(t);
  const c = (await crit(t, v.id, { stage: 'intake', title: 'Founders believe the wedge is real', measure: 'judgement' })).data;
  assert.equal(c.state, 'awaiting_judgement');
  assert.equal(c.actual_value, null);

  assert.equal((await t.f('POST', `/ventures/${v.id}/criteria/${c.id}/judge`, { judged: 'met', note: 'yes' })).status, 400);

  const ok = await t.f('POST', `/ventures/${v.id}/criteria/${c.id}/judge`, { judged: 'met', note: 'Three of five interviewees described the problem unprompted.' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.state, 'met');
  assert.match(ok.data.basis, /Recorded by a person/);
  await t.close();
});

test('a judgement criterion takes no target, and a measured one requires one', async () => {
  const t = await start();
  const v = await mk(t);
  assert.equal((await crit(t, v.id, { stage: 'intake', title: 'A feeling with a number', measure: 'judgement', target_value: 3 })).status, 400);
  const noTarget = await crit(t, v.id, { stage: 'intake', title: 'Some paying customers', measure: 'paying_customers' });
  assert.equal(noTarget.status, 400);
  assert.match(noTarget.data.error, /needs a target value/);
  await t.close();
});

test('criteria cannot be written for a stage the venture has already left', async () => {
  const t = await start();
  const v = await mk(t);
  await crit(t, v.id, { stage: 'intake', title: 'Anything at all recorded', measure: 'judgement' });
  await t.f('POST', `/ventures/${v.id}/criteria/${(await GATE(t, v.id)).data.criteria[0].id}/judge`, { judged: 'met', note: 'Recorded so the gate can be passed in this test.' });
  await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: WHY });

  const late = await crit(t, v.id, { stage: 'intake', title: 'A target invented afterwards', measure: 'won_deals', target_value: 1 });
  assert.equal(late.status, 400);
  assert.match(late.data.error, /after the fact is not a criterion/);
  await t.close();
});

test('advancing with criteria unmet is refused until it is acknowledged, and the acknowledgement is recorded', async () => {
  const t = await start();
  const v = await mk(t);
  await crit(t, v.id, { stage: 'intake', title: 'Twenty paying customers', measure: 'paying_customers', target_value: 20 });

  const blocked = await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: WHY });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /Twenty paying customers/);
  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.stage, 'intake', 'a refused decision moves nothing');

  const forced = await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: 'The target was wrong: this is a pilot, not a self-serve product.', acknowledge_unmet: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.data.unmet_acknowledged, true);
  assert.deepEqual(forced.data.evidence.unmet_titles, ['Twenty paying customers']);
  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.stage, 'research');
  await t.close();
});

test('the decision records the evidence as it stood, not as it later became', async () => {
  const t = await start();
  const v = await mk(t);
  await crit(t, v.id, { stage: 'intake', title: 'Two interviews', measure: 'customer_interviews', target_value: 2 });
  await t.f('POST', `/ventures/${v.id}/knowledge`, { title: 'Interview A', kind: 'interview', credibility: 'medium', accessed_on: '2026-12-01' });

  const d = (await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: 'Going on with one interview, deliberately.', acknowledge_unmet: true })).data;
  assert.equal(d.evidence.criteria[0].actual, 1);

  await t.f('POST', `/ventures/${v.id}/knowledge`, { title: 'Interview B', kind: 'interview', credibility: 'medium', accessed_on: '2026-12-02' });
  const stored = (await t.f('GET', `/ventures/${v.id}/decisions`)).data[0];
  assert.equal(stored.evidence.criteria[0].actual, 1, 'the snapshot does not move with the data');
  await t.close();
});

test('advancing needs criteria to exist at all, and a rationale worth reading', async () => {
  const t = await start();
  const v = await mk(t);
  const nothing = await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: WHY });
  assert.equal(nothing.status, 409);
  assert.match(nothing.data.error, /Write the criteria first/);

  await crit(t, v.id, { stage: 'intake', title: 'Anything', measure: 'judgement' });
  assert.equal((await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: 'ok' })).status, 400, 'a one-word rationale is not a rationale');
  await t.close();
});

test('a stage gate and a portfolio review accept different decisions', async () => {
  const t = await start();
  const v = await mk(t);
  assert.equal((await decide(t, v.id, { kind: 'stage_gate', decision: 'scale', rationale: WHY })).status, 400);
  const review = await decide(t, v.id, { kind: 'portfolio_review', decision: 'advance', rationale: WHY });
  assert.equal(review.status, 400);
  assert.match(review.data.error, /scale, hold, pause, stop/);
  await t.close();
});

test('pausing and stopping take effect, and stopping cancels the open work', async () => {
  const t = await start();
  const v = await mk(t);
  await t.f('POST', '/tasks', { venture_id: v.id, title: 'Something in flight', assigned_user_id: null });

  await decide(t, v.id, { kind: 'portfolio_review', decision: 'pause', rationale: 'Parking this while the other two ventures need the attention.' });
  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.status, 'paused');

  await decide(t, v.id, { kind: 'portfolio_review', decision: 'stop', rationale: 'Eighteen months in with no willingness to pay. Closing it.' });
  const closed = (await t.f('GET', `/ventures/${v.id}`)).data;
  assert.equal(closed.status, 'archived');
  const tasks = (await t.f('GET', `/tasks?venture_id=${v.id}`)).data;
  assert.ok(tasks.every((x) => x.status === 'cancelled'), 'open work stops with the venture');

  const again = await decide(t, v.id, { kind: 'portfolio_review', decision: 'hold', rationale: 'Trying to decide something about a closed venture.' });
  assert.equal(again.status, 409);
  await t.close();
});

test('a stage cannot be set directly any more; it follows from a decision', async () => {
  const t = await start();
  const v = await mk(t);
  const r = await t.f('PATCH', `/ventures/${v.id}`, { stage: 'operating' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /result of a decision/);
  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.stage, 'intake');
  await t.close();
});

test('the gate says plainly when nothing has been written down', async () => {
  const t = await start();
  const v = await mk(t);
  const g = (await GATE(t, v.id)).data;
  assert.equal(g.criteria.length, 0);
  assert.equal(g.can_advance_cleanly, false);
  assert.match(g.notes.join(' '), /No criteria are recorded for intake/);
  assert.equal(g.next_stage, 'research');
  await t.close();
});

test('the last stage has no next, and says so', async () => {
  const t = await start();
  const v = await mk(t);
  for (const stage of ['intake', 'research', 'assessment', 'validation', 'specification', 'build_handoff', 'launch_readiness']) {
    const c = (await crit(t, v.id, { stage, title: `Done with ${stage}`, measure: 'judgement' })).data;
    await t.f('POST', `/ventures/${v.id}/criteria/${c.id}/judge`, { judged: 'met', note: `Finished the ${stage} work and reviewed it.` });
    const r = await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: `Moving on from ${stage} with the work done.` });
    assert.equal(r.status, 200, `advancing from ${stage}`);
  }
  const g = (await GATE(t, v.id)).data;
  assert.equal(g.stage, 'operating');
  assert.equal(g.next_stage, null);
  assert.match(g.notes.join(' '), /last stage/);
  assert.equal((await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: WHY })).status, 409);
  await t.close();
});

test('only a manager writes criteria and decisions; a collaborator can read them', async () => {
  const t = await start();
  const v = await mk(t);
  await crit(t, v.id, { stage: 'intake', title: 'Something', measure: 'judgement' });

  const sales = await t.member('sales@example.com', v.id, 'sales');
  assert.equal((await sales('GET', `/ventures/${v.id}/gate`)).status, 200);
  assert.equal((await sales('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'Mine now', measure: 'judgement' })).status, 403);
  assert.equal((await sales('POST', `/ventures/${v.id}/decisions`, { kind: 'stage_gate', decision: 'hold', rationale: WHY })).status, 403);
  assert.equal((await t.anon('GET', `/ventures/${v.id}/gate`)).status, 401);
  await t.close();
});

test('every decision is in the audit log with what it moved', async () => {
  const t = await start();
  const v = await mk(t);
  await crit(t, v.id, { stage: 'intake', title: 'Judge it', measure: 'judgement' });
  await decide(t, v.id, { kind: 'stage_gate', decision: 'advance', rationale: 'Moving on deliberately with this unmet.', acknowledge_unmet: true });
  const audit = (await t.f('GET', '/audit')).data;
  const entry = audit.find((a) => a.action === 'venture.decided');
  assert.ok(entry, 'the decision is in the log');
  assert.equal(entry.detail.from, 'intake');
  assert.equal(entry.detail.to, 'research');
  assert.deepEqual(entry.detail.unmet, ['Judge it']);
  await t.close();
});
