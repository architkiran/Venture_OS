import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

const venture = async (f) => (await f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
const TODAY = '2026-12-18';

test('a campaign counts only the spend tagged to it and only the contacts someone attributed', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const camp = (await t.f('POST', `/ventures/${vid}/campaigns`, { name: 'QA newsletter', channel: 'content', currency: 'USD', budget_cents: 50000, starts_on: '2026-12-01' })).data.id;

  await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'marketing', amount_cents: 20000, currency: 'USD', occurred_on: TODAY, description: 'Tagged to the campaign', campaign_id: camp });
  await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'marketing', amount_cents: 99000, currency: 'USD', occurred_on: TODAY, description: 'Untagged marketing spend' });
  const wrongCat = await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'hosting', amount_cents: 500, currency: 'USD', occurred_on: TODAY, campaign_id: camp });
  assert.equal(wrongCat.status, 400, 'only a marketing expense can be tagged to a campaign');

  const c1 = (await t.f('POST', `/ventures/${vid}/contacts`, { name: 'Rhea Patel', source: 'inbound', consent_basis: 'inbound_request' })).data.id;
  await t.f('POST', `/ventures/${vid}/contacts`, { name: 'Walked in', source: 'event', consent_basis: 'none_recorded' });
  await t.f('POST', `/ventures/${vid}/contacts/${c1}/campaign`, { campaign_id: camp });

  const m = (await t.f('GET', `/ventures/${vid}/marketing`)).data;
  const c = m.campaigns[0];
  assert.equal(c.spend_cents, 20000, 'untagged marketing spend is not swept into the campaign');
  assert.equal(c.attributed.contacts, 1);
  assert.equal(m.unattributed_contacts, 1);
  assert.match(m.notes.join(' '), /count towards no campaign/);
  assert.equal(c.cost_per_contact.value, 20000);
  assert.equal(c.cost_per_won_deal.value, null);
  assert.match(c.cost_per_won_deal.unavailable_reason, /No won deal is attributed/);
  assert.equal(c.budget_used_pct, 40);

  const totals = (await t.f('GET', `/ventures/${vid}/finance?days=30`)).data.metrics.find((x) => x.key === 'expenses').value;
  assert.equal(totals.USD, 119000, 'finance still counts every expense, tagged or not');
  t.close();
});

test('cost per won deal follows the pipeline, and results are measurements with a source', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const camp = (await t.f('POST', `/ventures/${vid}/campaigns`, { name: 'Trade fair', channel: 'events', currency: 'USD', budget_cents: 100000 })).data.id;
  await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'marketing', amount_cents: 80000, currency: 'USD', occurred_on: TODAY, campaign_id: camp });
  const contact = (await t.f('POST', `/ventures/${vid}/contacts`, { name: 'Ana Ruiz', source: 'event', consent_basis: 'public_business_contact' })).data.id;
  await t.f('POST', `/ventures/${vid}/contacts/${contact}/campaign`, { campaign_id: camp });
  const deal = (await t.f('POST', `/ventures/${vid}/deals`, { title: 'Harbour Bakery', contact_id: contact, amount_cents: 240000, currency: 'USD' })).data.id;

  let c = (await t.f('GET', `/ventures/${vid}/marketing`)).data.campaigns[0];
  assert.equal(c.attributed.deals, 1);
  assert.equal(c.attributed.won, 0);

  await t.f('POST', `/ventures/${vid}/deals/${deal}/close`, { outcome: 'won' });
  await t.f('POST', `/ventures/${vid}/campaigns/${camp}/results`, { metric: 'meetings', value: 12, measured_on: TODAY, source_note: 'Counted from the sign-up sheet' });
  const noSource = await t.f('POST', `/ventures/${vid}/campaigns/${camp}/results`, { metric: 'reach', value: 900, measured_on: TODAY });
  assert.equal(noSource.status, 400, 'a figure without a source is not a measurement');

  c = (await t.f('GET', `/ventures/${vid}/marketing`)).data.campaigns[0];
  assert.equal(c.attributed.won, 1);
  assert.equal(c.cost_per_won_deal.value, 80000);
  assert.deepEqual(c.totals_by_metric, [{ metric: 'meetings', value: 12 }]);
  assert.equal(c.results[0].source_note, 'Counted from the sign-up sheet');
  t.close();
});

test('a campaign moves through its states and cannot finish without the date it ended', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const camp = (await t.f('POST', `/ventures/${vid}/campaigns`, { name: 'Search ads', channel: 'search_ads', currency: 'USD', budget_cents: 10000 })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/campaigns/${camp}/status`, { status: 'paused' })).status, 409, 'a planned campaign was never running');
  await t.f('POST', `/ventures/${vid}/campaigns/${camp}/status`, { status: 'running' });
  const noDate = await t.f('POST', `/ventures/${vid}/campaigns/${camp}/status`, { status: 'finished' });
  assert.equal(noDate.status, 400);
  assert.match(noDate.data.error, /needs the date it ended/);
  assert.equal((await t.f('POST', `/ventures/${vid}/campaigns/${camp}/status`, { status: 'finished', ends_on: TODAY })).status, 200);
  assert.equal((await t.f('POST', `/ventures/${vid}/campaigns/${camp}/status`, { status: 'running' })).status, 409, 'a finished campaign stays finished');

  const over = await t.f('POST', `/ventures/${vid}/campaigns`, { name: 'Backwards', channel: 'other', currency: 'USD', starts_on: '2026-12-10', ends_on: '2026-12-01' });
  assert.equal(over.status, 400);
  t.close();
});

test('an agent can draft a campaign but cannot start it, and marketing stays out of finance and the pipeline', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Marketing', role: 'marketing', objective: 'Draft campaigns', autonomy_level: 1, tools: ['marketing.draft_campaign'] })).data;
  await t.f('POST', '/tasks', { venture_id: vid, title: 'Draft a newsletter campaign', agent_id: agent.id, tool_name: 'marketing.draft_campaign', tool_input: { name: 'QA newsletter', objective: 'Reach QA leads', channel: 'content', currency: 'USD', budget_cents: 50000 } });
  await t.f('POST', '/runtime/tick', {});
  const m = (await t.f('GET', `/ventures/${vid}/marketing`)).data;
  assert.equal(m.campaigns.length, 1);
  assert.equal(m.campaigns[0].status, 'planned', 'an agent draft is never a running campaign');
  assert.equal(m.campaigns[0].spend_cents, 0);

  const marketer = await t.member('mk@example.com', vid, 'marketing');
  assert.equal((await marketer('POST', `/ventures/${vid}/campaigns`, { name: 'Theirs', channel: 'other', currency: 'USD' })).status, 200);
  assert.equal((await marketer('GET', `/ventures/${vid}/finance`)).status, 403, 'marketing cannot read finance');
  assert.equal((await marketer('POST', `/ventures/${vid}/deals`, { title: 'Sneaky', amount_cents: 1, currency: 'USD' })).status, 403, 'marketing cannot create deals');
  const seller = await t.member('sell@example.com', vid, 'sales');
  assert.equal((await seller('POST', `/ventures/${vid}/campaigns`, { name: 'Also theirs', channel: 'other', currency: 'USD' })).status, 403);
  assert.equal((await seller('GET', `/ventures/${vid}/marketing`)).status, 200, 'sales can read what marketing produced');
  t.close();
});
