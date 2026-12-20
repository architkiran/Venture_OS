import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

/*
  Tests written to break the thing rather than to confirm it.

  Everything else in this suite checks that a feature works when used as
  intended. These go at it sideways: hostile input, one tenant reaching for
  another's rows, numbers at their limits, and the places where a refusal
  should be a refusal rather than a silent success.
*/

const mkv = async (t, name = 'Shiplog') => (await t.f('POST', '/ventures', { name, description: `${name} is a venture worth describing properly` })).data;

test('one venture cannot reach another\'s rows through a nested path', async () => {
  const t = await start();
  const a = await mkv(t, 'Shiplog');
  const b = await mkv(t, 'Batchtrace');
  const theirs = (await t.f('POST', `/ventures/${b.id}/capital`, { amount_cents: 100_00, currency: 'USD', period_start: '2026-12-01', period_end: '2027-01-01' })).data;
  const theirCriterion = (await t.f('POST', `/ventures/${b.id}/criteria`, { stage: 'intake', title: 'Belongs to Batchtrace', measure: 'judgement' })).data;

  // The founder can see both, so these must fail on the path not matching the
  // row, not on permission. A 200 here would mean ids are interchangeable.
  assert.equal((await t.f('DELETE', `/ventures/${a.id}/capital/${theirs.id}`)).status, 404);
  assert.equal((await t.f('DELETE', `/ventures/${a.id}/criteria/${theirCriterion.id}`)).status, 404);
  assert.equal((await t.f('POST', `/ventures/${a.id}/criteria/${theirCriterion.id}/judge`, { judged: 'met', note: 'Reaching across ventures here.' })).status, 404);

  assert.equal((await t.f('GET', `/ventures/${b.id}/capital`)).data.allocations.length, 1, 'and the row is untouched');
  await t.close();
});

test('a collaborator on one venture sees nothing of another', async () => {
  const t = await start();
  const a = await mkv(t, 'Shiplog');
  const b = await mkv(t, 'Batchtrace');
  await t.f('POST', `/ventures/${b.id}/capital`, { amount_cents: 100_00, currency: 'USD', period_start: '2026-12-01', period_end: '2027-01-01' });

  const outsider = await t.member('outsider@example.com', a.id, 'finance_viewer');
  assert.equal((await outsider('GET', `/ventures/${b.id}/capital`)).status, 404, 'a venture they cannot see is not found, not forbidden');
  assert.equal((await outsider('GET', `/ventures/${b.id}/gate`)).status, 404);
  assert.deepEqual((await outsider('GET', '/portfolio/capital')).data.map((r) => r.venture_name), ['Shiplog']);
  await t.close();
});

test('hostile strings are stored and returned as text, never executed', async () => {
  const t = await start();
  const v = await mkv(t);
  const nasty = "Robert'); DROP TABLE criteria;--";
  const made = await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: nasty, measure: 'judgement' });
  assert.equal(made.status, 200);
  assert.equal(made.data.title, nasty, 'stored verbatim');
  assert.equal((await t.f('GET', `/ventures/${v.id}/criteria`)).data.length, 1, 'the table is still there');

  const tag = '<script>window.__x=1</script>';
  const vendor = await t.f('POST', `/ventures/${v.id}/vendors`, { name: tag, category: 'other', billing: 'free' });
  assert.equal(vendor.data.name, tag, 'markup is data, not markup');
  await t.close();
});

test('numbers at the edges are refused rather than silently coerced', async () => {
  const t = await start();
  const v = await mkv(t);
  const period = { period_start: '2026-12-01', period_end: '2027-06-01' };
  for (const amount of [1.5, Number.NaN, Number.POSITIVE_INFINITY, '100', null]) {
    const r = await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: amount, currency: 'USD', ...period });
    assert.equal(r.status, 400, `amount_cents ${String(amount)} should be refused`);
  }
  const huge = await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: Number.MAX_SAFE_INTEGER, currency: 'USD', ...period });
  assert.equal(huge.status, 200, 'a large but exact integer is allowed');
  assert.equal((await t.f('GET', `/ventures/${v.id}/capital`)).data.allocations[0].amount_cents, Number.MAX_SAFE_INTEGER, 'and survives the round trip intact');
  await t.close();
});

test('a criterion target of zero is a real target, not a missing one', async () => {
  const t = await start();
  const v = await mkv(t);
  const c = await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'No tickets left open', measure: 'won_deals', comparator: 'at_most', target_value: 0 });
  assert.equal(c.status, 200, 'zero is a value, and a falsy check would have rejected it');
  assert.equal(c.data.state, 'met', 'nothing won yet, and at most zero is satisfied');
  await t.close();
});

test('unknown fields in a body do not sneak into a row', async () => {
  const t = await start();
  const v = await mkv(t);
  const r = await t.f('POST', `/ventures/${v.id}/criteria`, {
    stage: 'intake', title: 'An ordinary criterion', measure: 'judgement',
    judged: 'met', judged_by: 'somebody', is_demo: 1, id: 'chosen-by-the-caller',
  });
  assert.equal(r.status, 200);
  assert.notEqual(r.data.id, 'chosen-by-the-caller', 'the caller does not pick ids');
  assert.equal(r.data.state, 'awaiting_judgement', 'a criterion cannot be born already met');
  assert.equal(r.data.is_demo, false, 'nor flag itself as demo data');
  await t.close();
});

test('a decision on a venture that does not exist is a 404, not a crash', async () => {
  const t = await start();
  for (const path of ['/ventures/nope/gate', '/ventures/nope/capital', '/ventures/nope/criteria', '/ventures/nope/decisions']) {
    const r = await t.f('GET', path);
    assert.equal(r.status, 404, `${path} should be 404`);
  }
  assert.equal((await t.f('POST', '/ventures/nope/decisions', { kind: 'stage_gate', decision: 'hold', rationale: 'x'.repeat(30) })).status, 404);
  await t.close();
});

test('an archived venture is out of the portfolio view and refuses new work', async () => {
  const t = await start();
  const v = await mkv(t);
  await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: 100_00, currency: 'USD', period_start: '2026-12-01', period_end: '2027-06-01' });
  await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'Something to prove', measure: 'judgement' });
  await t.f('POST', `/ventures/${v.id}/decisions`, { kind: 'portfolio_review', decision: 'stop', rationale: 'Closing this one after a long look at the numbers.' });

  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.status, 'archived');
  const checks = (await t.f('GET', '/checks')).data;
  assert.equal(checks.ventures_covered, 0, 'a closed venture is not checked');
  assert.equal((await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'More work on a dead venture', measure: 'judgement' })).status, 409);
  assert.equal((await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: 1, currency: 'USD', period_start: '2027-01-01', period_end: '2027-02-01' })).status, 409,
    'and no more money is put behind it');
  assert.equal((await t.f('GET', '/portfolio/capital')).data.find((r) => r.venture_id === v.id), undefined, 'a closed venture leaves the portfolio view');
  await t.close();
});

test('the same decision submitted twice records twice and moves the stage once', async () => {
  const t = await start();
  const v = await mkv(t);
  await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'Judge it', measure: 'judgement' });
  const body = { kind: 'stage_gate', decision: 'advance', rationale: 'Advancing deliberately with this unmet.', acknowledge_unmet: true };
  assert.equal((await t.f('POST', `/ventures/${v.id}/decisions`, body)).status, 200);
  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.stage, 'research');

  // The second one is about the new stage, which has no criteria of its own.
  const second = await t.f('POST', `/ventures/${v.id}/decisions`, body);
  assert.equal(second.status, 409);
  assert.match(second.data.error, /Write the criteria first/);
  assert.equal((await t.f('GET', `/ventures/${v.id}`)).data.stage, 'research', 'and nothing moved');
  await t.close();
});

test('money is held in integer cents end to end, with no float drift', async () => {
  const t = await start();
  const v = await mkv(t);
  await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: 10_00, currency: 'USD', period_start: '2026-12-01', period_end: '2027-06-01' });
  for (let i = 0; i < 10; i++) {
    await t.f('POST', `/ventures/${v.id}/finance/expenses`, { category: 'other', amount_cents: 10, currency: 'USD', occurred_on: '2026-12-05', description: 'A ten cent charge' });
  }
  const a = (await t.f('GET', `/ventures/${v.id}/capital`)).data.allocations[0];
  assert.equal(a.spent_cents, 100, 'ten lots of ten cents is exactly one dollar');
  assert.equal(a.remaining_cents, 900);
  assert.equal(Number.isInteger(a.spent_cents) && Number.isInteger(a.remaining_cents), true);
  await t.close();
});

test('the audit chain still verifies after the new writes', async () => {
  const t = await start();
  const v = await mkv(t);
  await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: 100_00, currency: 'USD', period_start: '2026-12-01', period_end: '2027-06-01' });
  const c = (await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'Judge it', measure: 'judgement' })).data;
  await t.f('POST', `/ventures/${v.id}/criteria/${c.id}/judge`, { judged: 'met', note: 'Looked at it properly and it holds up.' });
  await t.f('POST', `/ventures/${v.id}/decisions`, { kind: 'stage_gate', decision: 'advance', rationale: 'Everything for intake is done and recorded.' });
  await t.f('POST', `/ventures/${v.id}/vendors`, { name: 'Stripe', category: 'payments', billing: 'usage' });

  const r = (await t.f('GET', '/audit/verify')).data;
  assert.equal(r.ok, true, 'every new module appends to the chain correctly');
  await t.close();
});

test('an export carries the new tables and still leaks no secrets', async () => {
  const t = await start();
  const v = await mkv(t);
  await t.f('POST', `/ventures/${v.id}/capital`, { amount_cents: 100_00, currency: 'USD', period_start: '2026-12-01', period_end: '2027-06-01' });
  await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'Judge it', measure: 'judgement' });
  const dump = (await t.f('GET', '/export')).data;
  const text = JSON.stringify(dump);
  assert.match(text, /allocations/);
  assert.match(text, /criteria/);
  assert.doesNotMatch(text, /token_hash/);
  assert.doesNotMatch(text, /password/i);
  await t.close();
});

test('a GET never changes anything', async () => {
  const t = await start();
  const v = await mkv(t);
  await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: 'Judge it', measure: 'judgement' });
  const before = (await t.f('GET', '/audit')).data.length;
  for (const p of [`/ventures/${v.id}/gate`, `/ventures/${v.id}/capital`, `/ventures/${v.id}/criteria`, '/portfolio/capital', '/checks', '/measures']) {
    await t.f('GET', p);
  }
  assert.equal((await t.f('GET', '/audit')).data.length, before, 'reading wrote nothing to the log');
  await t.close();
});

test('every criterion measure returns a number for an empty venture, not a crash', async () => {
  const t = await start();
  const v = await mkv(t);
  const measures = (await t.f('GET', '/measures')).data;
  assert.ok(measures.length >= 8);
  for (const m of measures.filter((x) => x.key !== 'judgement')) {
    const c = await t.f('POST', `/ventures/${v.id}/criteria`, { stage: 'intake', title: `Measuring ${m.label} on an empty venture`, measure: m.key, target_value: 1 });
    assert.equal(c.status, 200, `${m.key} should be creatable`);
    assert.equal(typeof c.data.actual_value, 'number', `${m.key} must read a number from an empty venture`);
    assert.equal(c.data.state, 'not_met');
  }
  await t.close();
});
