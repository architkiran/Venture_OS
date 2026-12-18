import { z } from 'zod';
import { all, get, run, id, tx } from './db.js';
import { audit } from './audit.js';
import { bad } from './context.js';
import { EXPENSE_CATEGORIES } from './domain.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const cur = z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO currency code');
const cents = z.number().int();

export const RevenueInput = z.object({
  kind: z.enum(['recurring', 'one_time', 'refund', 'fee']), amount_cents: cents.positive(), currency: cur,
  occurred_on: date, description: z.string().max(300).optional(), customer_id: z.string().optional(),
  basis: z.enum(['actual', 'estimated', 'forecast']).default('actual'),
});
export const ExpenseInput = z.object({
  category: z.enum(EXPENSE_CATEGORIES), amount_cents: cents.nonnegative(), currency: cur, occurred_on: date,
  description: z.string().max(300).optional(), basis: z.enum(['actual', 'estimated', 'forecast']).default('actual'),
  campaign_id: z.string().optional(),
});

export function addRevenue(ctx, actor, ventureId, input, { source = 'manual', is_demo = 0 } = {}) {
  const v = RevenueInput.parse(input);
  if (v.customer_id && !get(ctx.db, 'SELECT 1 x FROM customers WHERE id=? AND venture_id=?', v.customer_id, ventureId)) throw bad('customer_id does not belong to this venture');
  const rid = id();
  run(ctx.db, `INSERT INTO revenue_records (id,venture_id,customer_id,kind,amount_cents,currency,occurred_on,description,source,basis,is_demo,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    rid, ventureId, v.customer_id ?? null, v.kind, v.amount_cents, v.currency, v.occurred_on, v.description ?? null, source, v.basis, is_demo, actor.id, ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'revenue.recorded', entity_type: 'revenue_record', entity_id: rid, detail: { kind: v.kind, amount_cents: v.amount_cents, currency: v.currency, source } });
  return rid;
}

export function addExpense(ctx, actor, ventureId, input, { source = 'manual', is_demo = 0 } = {}) {
  const v = ExpenseInput.parse(input);
  if (v.campaign_id && !get(ctx.db, 'SELECT 1 x FROM campaigns WHERE id=? AND venture_id=?', v.campaign_id, ventureId)) throw bad('Unknown campaign for this venture');
  if (v.campaign_id && v.category !== 'marketing') throw bad('Only a marketing expense can be tagged to a campaign');
  const eid = id();
  run(ctx.db, `INSERT INTO expense_records (id,venture_id,category,amount_cents,currency,occurred_on,description,source,basis,campaign_id,is_demo,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    eid, ventureId, v.category, v.amount_cents, v.currency, v.occurred_on, v.description ?? null, source, v.basis, v.campaign_id ?? null, is_demo, actor.id, ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'expense.recorded', entity_type: 'expense_record', entity_id: eid, detail: { category: v.category, amount_cents: v.amount_cents, currency: v.currency, source, campaign_id: v.campaign_id ?? null } });
  return eid;
}

/** CSV import. Header row required. revenue: kind,amount,currency,date,description. expense: category,amount,currency,date,description. Amount is decimal units. All-or-nothing. */
export function importCsv(ctx, actor, ventureId, kind, text) {
  const lines = String(text).trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw bad('CSV needs a header row and at least one data row');
  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const need = kind === 'revenue' ? ['kind', 'amount', 'currency', 'date'] : ['category', 'amount', 'currency', 'date'];
  for (const n of need) if (!header.includes(n)) throw bad(`CSV is missing column "${n}"`);
  const rows = lines.slice(1).map((line, i) => {
    const cells = line.split(',').map((c) => c.trim());
    const o = Object.fromEntries(header.map((h, j) => [h, cells[j]]));
    const amount = Number(o.amount);
    if (!Number.isFinite(amount)) throw bad(`Row ${i + 2}: amount is not a number`);
    const base = { amount_cents: Math.round(amount * 100), currency: o.currency?.toUpperCase(), occurred_on: o.date, description: o.description || undefined };
    try {
      return kind === 'revenue' ? RevenueInput.parse({ ...base, kind: o.kind }) : ExpenseInput.parse({ ...base, category: o.category });
    } catch (e) {
      throw bad(`Row ${i + 2}: ${e.issues?.map((x) => x.message).join('; ') ?? e.message}`);
    }
  });
  tx(ctx.db, () => { for (const r of rows) (kind === 'revenue' ? addRevenue : addExpense)(ctx, actor, ventureId, r, { source: 'csv_import' }); });
  audit(ctx, { actor, venture_id: ventureId, action: 'finance.imported', detail: { kind, rows: rows.length } });
  return { imported: rows.length };
}

export function setFxRate(ctx, actor, { from, to, rate, as_of, source }) {
  if (!(rate > 0)) throw bad('rate must be positive');
  run(ctx.db, 'INSERT OR REPLACE INTO fx_rates (from_currency,to_currency,rate,as_of,source) VALUES (?,?,?,?,?)', from, to, rate, as_of, source);
  audit(ctx, { actor, action: 'fx.set', detail: { from, to, rate, as_of, source } });
}

function rate(ctx, from, to) {
  if (from === to) return { rate: 1, as_of: null, source: 'identity' };
  const d = get(ctx.db, 'SELECT * FROM fx_rates WHERE from_currency=? AND to_currency=?', from, to);
  if (d) return { rate: d.rate, as_of: d.as_of, source: d.source };
  const inv = get(ctx.db, 'SELECT * FROM fx_rates WHERE from_currency=? AND to_currency=?', to, from);
  return inv ? { rate: 1 / inv.rate, as_of: inv.as_of, source: inv.source + ' (inverted)' } : null;
}

export function convert(ctx, byCurrency, base) {
  let total = 0;
  const missing = [];
  const used = [];
  for (const [c, v] of Object.entries(byCurrency)) {
    const r = rate(ctx, c, base);
    if (!r) { missing.push(`${c}->${base}`); continue; }
    total += v * r.rate;
    if (c !== base) used.push({ pair: `${c}->${base}`, rate: r.rate, as_of: r.as_of, source: r.source });
  }
  return missing.length ? { currency: base, cents: null, missing_rates: missing, rates_used: used } : { currency: base, cents: Math.round(total), missing_rates: [], rates_used: used };
}

const sumBy = (rows, f = (r) => r.amount_cents) => rows.reduce((m, r) => ((m[r.currency] = (m[r.currency] ?? 0) + f(r)), m), {});
const addMaps = (a, b, sign = 1) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = (o[k] ?? 0) + sign * v; return o; };

export function monthlyEquivalent(sub) { return sub.interval === 'year' ? sub.amount_cents / 12 : sub.amount_cents; }

/** Venture finance summary for [from,to] inclusive. Only 'actual' records feed headline metrics. */
export function summarize(ctx, ventureId, { from, to }) {
  const v = get(ctx.db, 'SELECT base_currency FROM ventures WHERE id=?', ventureId);
  const base = v?.base_currency ?? 'USD';
  const inRange = (t) => all(ctx.db, `SELECT * FROM ${t} WHERE venture_id=? AND occurred_on BETWEEN ? AND ? AND basis='actual'`, ventureId, from, to);
  const revs = inRange('revenue_records');
  const exps = inRange('expense_records');
  const period = `${from} to ${to}`;
  const demo = revs.some((r) => r.is_demo) || exps.some((r) => r.is_demo);
  const last = (t) => get(ctx.db, `SELECT MAX(created_at) m FROM ${t} WHERE venture_id=?`, ventureId)?.m ?? null;
  const lastUpdated = [last('revenue_records'), last('expense_records')].filter(Boolean).sort().pop() ?? null;
  const sources = [...new Set([...revs, ...exps].map((r) => r.source))];

  const revenue = sumBy(revs.filter((r) => r.kind === 'recurring' || r.kind === 'one_time'));
  const refunds = sumBy(revs.filter((r) => r.kind === 'refund'));
  const expenses = sumBy(exps);
  const net = addMaps(addMaps(revenue, refunds, -1), expenses, -1);
  const byCategory = {};
  for (const e of exps) { byCategory[e.category] ??= {}; byCategory[e.category][e.currency] = (byCategory[e.category][e.currency] ?? 0) + e.amount_cents; }

  const subs = all(ctx.db, `SELECT * FROM subscriptions WHERE venture_id=? AND started_at<=? AND (cancelled_at IS NULL OR cancelled_at>?)`, ventureId, to, to);
  const mrr = {};
  for (const s of subs) mrr[s.currency] = (mrr[s.currency] ?? 0) + Math.round(monthlyEquivalent(s));

  const cogsCats = new Set(['hosting', 'ai_models', 'payment_fees']);
  const cogs = sumBy(exps.filter((e) => cogsCats.has(e.category)));
  const netRev = addMaps(revenue, refunds, -1);
  const gm = {};
  for (const c of Object.keys(netRev)) if (netRev[c] > 0) gm[c] = +(((netRev[c] - (cogs[c] ?? 0)) / netRev[c]) * 100).toFixed(1);

  const newCust = get(ctx.db, `SELECT COUNT(*) n FROM customers WHERE venture_id=? AND started_at BETWEEN ? AND ?`, ventureId, from, to).n;
  const mkt = sumBy(exps.filter((e) => e.category === 'marketing'));
  const cac = {};
  if (newCust > 0) for (const [c, v2] of Object.entries(mkt)) cac[c] = Math.round(v2 / newCust);
  const startActive = get(ctx.db, `SELECT COUNT(*) n FROM customers WHERE venture_id=? AND started_at<? AND (churned_at IS NULL OR churned_at>=?)`, ventureId, from, from).n;
  const churned = get(ctx.db, `SELECT COUNT(*) n FROM customers WHERE venture_id=? AND churned_at BETWEEN ? AND ? AND started_at<?`, ventureId, from, to, from).n;

  const m = (key, label, value, definition, extra = {}) => ({ key, label, value, definition, period, basis: 'actual', source: sources.length ? sources.join(', ') : 'no records', last_updated: lastUpdated, ...extra });
  const money = (key, label, byCur, definition) => m(key, label, byCur, definition, { kind: 'money', converted: convert(ctx, byCur, base) });

  return {
    venture_id: ventureId, base_currency: base, period: { from, to }, contains_demo_data: demo,
    record_counts: { revenue: revs.length, expenses: exps.length },
    metrics: [
      money('revenue', 'Recognised revenue', revenue, 'Sum of actual recurring and one-time revenue records dated in the period, before refunds.'),
      money('refunds', 'Refunds', refunds, 'Sum of actual refund records dated in the period.'),
      money('expenses', 'Operating expenses', expenses, 'Sum of actual expense records dated in the period, all categories.'),
      money('net_operating_result', 'Net operating result', net, 'Revenue minus refunds minus expenses. Actual records only. Not profit: no tax, depreciation or accruals.'),
      money('mrr', 'MRR', mrr, 'Monthly-equivalent amount of subscriptions active on the last day of the period (annual plans divided by 12).'),
      money('arr', 'ARR', Object.fromEntries(Object.entries(mrr).map(([c, v2]) => [c, v2 * 12])), 'MRR multiplied by 12. Not a forecast.'),
      m('gross_margin_pct', 'Gross margin (%)', gm, 'Net revenue minus hosting, AI model and payment-fee expenses, as a percent of net revenue. Per currency.', { kind: 'percent' }),
      m('cac', 'Customer acquisition cost', Object.keys(cac).length ? cac : null, 'Marketing expense divided by customers whose start date falls in the period.', { kind: 'money', unavailable_reason: newCust === 0 ? 'No new customers recorded in the period.' : Object.keys(cac).length ? undefined : 'No marketing expense recorded.' }),
      m('churn_pct', 'Customer churn (%)', startActive > 0 ? +((churned / startActive) * 100).toFixed(1) : null, 'Customers active at period start who churned during the period, divided by customers active at period start.', { kind: 'percent', unavailable_reason: startActive === 0 ? 'No customers were active at the start of the period.' : undefined }),
      m('ltv', 'Lifetime value', null, 'Not computed.', { unavailable_reason: 'No defensible method with the data held. Needs cohort retention over time.' }),
      m('cash_balance', 'Cash balance', null, 'Bank balance from a verified financial source.', { unavailable_reason: 'No verified financial source is connected. Entered records are not a cash balance.' }),
      m('cash_runway', 'Cash runway', null, 'Cash balance divided by net monthly burn.', { unavailable_reason: 'Requires a verified cash balance.' }),
    ],
    expenses_by_category: byCategory,
  };
}

export function customerCounts(ctx, ventureId, from, to) {
  const active = get(ctx.db, `SELECT COUNT(*) n FROM customers WHERE venture_id=? AND status='active'`, ventureId).n;
  const added = get(ctx.db, `SELECT COUNT(*) n FROM customers WHERE venture_id=? AND started_at BETWEEN ? AND ?`, ventureId, from, to).n;
  return { active, added_in_period: added };
}
