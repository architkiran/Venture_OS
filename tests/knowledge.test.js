import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

const setup = async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  return { t, vid };
};

test('a source records where a claim came from, and refuses to flatter itself', async () => {
  const { t, vid } = await setup();
  const vendor = await t.f('POST', `/ventures/${vid}/knowledge`, { title: 'Acme: why our platform wins', kind: 'vendor_doc', url: 'https://acme.example.com/why', credibility: 'high' });
  assert.equal(vendor.status, 400);
  assert.match(vendor.data.error, /describes its own product/);
  assert.equal((await t.f('POST', `/ventures/${vid}/knowledge`, { title: 'Acme: why our platform wins', kind: 'vendor_doc', url: 'https://acme.example.com/why', credibility: 'medium' })).status, 200);

  const asLink = await t.f('POST', `/ventures/${vid}/knowledge`, { title: 'Call with a QA lead', kind: 'interview', url: 'https://example.com/notes' });
  assert.equal(asLink.status, 400);
  assert.match(asLink.data.error, /not a link/);
  assert.equal((await t.f('POST', `/ventures/${vid}/knowledge`, { title: 'Future report', kind: 'report', published_on: '2099-01-01' })).status, 400);
  t.close();
});

test('evidence can cite a source, and evidence citing none is named', async () => {
  const { t, vid } = await setup();
  const src = (await t.f('POST', `/ventures/${vid}/knowledge`, { title: 'Interviews with four QA leads', kind: 'interview', credibility: 'medium', notes: 'Dec 2026, regulated food production' })).data.id;
  const backed = (await t.f('POST', `/ventures/${vid}/evidence`, { claim: 'QA leads re-key batch records before audits', kind: 'primary', source_note: 'Interviews', observed_on: '2026-12-02', confidence: 'medium' })).data.id;
  await t.f('POST', `/ventures/${vid}/evidence`, { claim: 'The market is worth billions', kind: 'secondary', source_note: 'Something I read', observed_on: '2026-12-02', confidence: 'low' });

  let k = (await t.f('GET', `/ventures/${vid}/knowledge`)).data;
  assert.equal(k.uncited_evidence.length, 2);
  await t.f('POST', `/ventures/${vid}/evidence/${backed}/source`, { source_id: src });
  k = (await t.f('GET', `/ventures/${vid}/knowledge`)).data;
  assert.equal(k.uncited_evidence.length, 1);
  assert.equal(k.uncited_evidence[0].claim, 'The market is worth billions');
  assert.equal(k.sources[0].cited_by, 1);
  assert.match(k.notes.join(' '), /name no source/);
  assert.equal((await t.f('POST', `/ventures/${vid}/evidence/${backed}/source`, { source_id: 'nope' })).status, 400);
  t.close();
});

test('weakly sourced evidence is surfaced rather than treated as settled', async () => {
  const { t, vid } = await setup();
  const weak = (await t.f('POST', `/ventures/${vid}/knowledge`, { title: 'A forum thread', kind: 'article', url: 'https://forum.example.com/t/1', credibility: 'low' })).data.id;
  const ev = (await t.f('POST', `/ventures/${vid}/evidence`, { claim: 'Everyone hates the incumbent', kind: 'secondary', source_note: 'Forum', observed_on: '2026-12-02', confidence: 'low' })).data.id;
  await t.f('POST', `/ventures/${vid}/evidence/${ev}/source`, { source_id: weak });
  const k = (await t.f('GET', `/ventures/${vid}/knowledge`)).data;
  assert.equal(k.weakly_sourced_evidence.length, 1);
  assert.equal(k.weakly_sourced_evidence[0].credibility, 'low');
  assert.equal(k.by_credibility.find((c) => c.credibility === 'low').sources, 1);
  assert.match(k.notes.join(' '), /credibility is your judgement, not a score/);
  t.close();
});

test('the research agent records sources, and the roles that gather evidence can too', async () => {
  const { t, vid } = await setup();
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Research', role: 'market_research', objective: 'Find out what is true', autonomy_level: 1, tools: ['research.add_source'] })).data;
  await t.f('POST', '/tasks', { venture_id: vid, title: 'Record the regulation', agent_id: agent.id, tool_name: 'research.add_source', tool_input: { title: 'EU 2023/915 on contaminants', kind: 'regulation', url: 'https://eur-lex.example.eu/915', credibility: 'high' } });
  await t.f('POST', '/runtime/tick', {});
  const k = (await t.f('GET', `/ventures/${vid}/knowledge`)).data;
  assert.equal(k.sources.length, 1);
  assert.equal(k.sources[0].credibility, 'high');

  // Sources follow the evidence capability, because recording where a claim came from is part of gathering it.
  const marketer = await t.member('mk@example.com', vid, 'marketing');
  assert.equal((await marketer('POST', `/ventures/${vid}/knowledge`, { title: 'A trade body survey', kind: 'survey', credibility: 'medium' })).status, 200);
  const moneyOnly = await t.member('cfo@example.com', vid, 'finance_viewer');
  assert.equal((await moneyOnly('GET', `/ventures/${vid}/knowledge`)).status, 200, 'anyone on the venture can read the sources');
  assert.equal((await moneyOnly('POST', `/ventures/${vid}/knowledge`, { title: 'A nice statistic', kind: 'article' })).status, 403, 'a finance viewer does not gather evidence');
  t.close();
});
