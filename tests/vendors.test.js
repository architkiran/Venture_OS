import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { seedDemo } from '../src/seed.js';

const mk = async (t, name) => (await t.f('POST', '/ventures', { name, description: `${name} does a thing worth describing` })).data.id;
const add = (t, vid, body) => t.f('POST', `/ventures/${vid}/vendors`, body);

test('a supplier bought by two ventures is reported, with the recorded spend against it', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  const b = await mk(t, 'Batchtrace');
  await add(t, a, { name: 'Stripe', category: 'payments', billing: 'usage' });
  await add(t, a, { name: 'Vercel', category: 'hosting', billing: 'monthly', cost_cents: 2000, currency: 'USD' });
  await add(t, a, { name: 'Linear', category: 'other', billing: 'monthly', cost_cents: 1600, currency: 'USD' });
  await add(t, b, { name: 'stripe ', category: 'payments', billing: 'usage' });
  await add(t, b, { name: 'Vercel', category: 'hosting', billing: 'annual', cost_cents: 24000, currency: 'USD' });

  const r = await t.f('GET', '/intelligence/shared_capabilities');
  assert.equal(r.status, 200);
  const suppliers = r.data.evidence.map((e) => e.supplier.toLowerCase().trim()).sort();
  assert.deepEqual(suppliers, ['stripe', 'vercel'], 'Linear is in one venture only, so it is not shared');

  const vercel = r.data.evidence.find((e) => e.supplier === 'Vercel');
  // $20/month in one venture, $240/year in the other, which is $20/month.
  assert.equal(vercel.monthly_usd_cents, 4000);
  assert.equal(vercel.venture_count, 2);

  const stripe = r.data.evidence.find((e) => e.supplier.toLowerCase().trim() === 'stripe');
  assert.equal(stripe.monthly_usd_cents, undefined, 'usage pricing carries no monthly figure');
  assert.equal(stripe.no_monthly_figure, 2);
  assert.match(r.data.answer, /2 supplier\(s\) are paid for by more than one venture/);
  await t.close();
});

test('the answer says what it compared and refuses to call duplicated spend a saving', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  const b = await mk(t, 'Batchtrace');
  await add(t, a, { name: 'Mapbox', category: 'data', billing: 'monthly', cost_cents: 9900, currency: 'USD' });
  await add(t, b, { name: 'Mapbox', category: 'data', billing: 'monthly', cost_cents: 9900, currency: 'USD' });
  const r = await t.f('GET', '/intelligence/shared_capabilities');
  const notes = r.data.missing_data.join(' ');
  assert.match(notes, /Compared 2 supplier record\(s\) across 2 venture\(s\)/);
  assert.match(notes, /exposure, not a saving/);
  assert.match(notes, /matched by name/);
  await t.close();
});

test('with no records the question says so rather than answering none', async () => {
  const t = await start();
  await mk(t, 'Shiplog');
  const r = await t.f('GET', '/intelligence/shared_capabilities');
  assert.match(r.data.answer, /No supplier records exist yet/);
  assert.deepEqual(r.data.evidence, []);
  await t.close();
});

test('one venture using a supplier is not a shared capability', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  await mk(t, 'Batchtrace');
  await add(t, a, { name: 'Xero', category: 'accounting', billing: 'annual', cost_cents: 42000, currency: 'USD' });
  const r = await t.f('GET', '/intelligence/shared_capabilities');
  assert.match(r.data.answer, /No supplier appears in more than one venture, across 1 record\(s\)/);
  await t.close();
});

test('a cancelled supplier leaves the comparison', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  const b = await mk(t, 'Batchtrace');
  const first = (await add(t, a, { name: 'Notion', category: 'other', billing: 'monthly', cost_cents: 1000, currency: 'USD' })).data.id;
  await add(t, b, { name: 'Notion', category: 'other', billing: 'monthly', cost_cents: 1000, currency: 'USD' });
  assert.equal((await t.f('GET', '/intelligence/shared_capabilities')).data.evidence.length, 1);

  await t.f('PATCH', `/ventures/${a}/vendors/${first}`, { status: 'cancelled' });
  const r = await t.f('GET', '/intelligence/shared_capabilities');
  assert.equal(r.data.evidence.length, 0);
  assert.match(r.data.answer, /No supplier appears in more than one venture, across 1 record\(s\)/);
  await t.close();
});

test('each currency is reported on its own, because a mixed total would be a guess', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  const b = await mk(t, 'Batchtrace');
  await add(t, a, { name: 'Figma', category: 'design', billing: 'monthly', cost_cents: 1500, currency: 'USD' });
  await add(t, b, { name: 'Figma', category: 'design', billing: 'monthly', cost_cents: 1400, currency: 'EUR' });
  const row = (await t.f('GET', '/intelligence/shared_capabilities')).data.evidence[0];
  assert.equal(row.monthly_usd_cents, 1500);
  assert.equal(row.monthly_eur_cents, 1400);
  await t.close();
});

test('a cost needs a currency, and only fixed billing carries one', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  const noCurrency = await add(t, a, { name: 'Sentry', category: 'security', billing: 'monthly', cost_cents: 2900 });
  assert.equal(noCurrency.status, 400);
  assert.match(noCurrency.data.error, /needs a currency/);

  const usagePriced = await add(t, a, { name: 'Twilio', category: 'other', billing: 'usage', cost_cents: 2900, currency: 'USD' });
  assert.equal(usagePriced.status, 400);
  assert.match(usagePriced.data.error, /usage-priced tools as usage/);
  await t.close();
});

test('case and spacing do not create a second record, but a different name does', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  await add(t, a, { name: 'Stripe', category: 'payments', billing: 'usage' });

  const sameSupplier = await add(t, a, { name: '  STRIPE  ', category: 'payments', billing: 'usage' });
  assert.equal(sameSupplier.status, 409);

  // The stated limit of name matching: this is a different key, and the answer
  // says so in its caveats rather than pretending the match is complete.
  const spelledOut = await add(t, a, { name: 'Stripe, Inc.', category: 'payments', billing: 'usage' });
  assert.equal(spelledOut.status, 200);
  await t.close();
});

test('costs are behind the finance capability, and a stranger sees nothing', async () => {
  const t = await start();
  const a = await mk(t, 'Shiplog');
  await add(t, a, { name: 'Stripe', category: 'payments', billing: 'usage' });

  const viewer = await t.member('viewer@example.com', a, 'finance_viewer');
  assert.equal((await viewer('GET', `/ventures/${a}/vendors`)).status, 200);
  assert.equal((await viewer('POST', `/ventures/${a}/vendors`, { name: 'Vercel', category: 'hosting', billing: 'usage' })).status, 403);

  const sales = await t.member('sales@example.com', a, 'sales');
  assert.equal((await sales('GET', `/ventures/${a}/vendors`)).status, 403, 'costs are not open to every role');

  assert.equal((await t.anon('GET', `/ventures/${a}/vendors`)).status, 401);
  await t.close();
});

test('the demo seed leaves suppliers the shared question can answer, and a purge removes them', async () => {
  const t = await start();
  await seedDemo(t.ctx);
  const before = await t.f('GET', '/intelligence/shared_capabilities');
  assert.ok(before.data.evidence.length >= 3, 'the seed buys at least three suppliers twice');

  await t.f('DELETE', '/admin/demo-data', {});
  const after = await t.f('GET', '/intelligence/shared_capabilities');
  assert.match(after.data.answer, /No supplier records exist yet/);
  await t.close();
});
