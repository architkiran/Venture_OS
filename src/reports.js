import { all, get, run, id, json, parse } from './db.js';
import { audit } from './audit.js';
import { notFound } from './context.js';
import { summarize, customerCounts } from './finance.js';

const addDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
export const dayOf = (iso) => iso.slice(0, 10);
const money = (map) => Object.entries(map ?? {}).map(([c, v]) => `${(v / 100).toFixed(2)} ${c}`).join(', ') || 'none recorded';
const metric = (s, k) => s.metrics.find((m) => m.key === k);

/** Weekly review for one venture, built only from stored records. Every section names its sources and says when it has no data. */
export function buildWeeklyData(ctx, ventureId, endDate) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw notFound('Venture not found');
  const start = addDays(endDate, -6);
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -6);
  const lo = start + 'T00:00:00.000Z';
  const hi = endDate + 'T23:59:59.999Z';
  const cur = summarize(ctx, ventureId, { from: start, to: endDate });
  const prev = summarize(ctx, ventureId, { from: prevStart, to: prevEnd });
  const completed = all(ctx.db, `SELECT id,title FROM tasks WHERE venture_id=? AND status='completed' AND finished_at BETWEEN ? AND ?`, ventureId, lo, hi);
  const failed = all(ctx.db, `SELECT id,title,error FROM tasks WHERE venture_id=? AND status='failed' AND finished_at BETWEEN ? AND ?`, ventureId, lo, hi);
  const approvalsDecided = all(ctx.db, `SELECT id,action_summary,status FROM approvals WHERE venture_id=? AND decided_at BETWEEN ? AND ?`, ventureId, lo, hi);
  const pending = all(ctx.db, `SELECT id,action_summary FROM approvals WHERE venture_id=? AND status='pending'`, ventureId);
  const changes = all(ctx.db, `SELECT action, COUNT(*) n FROM audit_events WHERE venture_id=? AND at BETWEEN ? AND ? GROUP BY action ORDER BY n DESC`, ventureId, lo, hi);
  const evidence = all(ctx.db, `SELECT id,claim,kind,confidence FROM evidence WHERE venture_id=? AND created_at BETWEEN ? AND ?`, ventureId, lo, hi);
  const risks = all(ctx.db, `SELECT id,title,severity,needs_professional_review FROM risks WHERE venture_id=? AND status<>'closed' ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`, ventureId);
  const krs = all(ctx.db, `SELECT title,baseline,target,current,unit,deadline FROM key_results WHERE venture_id=?`, ventureId);
  const next = all(ctx.db, `SELECT id,title,priority,due_at FROM tasks WHERE venture_id=? AND status IN ('queued','planned','awaiting_approval') ORDER BY priority, created_at LIMIT 5`, ventureId);
  const cust = customerCounts(ctx, ventureId, start, endDate);
  const shipped = all(ctx.db, `SELECT title FROM roadmap_items WHERE venture_id=? AND status='shipped' AND updated_at BETWEEN ? AND ?`, ventureId, lo, hi);
  const releases = all(ctx.db, `SELECT version,title FROM releases WHERE venture_id=? AND status='released' AND released_at BETWEEN ? AND ?`, ventureId, lo, hi);
  const dealsWon = all(ctx.db, `SELECT title,amount_cents,currency FROM deals WHERE venture_id=? AND status='won' AND closed_on BETWEEN ? AND ?`, ventureId, start, endDate);
  const dealsLost = all(ctx.db, `SELECT title,lost_reason FROM deals WHERE venture_id=? AND status='lost' AND closed_on BETWEEN ? AND ?`, ventureId, start, endDate);
  const openDeals = all(ctx.db, `SELECT amount_cents,currency FROM deals WHERE venture_id=? AND status='open'`, ventureId);
  const openPipeline = openDeals.reduce((m, d) => { m[d.currency] = (m[d.currency] ?? 0) + d.amount_cents; return m; }, {});
  const ticketsNew = get(ctx.db, `SELECT COUNT(*) n FROM tickets WHERE venture_id=? AND created_at BETWEEN ? AND ?`, ventureId, lo, hi).n;
  const ticketsResolved = get(ctx.db, `SELECT COUNT(*) n FROM tickets WHERE venture_id=? AND resolved_at BETWEEN ? AND ?`, ventureId, lo, hi).n;
  const ticketsWaiting = all(ctx.db, `SELECT id,subject FROM tickets WHERE venture_id=? AND first_response_at IS NULL AND status NOT IN ('resolved','closed')`, ventureId);
  const unsentDrafts = get(ctx.db, `SELECT COUNT(*) n FROM ticket_messages WHERE venture_id=? AND is_draft=1`, ventureId).n;
  return {
    venture: { id: v.id, name: v.name, stage: v.stage, status: v.status }, period: { start, end: endDate }, prior_period: { start: prevStart, end: prevEnd },
    contains_demo_data: cur.contains_demo_data,
    sections: {
      what_changed: { source: 'audit_events', items: changes, note: changes.length ? null : 'No recorded activity in this period.' },
      outcomes: {
        source: 'revenue_records, expense_records, subscriptions, customers (actual records only)',
        revenue: metric(cur, 'revenue').value, revenue_prior: metric(prev, 'revenue').value, expenses: metric(cur, 'expenses').value,
        net_operating_result: metric(cur, 'net_operating_result').value, mrr: metric(cur, 'mrr').value, customers: cust,
        note: cur.record_counts.revenue + cur.record_counts.expenses === 0 ? 'No actual financial records in this period.' : null,
      },
      pipeline: { source: 'deals (amounts typed by people, not revenue)', won: dealsWon, lost: dealsLost, open_value: openPipeline, note: dealsWon.length + dealsLost.length + openDeals.length ? null : 'No deals recorded.' },
      support: { source: 'tickets, ticket_messages', created: ticketsNew, resolved: ticketsResolved, awaiting_first_reply: ticketsWaiting, unsent_drafts: unsentDrafts, note: ticketsNew + ticketsResolved + ticketsWaiting.length ? null : 'No support activity.' },
      working: { source: 'tasks, key_results, roadmap_items, releases', shipped, releases, completed_tasks: completed, key_results: krs.map((k) => ({ ...k, progress_pct: k.target === k.baseline ? null : +(((k.current - k.baseline) / (k.target - k.baseline)) * 100).toFixed(0) })).filter((k) => k.progress_pct !== null && k.progress_pct > 0) },
      not_working: { source: 'tasks, approvals', failed_tasks: failed, rejected_approvals: approvalsDecided.filter((a) => a.status === 'rejected') },
      customer_evidence: { source: 'evidence', items: evidence, note: evidence.length ? null : 'No new customer evidence was recorded this period.' },
      risks: { source: 'risks (open)', items: risks, note: risks.length ? null : 'No open risks are registered. That is not evidence of no risk.' },
      decisions_required: { source: 'approvals (pending)', items: pending },
      next_priorities: { source: 'tasks (queued or planned)', items: next, note: next.length ? null : 'No open tasks.' },
    },
  };
}

export function renderWeeklyMarkdown(d) {
  const s = d.sections;
  const list = (items, f) => (items.length ? items.map((i) => `- ${f(i)}`).join('\n') : '_None._');
  return [
    `# Weekly review: ${d.venture.name}`,
    `Period ${d.period.start} to ${d.period.end}. Stage ${d.venture.stage}, status ${d.venture.status}.${d.contains_demo_data ? ' **Contains demo data.**' : ''}`,
    `## 1. What changed this week?\n${s.what_changed.note ?? list(s.what_changed.items, (i) => `${i.action}: ${i.n}`)}`,
    `## 2. What measurable outcomes occurred?\n${s.outcomes.note ?? ''}\n- Revenue (actual): ${money(s.outcomes.revenue)}; prior week ${money(s.outcomes.revenue_prior)}\n- Expenses (actual): ${money(s.outcomes.expenses)}\n- Net operating result: ${money(s.outcomes.net_operating_result)}\n- MRR at period end: ${money(s.outcomes.mrr)}\n- Active customers: ${s.outcomes.customers.active}; added this week: ${s.outcomes.customers.added_in_period}
- Deals won: ${s.pipeline.won.length} (${money(s.pipeline.won.reduce((m, d) => ({ ...m, [d.currency]: (m[d.currency] ?? 0) + d.amount_cents }), {}))} entered, not revenue); lost: ${s.pipeline.lost.length}
- Open pipeline at period end: ${money(s.pipeline.open_value)}
- Tickets opened: ${s.support.created}; resolved: ${s.support.resolved}; awaiting a first reply: ${s.support.awaiting_first_reply.length}${s.support.unsent_drafts ? `; unsent agent drafts: ${s.support.unsent_drafts}` : ''}`,
    `## 3. What is working?\n${list(s.working.completed_tasks, (t) => `Completed: ${t.title}`)}\n${list(s.working.shipped, (x) => `Shipped: ${x.title}`)}\n${list(s.working.releases, (r) => `Released: ${r.version} ${r.title}`)}\n${list(s.working.key_results, (k) => `KR "${k.title}": ${k.progress_pct}% of the way from baseline to target`)}`,
    `## 4. What is not working?\n${list(s.not_working.failed_tasks, (t) => `Failed: ${t.title} (${t.error ?? 'no error recorded'})`)}\n${list(s.not_working.rejected_approvals, (a) => `Rejected: ${a.action_summary}`)}\n${list(s.support.awaiting_first_reply, (t) => `No reply yet: ${t.subject}`)}\n${list(s.pipeline.lost, (d) => `Lost: ${d.title} (${d.lost_reason})`)}`,
    `## 5. What customer evidence was collected?\n${s.customer_evidence.note ?? list(s.customer_evidence.items, (e) => `[${e.kind}, ${e.confidence}] ${e.claim}`)}`,
    `## 6. What are the largest risks?\n${s.risks.note ?? list(s.risks.items, (r) => `[${r.severity}] ${r.title}${r.needs_professional_review ? ' (needs professional review)' : ''}`)}`,
    `## 7. What decisions are required?\n${list(s.decisions_required.items, (a) => a.action_summary)}`,
    `## 8. Next week's priorities\n${s.next_priorities.note ?? list(s.next_priorities.items, (t) => `P${t.priority} ${t.title}`)}`,
  ].join('\n\n');
}

export function generateWeekly(ctx, actor, ventureId, endDate = dayOf(ctx.iso())) {
  const data = buildWeeklyData(ctx, ventureId, endDate);
  const rid = id();
  run(ctx.db, 'INSERT INTO reports (id,venture_id,kind,period_start,period_end,data_json,markdown,generated_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    rid, ventureId, 'weekly', data.period.start, data.period.end, json(data), renderWeeklyMarkdown(data), actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'report.generated', entity_type: 'report', entity_id: rid, detail: { kind: 'weekly', period: data.period } });
  return rid;
}

export function generatePortfolioBriefing(ctx, actor, ventureIds, endDate = dayOf(ctx.iso())) {
  const parts = ventureIds.map((vid) => buildWeeklyData(ctx, vid, endDate));
  const md = [
    `# Portfolio briefing`, `Week ending ${endDate}. ${parts.length} ventures.`,
    ...parts.map((d) => `## ${d.venture.name}\n- Decisions required: ${d.sections.decisions_required.items.length}\n- Failed tasks: ${d.sections.not_working.failed_tasks.length}\n- Open risks: ${d.sections.risks.items.length}\n- Revenue (actual): ${money(d.sections.outcomes.revenue)}${d.contains_demo_data ? ' (demo data)' : ''}`),
  ].join('\n\n');
  const rid = id();
  run(ctx.db, 'INSERT INTO reports (id,venture_id,kind,period_start,period_end,data_json,markdown,generated_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    rid, null, 'portfolio_briefing', addDays(endDate, -6), endDate, json({ ventures: parts.map((p) => p.venture.id) }), md, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, action: 'report.generated', entity_type: 'report', entity_id: rid, detail: { kind: 'portfolio_briefing', ventures: parts.length } });
  return rid;
}

export const reportView = (r) => ({ ...r, data: parse(r.data_json, {}), data_json: undefined });
export { addDays };
