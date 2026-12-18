import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { get as dbGet, all } from '../src/db.js';

const venture = async (f) => (await f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;

test('a won deal records an outcome and a customer, and never writes revenue', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const contact = (await t.f('POST', `/ventures/${vid}/contacts`, { name: 'Dana Pike', company: 'North Mill', email: 'dana@northmill.example', source: 'inbound', consent_basis: 'inbound_request' })).data.id;
  const deal = (await t.f('POST', `/ventures/${vid}/deals`, { title: 'North Mill annual', contact_id: contact, amount_cents: 480000, currency: 'USD', probability: 40 })).data.id;

  await t.f('POST', `/ventures/${vid}/deals/${deal}/stage`, { stage: 'proposal', probability: 70 });
  assert.equal((await t.f('POST', `/ventures/${vid}/deals/${deal}/stage`, { stage: 'closed' })).status, 400, 'closing goes through won or lost so a reason exists');

  const won = await t.f('POST', `/ventures/${vid}/deals/${deal}/close`, { outcome: 'won', create_customer: true });
  assert.equal(won.status, 200);
  assert.match(won.data.note, /not revenue/);
  const cust = dbGet(t.ctx.db, 'SELECT * FROM customers WHERE id=?', won.data.customer_id);
  assert.equal(cust.name, 'North Mill');
  assert.equal(all(t.ctx.db, 'SELECT id FROM revenue_records WHERE venture_id=?', vid).length, 0, 'a won deal writes no revenue record');

  const fin = (await t.f('GET', `/ventures/${vid}/finance?days=30`)).data;
  assert.deepEqual(fin.metrics.find((m) => m.key === 'revenue').value, {}, 'finance still reports nothing earned');

  const p = (await t.f('GET', `/ventures/${vid}/pipeline`)).data;
  assert.equal(p.win_rate_pct, 100);
  assert.equal(p.weighted_value.basis, 'estimate');
  assert.deepEqual(p.open_value.by_currency, {}, 'the won deal has left the open pipeline');
  assert.equal((await t.f('POST', `/ventures/${vid}/deals/${deal}/close`, { outcome: 'lost', reason: 'again' })).status, 409);
  t.close();
});

test('a lost deal needs a reason and the reasons are counted', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const mk = async (title) => (await t.f('POST', `/ventures/${vid}/deals`, { title, amount_cents: 100000, currency: 'USD' })).data.id;
  const a = await mk('Orchard Lane'); const b = await mk('Pine and Co');
  assert.equal((await t.f('POST', `/ventures/${vid}/deals/${a}/close`, { outcome: 'lost' })).status, 400);
  await t.f('POST', `/ventures/${vid}/deals/${a}/close`, { outcome: 'lost', reason: 'price' });
  await t.f('POST', `/ventures/${vid}/deals/${b}/close`, { outcome: 'lost', reason: 'price' });
  const p = (await t.f('GET', `/ventures/${vid}/pipeline`)).data;
  assert.deepEqual(p.lost_reasons, [{ reason: 'price', count: 2 }]);
  assert.equal(p.win_rate_pct, 0);
  t.close();
});

test('contacts carry the basis for contacting them, and an outbound contact cannot claim opt-in', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const lie = await t.f('POST', `/ventures/${vid}/contacts`, { name: 'Cold Lead', source: 'outbound', consent_basis: 'explicit_opt_in' });
  assert.equal(lie.status, 400);
  await t.f('POST', `/ventures/${vid}/contacts`, { name: 'Cold Lead', source: 'outbound', consent_basis: 'none_recorded' });
  const p = (await t.f('GET', `/ventures/${vid}/pipeline`)).data;
  assert.equal(p.contacts_without_consent, 1);
  assert.match(p.notes.join(' '), /no recorded basis/);
  t.close();
});

test('an agent reply to a ticket stays a draft until a person says they sent it', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const ticket = (await t.f('POST', `/ventures/${vid}/tickets`, { subject: 'Export fails on large ranges', body: 'The PDF export times out past 60 days.', channel: 'email', priority: 'high' })).data.id;
  assert.equal((await t.f('POST', `/ventures/${vid}/tickets/${ticket}/status`, { status: 'resolved' })).status, 409, 'resolving before replying is refused');

  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Support', role: 'customer_support', objective: 'Answer tickets', autonomy_level: 1, tools: ['support.draft_reply'] })).data;
  await t.f('POST', '/tasks', { venture_id: vid, title: 'Draft reply', agent_id: agent.id, tool_name: 'support.draft_reply', tool_input: { ticket_id: ticket, body: 'Thanks for the report. We are reproducing it with a 90 day range.' } });
  await t.f('POST', '/runtime/tick', {});

  let s = (await t.f('GET', `/ventures/${vid}/support`)).data;
  const draft = s.tickets[0].messages.find((m) => m.author === 'agent');
  assert.equal(draft.is_draft, 1);
  assert.equal(s.tickets[0].first_response_at, null, 'a draft is not a response to the customer');
  assert.equal(s.pending_drafts, 1);
  assert.match(s.notes.join(' '), /cannot send messages/);
  assert.equal((await t.f('POST', `/ventures/${vid}/tickets/${ticket}/status`, { status: 'resolved' })).status, 409, 'an unsent draft does not count as a reply');

  await t.f('POST', `/ventures/${vid}/messages/${draft.id}/sent-by-hand`, {});
  s = (await t.f('GET', `/ventures/${vid}/support`)).data;
  assert.ok(s.tickets[0].first_response_at, 'marking it sent starts the response clock');
  assert.equal(s.median_first_response_hours.basis, 'measured');
  assert.equal((await t.f('POST', `/ventures/${vid}/tickets/${ticket}/status`, { status: 'resolved' })).status, 200);
  t.close();
});

test('sales and support roles are separate, and both are kept out of finance', async () => {
  const t = await start();
  const vid = await venture(t.f);
  const ticket = (await t.f('POST', `/ventures/${vid}/tickets`, { subject: 'Billing question', body: 'Which plan am I on?', channel: 'form' })).data.id;
  const seller = await t.member('sell@example.com', vid, 'sales');
  const helper = await t.member('help@example.com', vid, 'support');

  assert.equal((await seller('POST', `/ventures/${vid}/deals`, { title: 'Kestrel Foods', amount_cents: 1000, currency: 'USD' })).status, 200);
  assert.equal((await seller('POST', `/ventures/${vid}/tickets/${ticket}/messages`, { body: 'I will answer this' })).status, 403, 'sales cannot answer tickets');
  assert.equal((await helper('POST', `/ventures/${vid}/tickets/${ticket}/messages`, { body: 'You are on the team plan.' })).status, 200);
  assert.equal((await helper('POST', `/ventures/${vid}/deals`, { title: 'Sneaky', amount_cents: 1, currency: 'USD' })).status, 403, 'support cannot create deals');
  for (const who of [seller, helper]) assert.equal((await who('GET', `/ventures/${vid}/finance`)).status, 403);
  assert.equal((await seller('GET', `/ventures/${vid}/support`)).status, 200, 'both roles can read customer context');
  t.close();
});
