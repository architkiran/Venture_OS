import { all, get } from './db.js';
import { verifyChain } from './audit.js';
import { dayOf, addDays } from './reports.js';
import { criteriaFor } from './gates.js';

/** One criterion's current state, without re-reading the whole venture each time. */
const criterionState = (ctx, v, c) => criteriaFor(ctx, v.id, c.stage).find((x) => x.id === c.id) ?? { ...c, state: 'not_met' };

/**
 * Each check looks for a contradiction or a stale state in stored records. None of them judges the
 * business, none of them guesses, and none of them changes anything. A check that finds nothing is
 * reported as passing, so silence always means it ran.
 */
const CHECKS = [
  {
    key: 'audit_chain_broken', severity: 'critical', scope: 'portfolio',
    title: 'The audit log has been altered',
    means: 'Each audit event carries the hash of the one before it. The chain no longer verifies, so a row was changed or removed outside the application.',
    action: 'Treat every figure here as unverified until you know what changed. Restore from a backup if you have one.',
    find: (ctx) => { const r = verifyChain(ctx); return r.ok ? [] : [{ label: `Chain breaks at event ${r.broken_at_seq}`, entity_type: 'audit_event', entity_id: String(r.broken_at_seq) }]; },
  },
  {
    key: 'revenue_currency_without_rate', severity: 'warn', scope: 'venture',
    title: 'Money recorded in a currency with no exchange rate',
    means: 'Totals in this venture stay split by currency because no rate was entered, so no combined figure can be shown.',
    action: 'Enter the rate in Integrations and settings, or accept the per-currency split.',
    find: (ctx, v) => all(ctx.db, `SELECT DISTINCT currency FROM (
        SELECT currency FROM revenue_records WHERE venture_id=? UNION SELECT currency FROM expense_records WHERE venture_id=?)
      WHERE currency<>? AND currency NOT IN (SELECT from_currency FROM fx_rates WHERE to_currency=?)`, v.id, v.id, v.base_currency, v.base_currency)
      .map((r) => ({ label: `${r.currency} has no rate to ${v.base_currency}`, entity_type: 'fx_rate', entity_id: r.currency })),
  },
  {
    key: 'active_subscription_no_recent_revenue', severity: 'warn', scope: 'venture',
    title: 'Active subscription with no recent payment recorded',
    means: 'The subscription is marked active but no revenue record has arrived for that customer in 45 days. Either the payment was missed or the record was never entered.',
    action: 'Check the payment, then either record it or cancel the subscription.',
    find: (ctx, v, today) => all(ctx.db, `SELECT s.id, c.name FROM subscriptions s LEFT JOIN customers c ON c.id=s.customer_id
      WHERE s.venture_id=? AND s.status='active' AND s.started_at<=?
      AND NOT EXISTS (SELECT 1 FROM revenue_records r WHERE r.venture_id=s.venture_id AND r.occurred_on>=?)`, v.id, addDays(today, -45), addDays(today, -45))
      .map((s) => ({ label: `${s.name ?? 'Unnamed customer'} has an active subscription but no payment in 45 days`, entity_type: 'subscription', entity_id: s.id })),
  },
  {
    key: 'customer_dates_impossible', severity: 'critical', scope: 'venture',
    title: 'A customer churned before they started',
    means: 'The churn date is earlier than the start date, so retention and churn figures built on this row are wrong.',
    action: 'Correct the dates on the customer record.',
    find: (ctx, v) => all(ctx.db, `SELECT id, name FROM customers WHERE venture_id=? AND churned_at IS NOT NULL AND started_at IS NOT NULL AND churned_at<started_at`, v.id)
      .map((c) => ({ label: `${c.name} has a churn date before their start date`, entity_type: 'customer', entity_id: c.id })),
  },
  {
    key: 'won_deal_without_customer', severity: 'info', scope: 'venture',
    title: 'Won deal with no customer record',
    means: 'The deal closed as won but nothing links it to a customer, so it counts towards no retention or revenue figure.',
    action: 'Create the customer, or accept that this deal stays a pipeline fact only.',
    find: (ctx, v) => all(ctx.db, `SELECT id, title FROM deals WHERE venture_id=? AND status='won' AND customer_id IS NULL`, v.id)
      .map((d) => ({ label: `${d.title} was won but has no customer`, entity_type: 'deal', entity_id: d.id })),
  },
  {
    key: 'deal_past_expected_close', severity: 'warn', scope: 'venture',
    title: 'Open deal past the date it was expected to close',
    means: 'The expected close date has passed and the deal is still open, so the pipeline figure above includes a date nobody has revisited.',
    action: 'Move the date, or close the deal as won or lost.',
    find: (ctx, v, today) => all(ctx.db, `SELECT id, title, expected_close_on FROM deals WHERE venture_id=? AND status='open' AND expected_close_on IS NOT NULL AND expected_close_on<?`, v.id, today)
      .map((d) => ({ label: `${d.title} was expected to close on ${d.expected_close_on}`, entity_type: 'deal', entity_id: d.id })),
  },
  {
    key: 'ticket_without_first_reply', severity: 'warn', scope: 'venture',
    title: 'Support ticket nobody has answered',
    means: 'The ticket has been open for more than 3 days with no message to the customer.',
    action: 'Reply, or close it if it was handled elsewhere.',
    find: (ctx, v, today) => all(ctx.db, `SELECT id, subject FROM tickets WHERE venture_id=? AND first_response_at IS NULL AND status NOT IN ('resolved','closed') AND created_at<?`, v.id, addDays(today, -3) + 'T00:00:00.000Z')
      .map((t) => ({ label: t.subject, entity_type: 'ticket', entity_id: t.id })),
  },
  {
    key: 'agent_draft_never_sent', severity: 'info', scope: 'venture',
    title: 'Agent reply still sitting as a draft',
    means: 'An agent drafted a reply more than 2 days ago and nobody marked it sent. Nothing in this build can send it, so the customer has heard nothing.',
    action: 'Send it yourself and mark it sent, or delete the thought.',
    find: (ctx, v, today) => all(ctx.db, `SELECT m.id, t.subject FROM ticket_messages m JOIN tickets t ON t.id=m.ticket_id
      WHERE m.venture_id=? AND m.is_draft=1 AND m.at<?`, v.id, addDays(today, -2) + 'T00:00:00.000Z')
      .map((m) => ({ label: `Draft on "${m.subject}"`, entity_type: 'ticket', entity_id: m.id })),
  },
  {
    key: 'campaign_over_budget', severity: 'warn', scope: 'venture',
    title: 'Campaign has spent more than its budget',
    means: 'Tagged marketing expenses exceed the budget recorded on the campaign.',
    action: 'Raise the budget if that was the decision, or stop the campaign.',
    find: (ctx, v) => all(ctx.db, `SELECT c.id, c.name, c.budget_cents, c.currency,
        (SELECT COALESCE(SUM(e.amount_cents),0) FROM expense_records e WHERE e.campaign_id=c.id AND e.basis='actual' AND e.currency=c.currency) spent
      FROM campaigns c WHERE c.venture_id=? AND c.budget_cents>0`, v.id)
      .filter((c) => c.spent > c.budget_cents)
      .map((c) => ({ label: `${c.name} has spent ${(c.spent / 100).toFixed(2)} of a ${(c.budget_cents / 100).toFixed(2)} ${c.currency} budget`, entity_type: 'campaign', entity_id: c.id })),
  },
  {
    key: 'must_requirement_without_evidence', severity: 'info', scope: 'venture',
    title: 'A must-have requirement cites no evidence',
    means: 'The requirement is marked must and is not dropped, but no recorded evidence is linked to it. It is a scope decision, not a validated need.',
    action: 'Link the evidence, record some, or lower the priority.',
    find: (ctx, v) => all(ctx.db, `SELECT id, title FROM requirements WHERE venture_id=? AND priority='must' AND status<>'dropped' AND evidence_id IS NULL`, v.id)
      .map((r) => ({ label: r.title, entity_type: 'requirement', entity_id: r.id })),
  },
  {
    key: 'approval_waiting_too_long', severity: 'warn', scope: 'venture',
    title: 'Approval waiting more than 7 days',
    means: 'A task has been stopped at the Approvals inbox for over a week. Everything depending on it is stopped too.',
    action: 'Approve, reject, or request changes.',
    find: (ctx, v, today) => all(ctx.db, `SELECT id, action_summary FROM approvals WHERE venture_id=? AND status='pending' AND created_at<?`, v.id, addDays(today, -7) + 'T00:00:00.000Z')
      .map((a) => ({ label: a.action_summary, entity_type: 'approval', entity_id: a.id })),
  },
  {
    key: 'workflow_overdue_never_started', severity: 'info', scope: 'venture',
    title: 'Workflow past its due date with nobody starting it',
    means: 'The workflow has a cadence and is due, but it does not start itself and no run was started by hand.',
    action: 'Run it, let it start itself, or change its cadence to manual.',
    find: (ctx, v, today) => all(ctx.db, `SELECT id, name, next_due_on FROM workflows WHERE venture_id=? AND status='active' AND auto_start=0 AND next_due_on IS NOT NULL AND next_due_on<?`, v.id, today)
      .map((w) => ({ label: `${w.name} was due on ${w.next_due_on}`, entity_type: 'workflow', entity_id: w.id })),
  },
  {
    key: 'incident_open_too_long', severity: 'warn', scope: 'venture',
    title: 'Incident open for more than 7 days',
    means: 'The incident has not been mitigated or resolved in a week. Either it is still hurting customers or it was fixed and nobody closed it.',
    action: 'Update it, or resolve it with what you found.',
    find: (ctx, v, today) => all(ctx.db, `SELECT id, title, severity FROM incidents WHERE venture_id=? AND status<>'resolved' AND detected_at<?`, v.id, addDays(today, -7) + 'T00:00:00.000Z')
      .map((i) => ({ label: `[${i.severity}] ${i.title}`, entity_type: 'incident', entity_id: i.id })),
  },
  {
    key: 'major_incident_without_root_cause', severity: 'warn', scope: 'venture',
    title: 'Major incident resolved with no root cause recorded',
    means: 'A sev1 or sev2 incident was closed without saying what caused it, so nothing stops it happening again.',
    action: 'Add the root cause, or record plainly that none was established.',
    find: (ctx, v) => all(ctx.db, `SELECT id, title FROM incidents WHERE venture_id=? AND status='resolved' AND severity IN ('sev1','sev2') AND (root_cause IS NULL OR TRIM(root_cause)='')`, v.id)
      .map((i) => ({ label: i.title, entity_type: 'incident', entity_id: i.id })),
  },
  {
    key: 'evidence_without_source', severity: 'info', scope: 'venture',
    title: 'Evidence with no source recorded',
    means: 'Primary or secondary evidence names no knowledge source, so a colleague cannot check where the claim came from.',
    action: 'Record the source and cite it from the evidence.',
    find: (ctx, v) => all(ctx.db, `SELECT id, claim FROM evidence WHERE venture_id=? AND kind IN ('primary','secondary') AND source_id IS NULL`, v.id)
      .map((e) => ({ label: e.claim, entity_type: 'evidence', entity_id: e.id })),
  },
  {
    key: 'level3_agent_without_policy', severity: 'warn', scope: 'portfolio',
    title: 'Agent at level 3 with no policy in force',
    means: 'The agent looks more autonomous than it is. With no active policy it behaves exactly as level 2.',
    action: 'Write a policy for it, or lower it to level 2 so the level matches the behaviour.',
    find: (ctx, _v, today) => all(ctx.db, `SELECT a.id, a.name FROM agents a WHERE a.autonomy_level>=3 AND a.status<>'retired'
      AND NOT EXISTS (SELECT 1 FROM policies p WHERE p.agent_id=a.id AND p.status='active' AND p.starts_on<=? AND p.expires_on>=?)`, today, today)
      .map((a) => ({ label: a.name, entity_type: 'agent', entity_id: a.id })),
  },
  {
    key: 'policy_expiring_soon', severity: 'info', scope: 'portfolio',
    title: 'Autonomy policy expiring within 14 days',
    means: 'When it expires the agent goes back to asking for approval on that tool. That is the intended behaviour, not a fault.',
    action: 'Write a fresh policy if the work should continue unattended.',
    find: (ctx, _v, today) => all(ctx.db, `SELECT id, name, expires_on FROM policies WHERE status='active' AND expires_on>=? AND expires_on<=?`, today, addDays(today, 14))
      .map((p) => ({ label: `${p.name} expires on ${p.expires_on}`, entity_type: 'policy', entity_id: p.id })),
  },
  {
    key: 'demo_data_present', severity: 'info', scope: 'portfolio',
    title: 'Demo data is still in the database',
    means: 'Demo ventures and records are mixed in with real ones. Every figure that includes them is labelled, but they are not yours.',
    action: 'Remove it from Integrations and settings once you no longer need it.',
    find: (ctx) => { const n = get(ctx.db, 'SELECT COUNT(*) n FROM ventures WHERE is_demo=1').n; return n ? [{ label: `${n} demo venture(s) and their records`, entity_type: 'venture', entity_id: 'demo' }] : []; },
  },
  {
    key: 'criterion_overdue_unmet', severity: 'warn', scope: 'venture',
    title: 'A criterion is past its date and still not met',
    means: 'Something the venture set itself to prove by a date has not been proved, and the date has gone. Nobody has recorded a decision about it either way.',
    action: 'Record a decision on the Gate tab: advance and acknowledge it, revise the target, or stop.',
    find: (ctx, v, today) => all(ctx.db, `SELECT * FROM criteria WHERE venture_id=? AND stage=? AND due_on IS NOT NULL AND due_on < ?`, v.id, v.stage, today)
      .map((c) => criterionState(ctx, v, c))
      .filter((c) => c.state !== 'met')
      .map((c) => ({ label: `${c.title} was due ${c.due_on}`, entity_type: 'criterion', entity_id: c.id })),
  },
  {
    key: 'stage_without_criteria', severity: 'info', scope: 'venture',
    title: 'A venture is in a stage with nothing written down to prove',
    means: 'Nothing records what this stage is meant to establish, so when it ends there is no way to say whether it worked.',
    action: 'Write the criteria for this stage before the work, not after it.',
    // A week's grace. Flagging a venture the moment it is created would make
    // this check noise, and a check people learn to ignore is worse than none.
    find: (ctx, v, today) => (v.status === 'paused'
      || dayOf(v.created_at) > addDays(today, -7)
      || get(ctx.db, 'SELECT COUNT(*) n FROM criteria WHERE venture_id=? AND stage=?', v.id, v.stage).n > 0
      ? []
      : [{ label: `${v.name} has been in ${v.stage} for over a week with no criteria`, entity_type: 'venture', entity_id: v.id }]),
  },
  {
    key: 'no_decision_in_90_days', severity: 'warn', scope: 'venture',
    title: 'No decision has been recorded about this venture for 90 days',
    means: 'A studio that never revisits a venture is not choosing to continue it, only failing to stop it. Attention and money keep going somewhere nobody has looked at in three months.',
    action: 'Record a portfolio review: scale, hold, pause or stop, with the reason.',
    find: (ctx, v, today) => {
      const last = get(ctx.db, 'SELECT decided_at FROM venture_decisions WHERE venture_id=? ORDER BY decided_at DESC LIMIT 1', v.id);
      const since = last ? dayOf(last.decided_at) : dayOf(v.created_at);
      if (since > addDays(today, -90)) return [];
      return [{ label: last ? `Last decision ${since}` : `No decision since the venture was created on ${since}`, entity_type: 'venture', entity_id: v.id }];
    },
  },
  {
    key: 'allocation_overspent', severity: 'warn', scope: 'venture',
    title: 'An allocation has been spent past its amount',
    means: 'Recorded expenses inside the period exceed what was allocated for it. This is about a decision being exceeded, not about a bank balance.',
    action: 'Either raise the allocation deliberately or find what is being charged to this venture that should not be.',
    find: (ctx, v) => all(ctx.db, `SELECT a.*, (SELECT COALESCE(SUM(e.amount_cents),0) FROM expense_records e
        WHERE e.venture_id=a.venture_id AND e.currency=a.currency AND e.occurred_on>=a.period_start AND e.occurred_on<=a.period_end) spent
      FROM allocations a WHERE a.venture_id=?`, v.id)
      .filter((a) => a.spent > a.amount_cents)
      .map((a) => ({ label: `${a.period_start} to ${a.period_end}: ${a.spent / 100} spent of ${a.amount_cents / 100} ${a.currency}`, entity_type: 'allocation', entity_id: a.id })),
  },
  {
    key: 'operating_without_allocation', severity: 'info', scope: 'venture',
    title: 'A venture is spending with nothing allocated to it',
    means: 'Expenses are recorded against this venture and no allocation covers today, so nothing says how much it was meant to cost.',
    action: 'Record an allocation on the Capital tab, or accept that this venture has no budget of record.',
    find: (ctx, v, today) => {
      const spending = get(ctx.db, 'SELECT COUNT(*) n FROM expense_records WHERE venture_id=?', v.id).n > 0;
      const covered = get(ctx.db, 'SELECT COUNT(*) n FROM allocations WHERE venture_id=? AND period_start<=? AND period_end>=?', v.id, today, today).n > 0;
      return spending && !covered ? [{ label: `${v.name} records expenses with no allocation covering ${today}`, entity_type: 'venture', entity_id: v.id }] : [];
    },
  },
];

export const CHECK_KEYS = CHECKS.map((c) => c.key);

export function runChecks(ctx, ventureIds, { includePortfolio = true } = {}) {
  const today = dayOf(ctx.iso());
  const ventures = ventureIds.map((id) => get(ctx.db, 'SELECT * FROM ventures WHERE id=?', id)).filter((v) => v && v.status !== 'archived');
  const results = [];
  for (const c of CHECKS) {
    if (c.scope === 'portfolio' && !includePortfolio) continue;
    const findings = [];
    if (c.scope === 'portfolio') findings.push(...c.find(ctx, null, today).map((f) => ({ ...f, venture_id: null, venture_name: null })));
    else for (const v of ventures) findings.push(...c.find(ctx, v, today).map((f) => ({ ...f, venture_id: v.id, venture_name: v.name })));
    results.push({ key: c.key, title: c.title, severity: c.severity, scope: c.scope, means: c.means, action: c.action, count: findings.length, findings: findings.slice(0, 50), passed: findings.length === 0 });
  }
  const order = { critical: 0, warn: 1, info: 2 };
  results.sort((a, b) => (a.passed - b.passed) || (order[a.severity] - order[b.severity]) || (b.count - a.count));
  return {
    ran_at: ctx.iso(), checks_run: results.length, ventures_covered: ventures.length,
    totals: { critical: results.filter((r) => !r.passed && r.severity === 'critical').length, warn: results.filter((r) => !r.passed && r.severity === 'warn').length, info: results.filter((r) => !r.passed && r.severity === 'info').length, passed: results.filter((r) => r.passed).length },
    results,
    note: 'Every check reads stored records and changes nothing. A check that found nothing is listed as passed, so silence here always means it ran.',
  };
}
