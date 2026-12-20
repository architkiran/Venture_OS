import { z } from 'zod';
import { all, get, run, id } from './db.js';
import { audit } from './audit.js';
import { bad, conflict } from './context.js';

/*
  Capital allocated to a venture, and what it has drawn against that.

  This is deliberately not a cash balance. The finance module refuses to show
  cash or runway because nothing here is connected to a bank, and that refusal
  is right. What a studio can know without a bank feed is what it decided to
  put behind each venture and what has been spent against that decision. Those
  are both records this system holds, so both can be stated plainly.

  Everything derived here is therefore labelled as allocation, never as cash. A
  venture with months of allocation left and no money in the bank is a real
  situation, and the wording has to leave room for it.
*/

const Allocation = z.object({
  amount_cents: z.number().int().positive(),
  currency: z.string().length(3),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().max(400).optional(),
});

export function allocate(ctx, actor, ventureId, input) {
  const d = Allocation.parse(input);
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw bad('No such venture');
  if (v.status === 'archived') throw conflict('This venture is closed. Allocating capital to it would record a decision nobody made.');
  if (d.period_end <= d.period_start) throw bad('The period must end after it starts');
  const overlap = get(ctx.db, `SELECT id, period_start, period_end FROM allocations
    WHERE venture_id=? AND currency=? AND period_start < ? AND period_end > ?`, ventureId, d.currency, d.period_end, d.period_start);
  if (overlap) throw bad(`An allocation in ${d.currency} already covers ${overlap.period_start} to ${overlap.period_end}. Change that one rather than stacking a second over it.`);
  const aid = id();
  run(ctx.db, `INSERT INTO allocations (id,venture_id,amount_cents,currency,period_start,period_end,note,is_demo,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,0,?,?)`,
  aid, ventureId, d.amount_cents, d.currency, d.period_start, d.period_end, d.note ?? '', actor.id, ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'allocation.created', entity_type: 'allocation', entity_id: aid,
    detail: { amount_cents: d.amount_cents, currency: d.currency, period: `${d.period_start} to ${d.period_end}` } });
  return get(ctx.db, 'SELECT * FROM allocations WHERE id=?', aid);
}

export function removeAllocation(ctx, actor, allocationId) {
  const a = get(ctx.db, 'SELECT * FROM allocations WHERE id=?', allocationId);
  if (!a) throw bad('No such allocation');
  run(ctx.db, 'DELETE FROM allocations WHERE id=?', allocationId);
  audit(ctx, { actor, venture_id: a.venture_id, action: 'allocation.removed', entity_type: 'allocation', entity_id: allocationId,
    detail: { amount_cents: a.amount_cents, currency: a.currency } });
  return { removed: true };
}

const MONTH_MS = 30.44 * 864e5;

/**
 * How much longer this allocation lasts.
 *
 * Two things end it and the nearer one wins: running out of money at the
 * recorded rate, or reaching the date it was granted to. Dividing remaining by
 * burn alone reported sixty-five months against an allocation that expires in
 * two, which is arithmetically true and useless to a reader.
 */
function monthsLeft(ctx, a, remaining, burn) {
  const toEnd = Math.max(0, (new Date(a.period_end).getTime() - ctx.now().getTime()) / MONTH_MS);
  const round = (n) => Math.round(n * 10) / 10;
  if (remaining <= 0) return { months_of_allocation_left: 0, months_limited_by: 'money', months_basis: 'Nothing remains against this allocation.' };
  if (burn == null) return { months_of_allocation_left: round(toEnd), months_limited_by: 'period', months_basis: `Too little of the period has elapsed to read a spending rate, so this is only the time left until ${a.period_end}.` };
  if (burn === 0) return { months_of_allocation_left: round(toEnd), months_limited_by: 'period', months_basis: `No spend is recorded against this allocation, so this is the time left until ${a.period_end}.` };
  const atRate = remaining / burn;
  return atRate <= toEnd
    ? { months_of_allocation_left: round(atRate), months_limited_by: 'money', months_basis: 'What remains divided by the recorded monthly rate. The money runs out before the period does.' }
    : { months_of_allocation_left: round(toEnd), months_limited_by: 'period', months_basis: `At the recorded rate the money would last ${round(atRate)} months, but the allocation ends ${a.period_end}.` };
}

/**
 * Where a venture stands against what it was given.
 *
 * Spend is counted only inside each allocation's own period and only in its own
 * currency, because an expense in another currency is not covered by this
 * allocation and converting it here would quietly invent a rate.
 */
export function capitalFor(ctx, ventureId) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw bad('No such venture');
  const today = ctx.now().toISOString().slice(0, 10);
  const rows = all(ctx.db, 'SELECT * FROM allocations WHERE venture_id=? ORDER BY period_start DESC', ventureId);

  const allocations = rows.map((a) => {
    const spent = get(ctx.db, `SELECT COALESCE(SUM(amount_cents),0) n FROM expense_records
      WHERE venture_id=? AND currency=? AND occurred_on >= ? AND occurred_on <= ?`, ventureId, a.currency, a.period_start, a.period_end).n;
    const live = a.period_start <= today && a.period_end >= today;
    const elapsedMs = Math.max(0, Math.min(ctx.now().getTime(), new Date(a.period_end).getTime()) - new Date(a.period_start).getTime());
    const months = elapsedMs / MONTH_MS;
    const burn = months >= 0.5 ? Math.round(spent / months) : null;
    const remaining = a.amount_cents - spent;
    return {
      ...a,
      is_demo: !!a.is_demo,
      spent_cents: spent,
      remaining_cents: remaining,
      used_pct: a.amount_cents ? Math.round((spent / a.amount_cents) * 1000) / 10 : null,
      overspent: spent > a.amount_cents,
      live,
      monthly_burn_cents: burn,
      burn_basis: burn == null
        ? 'Less than two weeks have elapsed in this period, so a monthly rate from it would be noise.'
        : `Spend inside this period divided by the ${months.toFixed(1)} months elapsed.`,
      ...monthsLeft(ctx, a, remaining, burn),
    };
  });

  const current = allocations.filter((a) => a.live);
  const byCurrency = {};
  for (const a of current) {
    const c = byCurrency[a.currency] ?? { allocated_cents: 0, spent_cents: 0, remaining_cents: 0 };
    c.allocated_cents += a.amount_cents; c.spent_cents += a.spent_cents; c.remaining_cents += a.remaining_cents;
    byCurrency[a.currency] = c;
  }

  // Expenses that fall outside every allocation are real money nobody budgeted.
  // The periods are bound as parameters rather than pasted into the statement:
  // a currency is three characters of user input and has no business being
  // concatenated into SQL, whatever it was validated against on the way in.
  const clause = rows.map(() => '(currency=? AND occurred_on>=? AND occurred_on<=?)').join(' OR ');
  const params = rows.flatMap((a) => [a.currency, a.period_start, a.period_end]);
  const uncovered = rows.length
    ? all(ctx.db, `SELECT currency, COALESCE(SUM(amount_cents),0) n FROM expense_records WHERE venture_id=? AND NOT (${clause}) GROUP BY currency`, ventureId, ...params)
    : all(ctx.db, 'SELECT currency, COALESCE(SUM(amount_cents),0) n FROM expense_records WHERE venture_id=? GROUP BY currency', ventureId);

  return {
    venture_id: ventureId,
    allocations,
    current_by_currency: byCurrency,
    unallocated_spend_by_currency: Object.fromEntries(uncovered.filter((r) => r.n > 0).map((r) => [r.currency, r.n])),
    notes: [
      'This is allocated capital, not cash. Nothing here is connected to a bank, so remaining means remaining against a decision, not money you hold.',
      current.length ? null : 'No allocation covers today. Spend is still recorded, but nothing says how much this venture was meant to cost.',
      allocations.some((a) => a.overspent) ? 'An allocation has been spent past its amount.' : null,
      uncovered.some((r) => r.n > 0) ? 'Some expenses fall outside every allocation period, so they are not counted against any of them.' : null,
    ].filter(Boolean),
  };
}

/** The same picture across every venture the caller can see, one row each. */
export function capitalAcross(ctx, ventures) {
  return ventures.map((v) => {
    const c = capitalFor(ctx, v.id);
    const live = c.allocations.filter((a) => a.live);
    return {
      venture_id: v.id,
      venture_name: v.name,
      stage: v.stage,
      status: v.status,
      allocated: Object.fromEntries(Object.entries(c.current_by_currency).map(([k, x]) => [k, x.allocated_cents])),
      spent: Object.fromEntries(Object.entries(c.current_by_currency).map(([k, x]) => [k, x.spent_cents])),
      remaining: Object.fromEntries(Object.entries(c.current_by_currency).map(([k, x]) => [k, x.remaining_cents])),
      months_left: live.map((a) => a.months_of_allocation_left).filter((n) => n != null).sort((a, b) => a - b)[0] ?? null,
      months_basis: live.slice().sort((a, b) => (a.months_of_allocation_left ?? 1e9) - (b.months_of_allocation_left ?? 1e9))[0]?.months_basis ?? null,
      overspent: live.some((a) => a.overspent),
      has_allocation: live.length > 0,
    };
  });
}
