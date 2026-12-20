import { all, get } from './db.js';
import { summarize } from './finance.js';
import { addDays, dayOf } from './reports.js';
import { sharedCapabilities } from './vendors.js';
import { gateFor } from './gates.js';

/** Cents to a readable amount, for a sentence rather than a column. */
const fmt = (cents, currency) => `${(cents / 100).toLocaleString('en-US', { style: 'currency', currency, maximumFractionDigits: 0 })}`;

const link = (type, id, label) => ({ type, id, label });
const pctChange = (a, b) => (b > 0 ? +(((a - b) / b) * 100).toFixed(1) : null);

export const QUESTIONS = [
  { key: 'fastest_growing', label: 'Which venture is growing fastest?' },
  { key: 'best_retention', label: 'Which venture has the strongest customer retention?' },
  { key: 'rising_costs', label: 'Where are costs rising?' },
  { key: 'needs_attention', label: 'Which business needs founder attention?' },
  { key: 'experiments_customers', label: 'Which experiments produced customers?' },
  { key: 'biggest_risks', label: 'What are the biggest portfolio risks?' },
  { key: 'this_week', label: 'What should the founder prioritise this week?' },
  { key: 'shared_capabilities', label: 'Which shared capabilities could reduce costs?' },
  { key: 'decisions_due', label: 'Which ventures are overdue a decision?' },
];

export function answer(ctx, key, ventureIds, endDate = dayOf(ctx.iso())) {
  const ventures = ventureIds.map((id) => get(ctx.db, 'SELECT * FROM ventures WHERE id=?', id)).filter((v) => v && v.status !== 'archived');
  const cur = { from: addDays(endDate, -29), to: endDate };
  const prev = { from: addDays(endDate, -59), to: addDays(endDate, -30) };
  const period = `${cur.from} to ${cur.to} (compared with ${prev.from} to ${prev.to})`;
  const out = (answerText, rows = [], missing = []) => ({ key, period, answer: answerText, evidence: rows, missing_data: missing, basis: 'Computed from stored actual records at request time. No model inference.' });
  const fin = (v, p) => summarize(ctx, v.id, p);

  if (key === 'fastest_growing') {
    const rows = [], missing = [];
    for (const v of ventures) {
      const base = v.base_currency;
      const a = fin(v, cur).metrics.find((m) => m.key === 'revenue').value[base] ?? 0;
      const b = fin(v, prev).metrics.find((m) => m.key === 'revenue').value[base] ?? 0;
      if (b <= 0) { missing.push(`${v.name}: no revenue in the prior period, growth rate undefined`); continue; }
      rows.push({ venture: link('venture', v.id, v.name), revenue_current_cents: a, revenue_prior_cents: b, currency: base, growth_pct: pctChange(a, b) });
    }
    rows.sort((x, y) => y.growth_pct - x.growth_pct);
    return out(rows.length ? `${rows[0].venture.label} grew revenue ${rows[0].growth_pct}% (${rows[0].currency}).` : 'Not enough data: no venture has revenue in both periods.', rows, missing);
  }
  if (key === 'best_retention') {
    const rows = [], missing = [];
    for (const v of ventures) {
      const churn = fin(v, cur).metrics.find((m) => m.key === 'churn_pct');
      if (churn.value === null) { missing.push(`${v.name}: ${churn.unavailable_reason}`); continue; }
      rows.push({ venture: link('venture', v.id, v.name), churn_pct: churn.value });
    }
    rows.sort((x, y) => x.churn_pct - y.churn_pct);
    return out(rows.length ? `${rows[0].venture.label} has the lowest churn at ${rows[0].churn_pct}%.` : 'Retention cannot be computed yet.', rows, missing);
  }
  if (key === 'rising_costs') {
    const rows = [], missing = [];
    for (const v of ventures) {
      const a = fin(v, cur).metrics.find((m) => m.key === 'expenses').value[v.base_currency] ?? 0;
      const b = fin(v, prev).metrics.find((m) => m.key === 'expenses').value[v.base_currency] ?? 0;
      if (b <= 0) { missing.push(`${v.name}: no prior-period expenses`); continue; }
      rows.push({ venture: link('venture', v.id, v.name), expenses_current_cents: a, expenses_prior_cents: b, currency: v.base_currency, change_pct: pctChange(a, b) });
    }
    rows.sort((x, y) => y.change_pct - x.change_pct);
    const rising = rows.filter((r) => r.change_pct > 0);
    return out(rising.length ? `Costs rose most at ${rising[0].venture.label} (+${rising[0].change_pct}%).` : 'No venture shows rising costs where both periods have data.', rows, missing);
  }
  if (key === 'needs_attention' || key === 'this_week') {
    // Every term is a count of something stored, and every term is shown, so the ranking can be argued with.
    const WEIGHTS = { pending_approvals: 3, failed_tasks: 2, high_or_critical_risks: 3, tickets_awaiting_first_reply: 3, unsent_agent_drafts: 1, deals_closing_soon: 2, workflow_runs_stuck: 2, inactive_over_14_days: 2 };
    const rows = ventures.map((v) => {
      const n = (sql, ...args) => get(ctx.db, sql, v.id, ...args).n;
      const last = get(ctx.db, 'SELECT MAX(at) m FROM audit_events WHERE venture_id=?', v.id).m;
      const staleDays = last ? Math.floor((ctx.now().getTime() - new Date(last).getTime()) / 864e5) : null;
      const parts = {
        pending_approvals: n(`SELECT COUNT(*) n FROM approvals WHERE venture_id=? AND status='pending'`),
        failed_tasks: n(`SELECT COUNT(*) n FROM tasks WHERE venture_id=? AND status='failed'`),
        high_or_critical_risks: n(`SELECT COUNT(*) n FROM risks WHERE venture_id=? AND status<>'closed' AND severity IN ('high','critical')`),
        tickets_awaiting_first_reply: n(`SELECT COUNT(*) n FROM tickets WHERE venture_id=? AND first_response_at IS NULL AND status NOT IN ('resolved','closed')`),
        unsent_agent_drafts: n(`SELECT COUNT(*) n FROM ticket_messages WHERE venture_id=? AND is_draft=1`),
        deals_closing_soon: n(`SELECT COUNT(*) n FROM deals WHERE venture_id=? AND status='open' AND expected_close_on IS NOT NULL AND expected_close_on<=?`, addDays(endDate, 14)),
        workflow_runs_stuck: n(`SELECT COUNT(*) n FROM workflow_runs r WHERE r.venture_id=? AND EXISTS (SELECT 1 FROM workflow_run_steps rs JOIN tasks t ON t.id=rs.task_id WHERE rs.run_id=r.id AND t.status IN ('failed','awaiting_approval'))`),
        inactive_over_14_days: staleDays !== null && staleDays > 14 ? 1 : 0,
      };
      const score = Object.entries(parts).reduce((sum, [k2, val]) => sum + val * WEIGHTS[k2], 0);
      const why = Object.entries(parts).filter(([, val]) => val > 0).map(([k2, val]) => `${val} ${k2.replace(/_/g, ' ')}`);
      return { venture: link('venture', v.id, v.name), ...parts, days_since_last_activity: staleDays, attention_score: score, reasons: why };
    }).sort((a, b) => b.attention_score - a.attention_score);
    const top = rows.filter((r) => r.attention_score > 0);
    const text = top.length
      ? `${top[0].venture.label} needs attention first (score ${top[0].attention_score}: ${top[0].reasons.join(', ')}).`
      : 'Nothing is flagged. That covers approvals, failed tasks, risks, unanswered tickets, unsent drafts, deals closing soon, stuck workflow runs and inactivity, and nothing else.';
    const first = top[0] && top[0].pending_approvals ? 'Clear the pending approvals first; nothing behind them can move.'
      : top[0] && top[0].tickets_awaiting_first_reply ? 'Answer the waiting tickets first; a customer is holding.'
        : top[0] ? 'Start with the highest line above.' : 'Nothing is waiting on you in the records.';
    return out(key === 'this_week' ? `${text} ${first}` : text, rows,
      [`Score is a transparent count: ${Object.entries(WEIGHTS).map(([k2, w]) => `${w} per ${k2.replace(/_/g, ' ')}`).join(', ')}.`,
        'It measures what is waiting or broken in the records. It is not a judgement about which business matters most.']);
  }
  if (key === 'experiments_customers') {
    const rows = all(ctx.db, `SELECT e.id, e.hypothesis, e.venture_id, v.name vname, COUNT(c.id) customers FROM experiments e JOIN ventures v ON v.id=e.venture_id LEFT JOIN customers c ON c.source_experiment_id=e.id WHERE e.venture_id IN (${ventureIds.map(() => '?').join(',') || "''"}) GROUP BY e.id ORDER BY customers DESC`, ...ventureIds)
      .map((r) => ({ experiment: link('experiment', r.id, r.hypothesis), venture: link('venture', r.venture_id, r.vname), customers_attributed: r.customers }));
    const hit = rows.filter((r) => r.customers_attributed > 0);
    return out(hit.length ? `${hit.length} experiment(s) have attributed customers; top: "${hit[0].experiment.label}" (${hit[0].customers_attributed}).` : rows.length ? 'No experiment has an attributed customer.' : 'No experiments recorded.', rows);
  }
  if (key === 'biggest_risks') {
    const rows = all(ctx.db, `SELECT r.*, v.name vname FROM risks r LEFT JOIN ventures v ON v.id=r.venture_id WHERE r.status<>'closed' AND (r.venture_id IS NULL OR r.venture_id IN (${ventureIds.map(() => '?').join(',') || "''"})) ORDER BY CASE r.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 10`, ...ventureIds)
      .map((r) => ({ risk: link('risk', r.id, r.title), venture: r.venture_id ? link('venture', r.venture_id, r.vname) : null, severity: r.severity, needs_professional_review: !!r.needs_professional_review }));
    return out(rows.length ? `${rows.length} open risks; most severe: "${rows[0].risk.label}" (${rows[0].severity}).` : 'No open risks are registered. That is not evidence of no risk.', rows);
  }
  if (key === 'decisions_due') {
    // A venture nobody has revisited is being continued by default rather than
    // by choice, which is the failure mode a studio drifts into. This counts
    // days, nothing more: it does not say which of them should be stopped.
    const rows = ventureIds
      .map((vid) => get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid))
      .filter((v) => v && v.status !== 'archived')
      .map((v) => {
        const last = get(ctx.db, 'SELECT decision, decided_at FROM venture_decisions WHERE venture_id=? ORDER BY decided_at DESC LIMIT 1', v.id);
        const since = last?.decided_at ?? v.created_at;
        const days = Math.floor((ctx.now().getTime() - new Date(since).getTime()) / 864e5);
        const g = gateFor(ctx, v.id);
        return {
          venture: { type: 'venture', id: v.id, label: v.name },
          stage: v.stage,
          days_since_decision: days,
          last_decision: last?.decision ?? null,
          criteria_met: g.criteria.length ? `${g.met_count} of ${g.criteria.length}` : null,
          overdue_criteria: g.unmet.filter((c) => c.overdue).length,
        };
      })
      .filter((r) => r.days_since_decision >= 90 || r.overdue_criteria > 0)
      .sort((a, b) => b.days_since_decision - a.days_since_decision);

    const caveats = [
      'Counted from the last recorded decision, or from when the venture was created if there has never been one.',
      'This says nothing about whether any of these ventures is working. It says nobody has looked.',
    ];
    if (!rows.length) return out('Every live venture has been decided on in the last 90 days with no criteria past their date.', [], caveats);
    return out(`${rows.length} venture(s) need a decision: none recorded in 90 days, or a criterion is past its date.`, rows, caveats);
  }

  if (key === 'shared_capabilities') {
    const s = sharedCapabilities(ctx, ventureIds);
    if (!s.compared) return out('No supplier records exist yet, so nothing can be compared.', [], s.notes);
    if (!s.rows.length) return out(`No supplier appears in more than one venture, across ${s.compared} record(s).`, [], s.notes);
    const money = Object.entries(s.totals_by_currency).map(([c, v]) => fmt(v, c)).join(' + ');
    const rows = s.rows.map((r) => ({
      supplier: r.supplier,
      category: r.category,
      ventures: r.ventures.join(', '),
      venture_count: r.venture_count,
      ...Object.fromEntries(Object.entries(r.recorded_monthly_by_currency).map(([c, v]) => [`monthly_${c.toLowerCase()}_cents`, v])),
      no_monthly_figure: r.records_without_a_monthly_figure,
    }));
    return out(`${s.rows.length} supplier(s) are paid for by more than one venture${money ? `, ${money} a month recorded against them` : ''}.`, rows, s.notes);
  }
  return null;
}
