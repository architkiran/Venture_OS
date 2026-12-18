import { z } from 'zod';
import { all, get, run, id } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';
import { dayOf } from './reports.js';

export const CHANNELS = ['content', 'search_ads', 'social_ads', 'social_organic', 'events', 'partnerships', 'direct_outreach', 'other'];
export const METRICS = ['reach', 'clicks', 'signups', 'replies', 'meetings', 'other'];

export const CampaignInput = z.object({
  name: z.string().min(3).max(140), objective: z.string().max(1000).default(''),
  channel: z.enum(CHANNELS), currency: z.string().regex(/^[A-Z]{3}$/),
  budget_cents: z.number().int().min(0).default(0),
  starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export const ResultInput = z.object({
  metric: z.enum(METRICS), value: z.number().min(0),
  measured_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source_note: z.string().min(3).max(500),
});

export function createCampaign(ctx, actor, ventureId, body, status = 'planned') {
  const b = CampaignInput.parse(body);
  if (b.starts_on && b.ends_on && b.ends_on < b.starts_on) throw bad('A campaign cannot end before it starts');
  const cid = id();
  run(ctx.db, 'INSERT INTO campaigns (id,venture_id,name,objective,channel,status,starts_on,ends_on,budget_cents,currency,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    cid, ventureId, b.name, b.objective, b.channel, status, b.starts_on ?? null, b.ends_on ?? null, b.budget_cents, b.currency, actor.id ?? 'system', ctx.iso(), ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'campaign.created', entity_type: 'campaign', entity_id: cid, detail: { channel: b.channel, budget_cents: b.budget_cents, status } });
  return { id: cid, status };
}

const TRANSITIONS = { planned: ['running', 'finished'], running: ['paused', 'finished'], paused: ['running', 'finished'], finished: [] };

export function setCampaignStatus(ctx, actor, ventureId, cid, status, endsOn) {
  const c = get(ctx.db, 'SELECT * FROM campaigns WHERE id=? AND venture_id=?', cid, ventureId);
  if (!c) throw notFound('Campaign not found');
  if (!(TRANSITIONS[c.status] ?? []).includes(status)) throw conflict(`A campaign cannot go from ${c.status} to ${status}`);
  const ends = endsOn ?? c.ends_on;
  if (status === 'finished' && !ends) throw bad('A finished campaign needs the date it ended, so its spend and results have a period');
  run(ctx.db, 'UPDATE campaigns SET status=?, ends_on=?, starts_on=?, updated_at=? WHERE id=?',
    status, status === 'finished' ? ends : c.ends_on, c.starts_on ?? (status === 'running' ? dayOf(ctx.iso()) : null), ctx.iso(), c.id);
  audit(ctx, { actor, venture_id: ventureId, action: `campaign.${status}`, entity_type: 'campaign', entity_id: c.id, detail: { from: c.status } });
  return { ok: true, status };
}

export function addResult(ctx, actor, ventureId, cid, body) {
  const b = ResultInput.parse(body);
  const c = get(ctx.db, 'SELECT * FROM campaigns WHERE id=? AND venture_id=?', cid, ventureId);
  if (!c) throw notFound('Campaign not found');
  const rid = id();
  run(ctx.db, 'INSERT INTO campaign_results (id,campaign_id,venture_id,measured_on,metric,value,source_note,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    rid, c.id, ventureId, b.measured_on, b.metric, b.value, b.source_note, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'campaign.result_recorded', entity_type: 'campaign', entity_id: c.id, detail: { metric: b.metric, value: b.value } });
  return { id: rid };
}

export function attributeContact(ctx, actor, ventureId, contactId, campaignId) {
  const contact = get(ctx.db, 'SELECT * FROM contacts WHERE id=? AND venture_id=?', contactId, ventureId);
  if (!contact) throw notFound('Contact not found');
  if (campaignId && !get(ctx.db, 'SELECT 1 x FROM campaigns WHERE id=? AND venture_id=?', campaignId, ventureId)) throw bad('Unknown campaign for this venture');
  run(ctx.db, 'UPDATE contacts SET campaign_id=? WHERE id=?', campaignId ?? null, contact.id);
  audit(ctx, { actor, venture_id: ventureId, action: 'contact.attributed', entity_type: 'contact', entity_id: contact.id, detail: { campaign_id: campaignId ?? null } });
  return { ok: true };
}

const perUnit = (spend, n, what) => (!spend ? { value: null, unavailable_reason: 'No marketing expense is recorded against this campaign.' }
  : !n ? { value: null, unavailable_reason: `No ${what} is attributed to this campaign yet.` }
    : { value: Math.round(spend / n), basis: 'actual spend over recorded attribution' });

/**
 * Everything here is counted from records somebody entered. Attribution is only what was written on a
 * contact, so contacts with no campaign are reported as unattributed rather than shared out between campaigns.
 */
export function marketingOverview(ctx, ventureId) {
  const campaigns = all(ctx.db, 'SELECT * FROM campaigns WHERE venture_id=? ORDER BY status, created_at DESC', ventureId);
  const contacts = all(ctx.db, 'SELECT * FROM contacts WHERE venture_id=?', ventureId);
  const deals = all(ctx.db, 'SELECT * FROM deals WHERE venture_id=?', ventureId);
  const unattributed = contacts.filter((c) => !c.campaign_id).length;

  for (const c of campaigns) {
    c.results = all(ctx.db, 'SELECT * FROM campaign_results WHERE campaign_id=? ORDER BY measured_on DESC', c.id);
    c.totals_by_metric = METRICS.map((m) => ({ metric: m, value: c.results.filter((r) => r.metric === m).reduce((s, r) => s + r.value, 0) })).filter((x) => x.value > 0);
    const spendRows = all(ctx.db, `SELECT amount_cents, currency FROM expense_records WHERE campaign_id=? AND basis='actual'`, c.id);
    c.spend_by_currency = spendRows.reduce((m, r) => { m[r.currency] = (m[r.currency] ?? 0) + r.amount_cents; return m; }, {});
    c.spend_cents = c.spend_by_currency[c.currency] ?? 0;
    c.spend_note = Object.keys(c.spend_by_currency).some((k) => k !== c.currency)
      ? 'Some spend on this campaign is in another currency and is not mixed into the per-unit figures.' : null;
    const leads = contacts.filter((x) => x.campaign_id === c.id);
    const theirDeals = deals.filter((d) => d.contact_id && leads.some((l) => l.id === d.contact_id));
    const won = theirDeals.filter((d) => d.status === 'won');
    c.attributed = { contacts: leads.length, deals: theirDeals.length, won: won.length };
    c.cost_per_contact = perUnit(c.spend_cents, leads.length, 'contact');
    c.cost_per_won_deal = perUnit(c.spend_cents, won.length, 'won deal');
    c.budget_used_pct = c.budget_cents ? +((c.spend_cents / c.budget_cents) * 100).toFixed(1) : null;
    c.over_budget = !!(c.budget_cents && c.spend_cents > c.budget_cents);
  }
  return {
    campaigns, unattributed_contacts: unattributed,
    definitions: {
      spend: 'Expense records of basis actual tagged to this campaign. Untagged marketing expense is not counted here.',
      attribution: 'A contact counts for a campaign only when someone recorded that campaign on the contact. Nothing is inferred.',
      results: 'Figures a person entered with a source note. They come from no connected analytics.',
    },
    notes: [
      'No advertising, email or analytics platform is connected. Spend comes from Finance, attribution from contacts, and results from what you type in.',
      unattributed ? `${unattributed} contact(s) have no campaign recorded, so they count towards no campaign.` : null,
      campaigns.some((c) => c.over_budget) ? 'At least one campaign has spent more than its budget.' : null,
    ].filter(Boolean),
  };
}
