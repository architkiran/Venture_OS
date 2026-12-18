import { all, get } from './db.js';
import { summarize } from './finance.js';
import { addDays, dayOf } from './reports.js';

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
    const rows = ventures.map((v) => {
      const pending = get(ctx.db, `SELECT COUNT(*) n FROM approvals WHERE venture_id=? AND status='pending'`, v.id).n;
      const failed = get(ctx.db, `SELECT COUNT(*) n FROM tasks WHERE venture_id=? AND status='failed'`, v.id).n;
      const crit = get(ctx.db, `SELECT COUNT(*) n FROM risks WHERE venture_id=? AND status<>'closed' AND severity IN ('high','critical')`, v.id).n;
      const last = get(ctx.db, 'SELECT MAX(at) m FROM audit_events WHERE venture_id=?', v.id).m;
      const staleDays = last ? Math.floor((ctx.now().getTime() - new Date(last).getTime()) / 864e5) : null;
      const score = pending * 3 + failed * 2 + crit * 3 + (staleDays !== null && staleDays > 14 ? 2 : 0);
      return { venture: link('venture', v.id, v.name), pending_approvals: pending, failed_tasks: failed, high_or_critical_risks: crit, days_since_last_activity: staleDays, attention_score: score };
    }).sort((a, b) => b.attention_score - a.attention_score);
    const top = rows.filter((r) => r.attention_score > 0);
    const text = top.length ? `${top[0].venture.label} needs attention first (score ${top[0].attention_score}: ${top[0].pending_approvals} approvals, ${top[0].failed_tasks} failed tasks, ${top[0].high_or_critical_risks} high or critical risks).` : 'Nothing is flagged. That only covers approvals, failed tasks, risks and inactivity.';
    return out(key === 'this_week' ? `${text} Clear pending approvals before anything else.` : text, rows, ['Score is a transparent count: 3 per pending approval, 2 per failed task, 3 per high or critical risk, 2 for 14+ days of inactivity.']);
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
  if (key === 'shared_capabilities') {
    return out('Not answerable from current data. The system does not yet track which capabilities are duplicated across ventures.', [], ['Needs per-venture tool and vendor inventories (planned).']);
  }
  return null;
}
