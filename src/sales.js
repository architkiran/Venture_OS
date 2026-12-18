import { z } from 'zod';
import { all, get, run, id, tx } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';
import { dayOf } from './reports.js';

export const STAGES = ['new', 'qualified', 'evaluating', 'proposal', 'closed'];
export const CONSENT_BASES = ['explicit_opt_in', 'existing_customer', 'inbound_request', 'public_business_contact', 'none_recorded'];

export const ContactInput = z.object({
  name: z.string().min(2).max(140), email: z.string().email().optional(), phone: z.string().max(40).optional(),
  company: z.string().max(140).optional(), role_title: z.string().max(140).optional(),
  source: z.enum(['inbound', 'referral', 'event', 'outbound', 'existing_customer', 'other']),
  consent_basis: z.enum(CONSENT_BASES), customer_id: z.string().optional(), notes: z.string().max(2000).optional(),
});
export const DealInput = z.object({
  title: z.string().min(3).max(200), contact_id: z.string().optional(),
  amount_cents: z.number().int().nonnegative().default(0), currency: z.string().regex(/^[A-Z]{3}$/),
  probability: z.number().int().min(0).max(100).default(10),
  expected_close_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().max(2000).optional(),
});

const event = (ctx, actor, deal, kind, note) =>
  run(ctx.db, 'INSERT INTO deal_events (id,deal_id,venture_id,at,kind,note,actor_type,actor_id) VALUES (?,?,?,?,?,?,?,?)', id(), deal.id, deal.venture_id, ctx.iso(), kind, note ?? '', actor.type ?? 'system', actor.id ?? null);

export function addContact(ctx, actor, ventureId, body) {
  const b = ContactInput.parse(body);
  if (b.customer_id && !get(ctx.db, 'SELECT 1 x FROM customers WHERE id=? AND venture_id=?', b.customer_id, ventureId)) throw bad('Unknown customer for this venture');
  if (b.source === 'outbound' && b.consent_basis === 'explicit_opt_in') throw bad('An outbound contact has not opted in. Record the basis you actually have.');
  const cid = id();
  run(ctx.db, 'INSERT INTO contacts (id,venture_id,name,email,phone,company,role_title,source,consent_basis,customer_id,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    cid, ventureId, b.name, b.email ?? null, b.phone ?? null, b.company ?? null, b.role_title ?? null, b.source, b.consent_basis, b.customer_id ?? null, b.notes ?? null, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'contact.added', entity_type: 'contact', entity_id: cid, detail: { source: b.source, consent_basis: b.consent_basis } });
  return { id: cid };
}

export function createDeal(ctx, actor, ventureId, body) {
  const b = DealInput.parse(body);
  if (b.contact_id && !get(ctx.db, 'SELECT 1 x FROM contacts WHERE id=? AND venture_id=?', b.contact_id, ventureId)) throw bad('Unknown contact for this venture');
  return tx(ctx.db, () => {
    const did = id();
    run(ctx.db, 'INSERT INTO deals (id,venture_id,contact_id,title,amount_cents,currency,probability,expected_close_on,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      did, ventureId, b.contact_id ?? null, b.title, b.amount_cents, b.currency, b.probability, b.expected_close_on ?? null, actor.id ?? 'system', ctx.iso(), ctx.iso());
    event(ctx, actor, { id: did, venture_id: ventureId }, 'created', b.note ?? '');
    audit(ctx, { actor, venture_id: ventureId, action: 'deal.created', entity_type: 'deal', entity_id: did, detail: { amount_cents: b.amount_cents, currency: b.currency } });
    return { id: did, stage: 'new', status: 'open' };
  });
}

export function moveDeal(ctx, actor, ventureId, dealId, { stage, probability, note }) {
  const d = get(ctx.db, 'SELECT * FROM deals WHERE id=? AND venture_id=?', dealId, ventureId);
  if (!d) throw notFound('Deal not found');
  if (d.status !== 'open') throw conflict('That deal is already closed. Reopen it by creating a new deal.');
  if (!STAGES.includes(stage)) throw bad('Unknown stage');
  if (stage === 'closed') throw bad('Close a deal by marking it won or lost, so the reason is recorded');
  run(ctx.db, 'UPDATE deals SET stage=?, probability=COALESCE(?,probability), updated_at=? WHERE id=?', stage, probability ?? null, ctx.iso(), d.id);
  event(ctx, actor, d, 'stage_change', note ?? `${d.stage} to ${stage}`);
  audit(ctx, { actor, venture_id: ventureId, action: 'deal.stage_changed', entity_type: 'deal', entity_id: d.id, detail: { from: d.stage, to: stage } });
  return { ok: true, stage };
}

export function noteDeal(ctx, actor, ventureId, dealId, { kind = 'note', note }) {
  const d = get(ctx.db, 'SELECT * FROM deals WHERE id=? AND venture_id=?', dealId, ventureId);
  if (!d) throw notFound('Deal not found');
  if (!note || note.trim().length < 2) throw bad('A note needs text');
  event(ctx, actor, d, kind, note);
  run(ctx.db, 'UPDATE deals SET updated_at=? WHERE id=?', ctx.iso(), d.id);
  return { ok: true };
}

/**
 * Closing a deal records a pipeline outcome. It never writes revenue: money is only real once it is
 * recorded in Finance from a payment source, so a won deal links to a customer and stops there.
 */
export function closeDeal(ctx, actor, ventureId, dealId, { outcome, reason, create_customer = false, closed_on }) {
  const d = get(ctx.db, 'SELECT * FROM deals WHERE id=? AND venture_id=?', dealId, ventureId);
  if (!d) throw notFound('Deal not found');
  if (d.status !== 'open') throw conflict('That deal is already closed');
  if (outcome === 'lost' && !(reason && reason.trim().length >= 3)) throw bad('A lost deal needs a reason, so the pattern is visible later');
  const day = closed_on ?? dayOf(ctx.iso());
  return tx(ctx.db, () => {
    let customerId = d.customer_id;
    if (outcome === 'won' && create_customer && !customerId) {
      const contact = d.contact_id ? get(ctx.db, 'SELECT * FROM contacts WHERE id=?', d.contact_id) : null;
      customerId = id();
      run(ctx.db, 'INSERT INTO customers (id,venture_id,name,email,status,started_at,created_at) VALUES (?,?,?,?,?,?,?)',
        customerId, ventureId, contact?.company || contact?.name || d.title, contact?.email ?? null, 'active', day, ctx.iso());
      if (contact) run(ctx.db, 'UPDATE contacts SET customer_id=? WHERE id=?', customerId, contact.id);
      audit(ctx, { actor, venture_id: ventureId, action: 'customer.added', entity_type: 'customer', entity_id: customerId, detail: { from_deal: d.id } });
    }
    run(ctx.db, `UPDATE deals SET status=?, stage='closed', probability=?, closed_on=?, lost_reason=?, customer_id=?, updated_at=? WHERE id=?`,
      outcome, outcome === 'won' ? 100 : 0, day, outcome === 'lost' ? reason : null, customerId ?? null, ctx.iso(), d.id);
    event(ctx, actor, d, outcome, outcome === 'lost' ? reason : (reason ?? ''));
    audit(ctx, { actor, venture_id: ventureId, action: `deal.${outcome}`, entity_type: 'deal', entity_id: d.id, detail: { amount_cents: d.amount_cents, currency: d.currency, reason: reason ?? null, customer_id: customerId ?? null } });
    return { ok: true, status: outcome, customer_id: customerId ?? null, note: outcome === 'won' ? 'A won deal is not revenue. Record the payment in Finance when it arrives.' : null };
  });
}

export function pipeline(ctx, ventureId) {
  const deals = all(ctx.db, 'SELECT * FROM deals WHERE venture_id=? ORDER BY updated_at DESC', ventureId);
  const contacts = all(ctx.db, 'SELECT * FROM contacts WHERE venture_id=? ORDER BY created_at DESC', ventureId);
  const byId = Object.fromEntries(contacts.map((c) => [c.id, c]));
  for (const d of deals) { d.contact = d.contact_id ? { id: d.contact_id, name: byId[d.contact_id]?.name ?? null, company: byId[d.contact_id]?.company ?? null } : null; }
  const open = deals.filter((d) => d.status === 'open');
  const sum = (rows, f) => rows.reduce((m, d) => { m[d.currency] = (m[d.currency] ?? 0) + f(d); return m; }, {});
  const won = deals.filter((d) => d.status === 'won');
  const lost = deals.filter((d) => d.status === 'lost');
  const closed = won.length + lost.length;
  const stages = STAGES.filter((s) => s !== 'closed').map((s) => ({ stage: s, deals: open.filter((d) => d.stage === s).length, value_cents: sum(open.filter((d) => d.stage === s), (d) => d.amount_cents) }));
  return {
    deals, contacts, stages,
    open_value: { by_currency: sum(open, (d) => d.amount_cents), basis: 'entered', definition: 'Sum of the amounts entered on open deals. Not revenue and not a forecast.' },
    weighted_value: { by_currency: sum(open, (d) => Math.round(d.amount_cents * d.probability / 100)), basis: 'estimate', definition: 'Open deal amount multiplied by the probability a person typed. It is an estimate, not a measurement.' },
    won_value: { by_currency: sum(won, (d) => d.amount_cents), basis: 'entered', definition: 'Amounts entered on won deals. Revenue is only what Finance records from a payment source.' },
    win_rate_pct: closed ? +((won.length / closed) * 100).toFixed(1) : null,
    win_rate_note: closed ? `Based on ${closed} closed deal(s).` : 'No deals closed yet, so there is no win rate.',
    lost_reasons: Object.entries(lost.reduce((m, d) => { const k = d.lost_reason ?? 'unknown'; m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([reason, count]) => ({ reason, count })),
    contacts_without_consent: contacts.filter((c) => c.consent_basis === 'none_recorded').length,
    notes: [
      'Deal amounts are typed by people. Nothing here feeds the finance metrics.',
      contacts.some((c) => c.consent_basis === 'none_recorded') ? 'Some contacts have no recorded basis for contacting them. Outbound email is not implemented in this build either way.' : null,
    ].filter(Boolean),
  };
}
