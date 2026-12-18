import { all, get, parse } from './db.js';
import { summarize } from './finance.js';
import { dayOf, addDays } from './reports.js';

const perUnit = (spend, n, what) => (!spend ? { value: null, unavailable_reason: 'No tagged marketing spend.' }
  : !n ? { value: null, unavailable_reason: `No ${what} attributed.` }
    : { value: Math.round(spend / n), basis: 'tagged spend over recorded attribution' });

/**
 * A cross-venture read of acquisition. Every figure comes from the same records the venture pages use:
 * campaign spend is tagged marketing expense, attribution is what someone wrote on a contact. Channels
 * are compared only inside one currency at a time, because a mixed-currency total would be a guess.
 */
export function growthReview(ctx, ventureIds, { days = 90 } = {}) {
  const to = dayOf(ctx.iso());
  const from = addDays(to, -(days - 1));
  const ventures = ventureIds.map((id) => get(ctx.db, 'SELECT * FROM ventures WHERE id=?', id)).filter((v) => v && v.status !== 'archived');

  const channels = {};
  const perVenture = [];
  const missing = [];

  for (const v of ventures) {
    const campaigns = all(ctx.db, 'SELECT * FROM campaigns WHERE venture_id=?', v.id);
    const contacts = all(ctx.db, 'SELECT id, campaign_id FROM contacts WHERE venture_id=?', v.id);
    const deals = all(ctx.db, 'SELECT contact_id, status FROM deals WHERE venture_id=?', v.id);
    let vSpend = 0, vContacts = 0, vWon = 0;

    for (const c of campaigns) {
      const spend = get(ctx.db, `SELECT COALESCE(SUM(amount_cents),0) s FROM expense_records WHERE campaign_id=? AND basis='actual' AND currency=?`, c.id, c.currency).s;
      const leads = contacts.filter((x) => x.campaign_id === c.id);
      const won = deals.filter((d) => d.status === 'won' && leads.some((l) => l.id === d.contact_id)).length;
      const key = `${c.channel}|${c.currency}`;
      const row = channels[key] ??= { channel: c.channel, currency: c.currency, campaigns: 0, ventures: new Set(), spend_cents: 0, contacts: 0, won: 0 };
      row.campaigns++; row.ventures.add(v.name); row.spend_cents += spend; row.contacts += leads.length; row.won += won;
      if (c.currency === v.base_currency) { vSpend += spend; vContacts += leads.length; vWon += won; }
    }

    const f = summarize(ctx, v.id, { from, to });
    const cacMetric = f.metrics.find((m) => m.key === 'cac');
    const cac = cacMetric.value?.[v.base_currency] ?? null;
    if (cac === null) missing.push(`${v.name}: ${cacMetric.unavailable_reason ?? 'no customer acquisition cost could be computed'}`);
    if (!campaigns.length) missing.push(`${v.name}: no campaigns recorded, so none of its spend is attributed to a channel`);

    perVenture.push({
      venture: { type: 'venture', id: v.id, label: v.name }, currency: v.base_currency,
      campaigns: campaigns.length, tagged_spend_cents: vSpend, attributed_contacts: vContacts, attributed_won: vWon,
      cac_cents: cac, cac_definition: cacMetric.definition,
      untagged_marketing_cents: get(ctx.db, `SELECT COALESCE(SUM(amount_cents),0) s FROM expense_records WHERE venture_id=? AND category='marketing' AND campaign_id IS NULL AND basis='actual' AND currency=? AND occurred_on BETWEEN ? AND ?`, v.id, v.base_currency, from, to).s,
    });
  }

  const byChannel = Object.values(channels).map((r) => ({
    ...r, ventures: [...r.ventures].sort(),
    cost_per_contact: perUnit(r.spend_cents, r.contacts, 'contact'),
    cost_per_won: perUnit(r.spend_cents, r.won, 'won deal'),
  })).sort((a, b) => b.spend_cents - a.spend_cents);

  const reusable = all(ctx.db, `SELECT e.*, v.name venture_name FROM experiments e JOIN ventures v ON v.id=e.venture_id
    WHERE e.venture_id IN (${ventures.length ? ventures.map(() => '?').join(',') : `''`}) AND e.status='concluded' AND e.result_json IS NOT NULL ORDER BY e.created_at DESC LIMIT 20`,
    ...ventures.map((v) => v.id)).map((e) => ({ ...e, result: parse(e.result_json, null), result_json: undefined }));

  const ranked = byChannel.filter((c) => c.cost_per_won.value !== null).sort((a, b) => a.cost_per_won.value - b.cost_per_won.value);
  const sharedChannels = byChannel.filter((c) => c.ventures.length > 1);

  return {
    period: { from, to, days }, ventures_covered: ventures.length,
    by_channel: byChannel, by_venture: perVenture, concluded_experiments: reusable,
    cheapest_channel: ranked[0] ? { channel: ranked[0].channel, currency: ranked[0].currency, cost_per_won_cents: ranked[0].cost_per_won.value, ventures: ranked[0].ventures } : null,
    shared_channels: sharedChannels.map((c) => ({ channel: c.channel, ventures: c.ventures })),
    answer: ranked[0]
      ? `${ranked[0].channel.replace(/_/g, ' ')} has the lowest cost per won deal at ${(ranked[0].cost_per_won.value / 100).toFixed(2)} ${ranked[0].currency}, across ${ranked[0].ventures.length} venture(s).`
      : byChannel.length ? 'No channel has both tagged spend and a won deal attributed to it yet, so none can be ranked.'
        : 'No campaigns are recorded, so there is nothing to compare.',
    missing_data: missing,
    definitions: {
      spend: 'Marketing expenses of basis actual tagged to a campaign. Untagged marketing spend is reported separately per venture and never spread across channels.',
      attribution: 'A contact counts for a channel only when someone recorded its campaign on the contact.',
      comparison: 'Channels are compared within one currency. Amounts in different currencies are never added together.',
    },
    note: 'This compares what was recorded, not what worked. A channel with no attribution looks free of customers because nobody wrote the campaign down.',
  };
}
