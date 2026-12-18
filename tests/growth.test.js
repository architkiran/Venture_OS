import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { all } from '../src/db.js';

const TODAY = '2026-12-18';

async function venture(t, name) {
  const vid = (await t.f('POST', '/ventures', { name, description: `${name} does a thing worth describing` })).data.id;
  return vid;
}
async function campaign(t, vid, name, channel, spendCents, contacts, wins) {
  const cid = (await t.f('POST', `/ventures/${vid}/campaigns`, { name, channel, currency: 'USD', budget_cents: 1000000 })).data.id;
  if (spendCents) await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'marketing', amount_cents: spendCents, currency: 'USD', occurred_on: TODAY, campaign_id: cid });
  for (let i = 0; i < contacts; i++) {
    const c = (await t.f('POST', `/ventures/${vid}/contacts`, { name: `${name} contact ${i}`, source: 'inbound', consent_basis: 'inbound_request' })).data.id;
    await t.f('POST', `/ventures/${vid}/contacts/${c}/campaign`, { campaign_id: cid });
    if (i < wins) {
      const d = (await t.f('POST', `/ventures/${vid}/deals`, { title: `${name} deal ${i}`, contact_id: c, amount_cents: 100000, currency: 'USD' })).data.id;
      await t.f('POST', `/ventures/${vid}/deals/${d}/close`, { outcome: 'won', create_customer: true });
    }
  }
  return cid;
}

test('the growth view ranks channels across ventures on what was actually recorded', async () => {
  const t = await start();
  const a = await venture(t, 'Shiplog');
  const b = await venture(t, 'Batchtrace');
  await campaign(t, a, 'Newsletter A', 'content', 20000, 4, 2);
  await campaign(t, b, 'Newsletter B', 'content', 10000, 2, 2);
  await campaign(t, a, 'Trade fair', 'events', 160000, 2, 1);

  const g = (await t.f('GET', '/portfolio/growth')).data;
  const content = g.by_channel.find((c) => c.channel === 'content');
  assert.equal(content.ventures.length, 2, 'the same channel is pooled across ventures');
  assert.equal(content.spend_cents, 30000);
  assert.equal(content.won, 4);
  assert.equal(content.cost_per_won.value, 7500);
  assert.equal(g.by_channel.find((c) => c.channel === 'events').cost_per_won.value, 160000);
  assert.equal(g.cheapest_channel.channel, 'content');
  assert.match(g.answer, /content has the lowest cost per won deal at 75.00 USD/);
  assert.deepEqual(g.shared_channels, [{ channel: 'content', ventures: ['Batchtrace', 'Shiplog'] }], 'ventures are listed in a stable order');
  assert.match(g.note, /not what worked/);
  t.close();
});

test('money in different currencies is never added together, and untagged spend is reported apart', async () => {
  const t = await start();
  const vid = await venture(t, 'Shiplog');
  await campaign(t, vid, 'USD content', 'content', 10000, 2, 1);
  const eur = (await t.f('POST', `/ventures/${vid}/campaigns`, { name: 'EUR content', channel: 'content', currency: 'EUR' })).data.id;
  await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'marketing', amount_cents: 50000, currency: 'EUR', occurred_on: TODAY, campaign_id: eur });
  await t.f('POST', `/ventures/${vid}/finance/expenses`, { category: 'marketing', amount_cents: 77000, currency: 'USD', occurred_on: TODAY, description: 'Untagged' });

  const g = (await t.f('GET', '/portfolio/growth')).data;
  const rows = g.by_channel.filter((c) => c.channel === 'content');
  assert.equal(rows.length, 2, 'one row per currency');
  assert.deepEqual(rows.map((r) => r.currency).sort(), ['EUR', 'USD']);
  assert.equal(rows.find((r) => r.currency === 'EUR').spend_cents, 50000);
  assert.equal(rows.find((r) => r.currency === 'USD').spend_cents, 10000);
  assert.equal(g.by_venture[0].untagged_marketing_cents, 77000, 'untagged spend is named, not spread across channels');
  assert.equal(g.by_venture[0].tagged_spend_cents, 10000);
  assert.match(g.definitions.comparison, /never added together/);
  t.close();
});

test('a channel with spend but no attribution is reported as unrankable rather than free', async () => {
  const t = await start();
  const vid = await venture(t, 'Shiplog');
  await campaign(t, vid, 'Silent ads', 'search_ads', 90000, 0, 0);
  const g = (await t.f('GET', '/portfolio/growth')).data;
  const row = g.by_channel[0];
  assert.equal(row.spend_cents, 90000);
  assert.equal(row.cost_per_contact.value, null);
  assert.match(row.cost_per_contact.unavailable_reason, /No contact attributed/);
  assert.equal(g.cheapest_channel, null);
  assert.match(g.answer, /none can be ranked/);
  t.close();
});

test('the Growth Director exists, reads across ventures, and cannot act outside its tools', async () => {
  const t = await start();
  const vid = await venture(t, 'Shiplog');
  await campaign(t, vid, 'Newsletter', 'content', 20000, 2, 1);
  const agents = (await t.f('GET', '/agents')).data.filter((a) => a.venture_id === null);
  const gd = agents.find((a) => a.role === 'growth_director');
  assert.ok(gd, 'the fifth portfolio agent from the spec is created');
  assert.equal(gd.autonomy_level, 1);
  assert.ok(gd.tools.includes('portfolio.growth_review'));

  const task = (await t.f('POST', '/tasks', { title: 'Compare acquisition channels', agent_id: gd.id, tool_name: 'portfolio.growth_review', tool_input: { days: 90 } })).data;
  assert.equal(task.status, 'queued', 'reading is allowed at level 1');
  await t.f('POST', '/runtime/tick', {});
  const done = (await t.f('GET', `/tasks/${task.id}`)).data;
  assert.equal(done.status, 'completed');
  assert.equal(done.output.by_channel[0].channel, 'content');

  const noVenture = await t.f('POST', '/tasks', { title: 'Send an email', agent_id: gd.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@example.com'], subject: 'Hi', body: 'Hello there' } });
  assert.equal(noVenture.status, 400, 'a venture-scoped tool needs a venture before anything else is considered');
  assert.match(noVenture.data.error, /needs a venture/);
  const denied = await t.f('POST', '/tasks', { venture_id: vid, title: 'Send an email', agent_id: gd.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@example.com'], subject: 'Hi', body: 'Hello there' } });
  assert.equal(denied.status, 403, 'it holds no outreach tool');
  assert.match(denied.data.error, /not permitted to use outreach.send_email/);
  assert.ok(all(t.ctx.db, `SELECT id FROM audit_events WHERE action='task.denied'`).length);
  t.close();
});
