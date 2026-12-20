import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, advance } from './helpers.js';

const mk = async (t, name = 'Shiplog') => (await t.f('POST', '/ventures', { name, description: `${name} is a venture worth describing properly` })).data;
const give = (t, vid, body) => t.f('POST', `/ventures/${vid}/capital`, body);
const spend = (t, vid, cents, on, currency = 'USD') => t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'other', amount_cents: cents, currency, occurred_on: on, description: 'Recorded for a capital test' });
const cap = (t, vid) => t.f('GET', `/ventures/${vid}/capital`);

// The fixture clock sits at 2026-12-18.
const PERIOD = { period_start: '2026-12-01', period_end: '2027-05-31' };

test('an allocation counts only the spend inside its own period and currency', async () => {
  const t = await start();
  const v = await mk(t);
  assert.equal((await give(t, v.id, { amount_cents: 5_000_00, currency: 'USD', ...PERIOD })).status, 200);

  await spend(t, v.id, 1_000_00, '2026-12-10');
  await spend(t, v.id, 900_00, '2026-11-20');           // before the period starts
  await spend(t, v.id, 400_00, '2026-12-11', 'EUR');     // a currency this allocation does not cover

  const c = (await cap(t, v.id)).data;
  const a = c.allocations[0];
  assert.equal(a.spent_cents, 1_000_00);
  assert.equal(a.remaining_cents, 4_000_00);
  assert.equal(a.used_pct, 20);
  assert.equal(a.overspent, false);
  assert.equal(a.live, true);
  assert.deepEqual(c.unallocated_spend_by_currency, { USD: 900_00, EUR: 400_00 });
  await t.close();
});

test('it is allocated capital, and the wording never calls it cash', async () => {
  const t = await start();
  const v = await mk(t);
  await give(t, v.id, { amount_cents: 1_000_00, currency: 'USD', ...PERIOD });
  const notes = (await cap(t, v.id)).data.notes.join(' ');
  assert.match(notes, /not cash/);
  assert.match(notes, /remaining against a decision/);
  await t.close();
});

test('burn and months left come from elapsed time, and are withheld while the period is too young', async () => {
  const t = await start();
  const v = await mk(t);
  // A period that began yesterday: too little elapsed to call anything a rate.
  await give(t, v.id, { amount_cents: 6_000_00, currency: 'USD', period_start: '2026-12-17', period_end: '2027-06-17' });
  await spend(t, v.id, 500_00, '2026-12-17');
  const young = (await cap(t, v.id)).data.allocations[0];
  assert.equal(young.monthly_burn_cents, null);
  assert.match(young.burn_basis, /two weeks/);
  assert.equal(young.months_limited_by, 'period', 'with no rate, all that is known is the end date');
  assert.match(young.months_basis, /time left until 2027-06-17/);

  advance(t, 60);
  const older = (await cap(t, v.id)).data.allocations[0];
  assert.ok(older.monthly_burn_cents > 0, 'with two months elapsed there is a rate to report');
  assert.ok(older.months_of_allocation_left > 0);
  assert.match(older.burn_basis, /months elapsed/);
  await t.close();
});

test('overspending is reported rather than clamped', async () => {
  const t = await start();
  const v = await mk(t);
  await give(t, v.id, { amount_cents: 500_00, currency: 'USD', ...PERIOD });
  await spend(t, v.id, 800_00, '2026-12-05');
  const a = (await cap(t, v.id)).data.allocations[0];
  assert.equal(a.overspent, true);
  assert.equal(a.remaining_cents, -300_00);
  assert.equal(a.months_of_allocation_left, 0, 'nothing remains, so nothing is left');
  assert.equal(a.months_limited_by, 'money');
  assert.match((await cap(t, v.id)).data.notes.join(' '), /spent past its amount/);
  await t.close();
});

test('two allocations in one currency cannot overlap', async () => {
  const t = await start();
  const v = await mk(t);
  await give(t, v.id, { amount_cents: 100_00, currency: 'USD', ...PERIOD });
  const clash = await give(t, v.id, { amount_cents: 100_00, currency: 'USD', period_start: '2027-01-01', period_end: '2027-08-01' });
  assert.equal(clash.status, 400);
  assert.match(clash.data.error, /already covers/);

  assert.equal((await give(t, v.id, { amount_cents: 100_00, currency: 'EUR', ...PERIOD })).status, 200, 'a different currency is a different envelope');
  assert.equal((await give(t, v.id, { amount_cents: 100_00, currency: 'USD', period_start: '2027-06-01', period_end: '2027-12-01' })).status, 200, 'a later period is fine');
  await t.close();
});

test('a period must end after it starts, and an amount must be positive', async () => {
  const t = await start();
  const v = await mk(t);
  assert.equal((await give(t, v.id, { amount_cents: 100_00, currency: 'USD', period_start: '2027-05-01', period_end: '2027-05-01' })).status, 400);
  assert.equal((await give(t, v.id, { amount_cents: 0, currency: 'USD', ...PERIOD })).status, 400);
  assert.equal((await give(t, v.id, { amount_cents: -5, currency: 'USD', ...PERIOD })).status, 400);
  assert.equal((await give(t, v.id, { amount_cents: 100, currency: 'US', ...PERIOD })).status, 400);
  await t.close();
});

test('with no allocation the spend is still visible and the gap is stated', async () => {
  const t = await start();
  const v = await mk(t);
  await spend(t, v.id, 250_00, '2026-12-10');
  const c = (await cap(t, v.id)).data;
  assert.deepEqual(c.allocations, []);
  assert.deepEqual(c.unallocated_spend_by_currency, { USD: 250_00 });
  assert.match(c.notes.join(' '), /No allocation covers today/);
  await t.close();
});

test('removing an allocation leaves its spend uncovered rather than hiding it', async () => {
  const t = await start();
  const v = await mk(t);
  const a = (await give(t, v.id, { amount_cents: 900_00, currency: 'USD', ...PERIOD })).data;
  await spend(t, v.id, 300_00, '2026-12-05');
  assert.equal((await t.f('DELETE', `/ventures/${v.id}/capital/${a.id}`)).status, 200);
  const c = (await cap(t, v.id)).data;
  assert.deepEqual(c.unallocated_spend_by_currency, { USD: 300_00 });
  await t.close();
});

test('capital is money, so it sits behind the finance capability', async () => {
  const t = await start();
  const v = await mk(t);
  await give(t, v.id, { amount_cents: 100_00, currency: 'USD', ...PERIOD });

  const viewer = await t.member('viewer@example.com', v.id, 'finance_viewer');
  assert.equal((await viewer('GET', `/ventures/${v.id}/capital`)).status, 200);
  assert.equal((await viewer('POST', `/ventures/${v.id}/capital`, { amount_cents: 1, currency: 'USD', ...PERIOD })).status, 403);

  const sales = await t.member('sales@example.com', v.id, 'sales');
  assert.equal((await sales('GET', `/ventures/${v.id}/capital`)).status, 403);
  assert.equal((await t.anon('GET', `/ventures/${v.id}/capital`)).status, 401);
  await t.close();
});

test('the portfolio view puts every venture on the same row shape', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  const b = await mk(t, 'Batchtrace');
  await give(t, a.id, { amount_cents: 5_000_00, currency: 'USD', ...PERIOD });
  await spend(t, a.id, 1_000_00, '2026-12-05');

  const rows = (await t.f('GET', '/portfolio/capital')).data;
  assert.equal(rows.length, 2);
  const shiplog = rows.find((r) => r.venture_name === 'Shiplog');
  assert.equal(shiplog.allocated.USD, 5_000_00);
  assert.equal(shiplog.spent.USD, 1_000_00);
  assert.equal(shiplog.remaining.USD, 4_000_00);
  assert.equal(shiplog.has_allocation, true);

  const other = rows.find((r) => r.venture_name === 'Batchtrace');
  assert.equal(other.has_allocation, false, 'a venture with nothing behind it says so rather than reporting zero');
  assert.deepEqual(other.allocated, {});
  await t.close();
});

test('an allocation never outlasts its own end date, however light the spend', async () => {
  const t = await start();
  const v = await mk(t);
  // A large budget, a tiny trickle of spend, and a period that ends in weeks.
  await give(t, v.id, { amount_cents: 600_000_00, currency: 'USD', period_start: '2026-09-01', period_end: '2027-01-31' });
  await spend(t, v.id, 100_00, '2026-10-01');

  const a = (await cap(t, v.id)).data.allocations[0];
  assert.equal(a.months_limited_by, 'period', 'the date runs out long before the money does');
  assert.ok(a.months_of_allocation_left < 2, `expected under two months, got ${a.months_of_allocation_left}`);
  assert.match(a.months_basis, /the allocation ends 2027-01-31/);
});

test('when the money runs out first, that is what is reported', async () => {
  const t = await start();
  const v = await mk(t);
  await give(t, v.id, { amount_cents: 1_000_00, currency: 'USD', period_start: '2026-10-18', period_end: '2028-10-18' });
  await spend(t, v.id, 400_00, '2026-11-01');
  const a = (await cap(t, v.id)).data.allocations[0];
  assert.equal(a.months_limited_by, 'money');
  assert.match(a.months_basis, /money runs out before the period does/);
});
