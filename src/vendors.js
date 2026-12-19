import { z } from 'zod';
import { all, get, run, id, parse } from './db.js';
import { audit } from './audit.js';
import { bad, conflict } from './context.js';

/*
  The tools and subscriptions each venture pays for.

  This exists to answer one question the portfolio could not answer before:
  which capabilities are bought more than once across the ventures. The answer
  is only as good as what people record here, and the system says so rather
  than implying it has discovered every subscription.

  Matching across ventures is by name. Two records for the same supplier spelled
  differently will not match, which is why the answer reports how many records it
  compared rather than claiming a complete picture.
*/

export const CATEGORIES = ['ai_model', 'hosting', 'data', 'analytics', 'payments', 'crm', 'support', 'email', 'storage', 'design', 'security', 'accounting', 'other'];
const BILLING = ['monthly', 'annual', 'usage', 'free'];
const STATUS = ['active', 'trial', 'cancelled'];

const Vendor = z.object({
  name: z.string().min(1).max(120),
  category: z.enum(CATEGORIES),
  purpose: z.string().max(400).optional(),
  billing: z.enum(BILLING),
  cost_cents: z.number().int().min(0).optional(),
  currency: z.string().length(3).optional(),
  status: z.enum(STATUS).optional(),
  renews_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  owner_user_id: z.string().optional(),
});

/** Lowercase, drop punctuation and runs of space, so "Stripe Inc." and "stripe inc" are one supplier. */
export function normalize(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * What one record costs per month, or null when the question does not apply.
 * Usage-priced and free tools have no monthly figure, and saying zero for them
 * would understate the first and invent the second.
 */
export function monthlyCents(v) {
  if (v.cost_cents == null) return null;
  if (v.billing === 'monthly') return v.cost_cents;
  if (v.billing === 'annual') return Math.round(v.cost_cents / 12);
  return null;
}

export function createVendor(ctx, actor, ventureId, input) {
  const d = parse(Vendor, input);
  if ((d.cost_cents == null) !== (d.currency == null)) throw bad('A cost needs a currency, and a currency needs a cost');
  if (d.cost_cents != null && !['monthly', 'annual'].includes(d.billing)) throw bad('Only monthly and annual billing carry a fixed cost. Record usage-priced tools as usage.');
  const norm = normalize(d.name);
  if (!norm) throw bad('Name must contain letters or digits');
  if (get(ctx.db, 'SELECT id FROM vendors WHERE venture_id=? AND normalized_name=?', ventureId, norm)) throw conflict('This venture already records that supplier');
  const vid = id();
  run(ctx.db, `INSERT INTO vendors (id,venture_id,name,normalized_name,category,purpose,billing,cost_cents,currency,status,renews_on,owner_user_id,is_demo,created_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)`,
  vid, ventureId, d.name, norm, d.category, d.purpose ?? '', d.billing, d.cost_cents ?? null, d.currency ?? null,
  d.status ?? 'active', d.renews_on ?? null, d.owner_user_id ?? null, actor.id, ctx.iso(), ctx.iso());
  audit(ctx, { actor, action: 'vendor.created', entity_type: 'vendor', entity_id: vid, venture_id: ventureId, detail: { name: d.name, category: d.category } });
  return vendorView(ctx, vid);
}

export function updateVendor(ctx, actor, vendorId, input) {
  const v = get(ctx.db, 'SELECT * FROM vendors WHERE id=?', vendorId);
  if (!v) throw bad('No such supplier');
  const d = parse(Vendor.partial(), input);
  const next = { ...v, ...d };
  if ((next.cost_cents == null) !== (next.currency == null)) throw bad('A cost needs a currency, and a currency needs a cost');
  if (next.cost_cents != null && !['monthly', 'annual'].includes(next.billing)) throw bad('Only monthly and annual billing carry a fixed cost. Record usage-priced tools as usage.');
  const norm = d.name ? normalize(d.name) : v.normalized_name;
  if (norm !== v.normalized_name && get(ctx.db, 'SELECT id FROM vendors WHERE venture_id=? AND normalized_name=?', v.venture_id, norm)) throw conflict('This venture already records that supplier');
  run(ctx.db, `UPDATE vendors SET name=?, normalized_name=?, category=?, purpose=?, billing=?, cost_cents=?, currency=?, status=?, renews_on=?, owner_user_id=?, updated_at=? WHERE id=?`,
    next.name, norm, next.category, next.purpose ?? '', next.billing, next.cost_cents ?? null, next.currency ?? null,
    next.status, next.renews_on ?? null, next.owner_user_id ?? null, ctx.iso(), vendorId);
  audit(ctx, { actor, action: 'vendor.updated', entity_type: 'vendor', entity_id: vendorId, venture_id: v.venture_id, detail: d });
  return vendorView(ctx, vendorId);
}

export function vendorView(ctx, vendorId) {
  const v = get(ctx.db, 'SELECT * FROM vendors WHERE id=?', vendorId);
  if (!v) return null;
  return { ...v, is_demo: !!v.is_demo, monthly_cents: monthlyCents(v) };
}

export function listVendors(ctx, ventureId) {
  const rows = all(ctx.db, 'SELECT * FROM vendors WHERE venture_id=? ORDER BY status, category, name', ventureId)
    .map((v) => ({ ...v, is_demo: !!v.is_demo, monthly_cents: monthlyCents(v) }));
  const byCurrency = {};
  for (const v of rows) if (v.status !== 'cancelled' && v.monthly_cents != null) byCurrency[v.currency] = (byCurrency[v.currency] ?? 0) + v.monthly_cents;
  const uncosted = rows.filter((v) => v.status !== 'cancelled' && v.monthly_cents == null).length;
  return {
    vendors: rows,
    recorded_monthly_by_currency: byCurrency,
    notes: [
      'This is what people have recorded here, not a discovered list of every subscription.',
      uncosted ? `${uncosted} active record(s) carry no monthly figure: usage-priced, free, or no cost entered. They are counted but not totalled.` : null,
    ].filter(Boolean),
  };
}

/**
 * Suppliers that more than one venture pays for.
 *
 * It reports recorded spend on duplicated suppliers. It does not claim a saving:
 * what a consolidated contract would cost is not in this system, and a tool used
 * by two ventures may be cheaper as two small plans than one large one. The
 * figure is the exposure, and the decision stays with a person.
 */
export function sharedCapabilities(ctx, ventureIds) {
  if (!ventureIds.length) return { rows: [], notes: ['No ventures are visible to you.'], compared: 0 };
  const marks = ventureIds.map(() => '?').join(',');
  const rows = all(ctx.db, `SELECT ve.*, v.name vname FROM vendors ve JOIN ventures v ON v.id = ve.venture_id
    WHERE ve.venture_id IN (${marks}) AND ve.status <> 'cancelled' AND v.status <> 'archived'`, ...ventureIds);

  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r.normalized_name) ?? { name: r.name, ventures: new Map(), categories: new Set(), byCurrency: {}, uncosted: 0 };
    g.ventures.set(r.venture_id, r.vname);
    g.categories.add(r.category);
    const m = monthlyCents(r);
    if (m == null) g.uncosted += 1; else g.byCurrency[r.currency] = (g.byCurrency[r.currency] ?? 0) + m;
    groups.set(r.normalized_name, g);
  }

  const shared = [...groups.entries()]
    .filter(([, g]) => g.ventures.size > 1)
    .map(([key, g]) => ({
      supplier: g.name,
      key,
      category: [...g.categories].join(', '),
      ventures: [...g.ventures.values()].sort(),
      venture_count: g.ventures.size,
      recorded_monthly_by_currency: g.byCurrency,
      records_without_a_monthly_figure: g.uncosted,
    }))
    .sort((a, b) => b.venture_count - a.venture_count || a.supplier.localeCompare(b.supplier));

  const totals = {};
  for (const s of shared) for (const [c, v] of Object.entries(s.recorded_monthly_by_currency)) totals[c] = (totals[c] ?? 0) + v;

  const notes = [
    `Compared ${rows.length} supplier record(s) across ${new Set(rows.map((r) => r.venture_id)).size} venture(s). Suppliers are matched by name, so differently spelled records do not match.`,
    'Recorded spend on a duplicated supplier is exposure, not a saving. What a single contract would cost is not recorded here.',
  ];
  if (shared.some((s) => s.records_without_a_monthly_figure)) notes.push('Usage-priced and free tools carry no monthly figure and are not in the totals.');
  if (!rows.length) notes.push('No supplier records exist yet. Add them on a venture\'s Operations tab.');

  return { rows: shared, totals_by_currency: totals, compared: rows.length, notes };
}
