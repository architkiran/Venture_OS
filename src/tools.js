import { z } from 'zod';
import { all, get, run, id, json } from './db.js';
import { audit } from './audit.js';
import { advanceFromSystem } from './gates.js';
import { summarize } from './finance.js';
import { generateWeekly, generatePortfolioBriefing, addDays, dayOf } from './reports.js';
import { createTask, ApprovalContext } from './tasks.js';
import { BriefSchema, adapterFor, JOB_STATUSES } from './aicompany.js';
import { addRequirement, createRoadmapItem, releaseFromAiCompany, RequirementInput, RoadmapInput } from './product.js';
import { noteDeal } from './sales.js';
import { runChecks } from './checks.js';
import { growthReview } from './growth.js';
import { openIncident, IncidentInput } from './incidents.js';
import { addSource, SourceInput } from './knowledge.js';
import { createCampaign, CHANNELS } from './marketing.js';
import { draftReply } from './support.js';

export class ToolUnavailable extends Error { retryable = false; }
export class ToolInputError extends Error { retryable = false; }

const tool = (def) => def;

export const TOOLS = {
  'venture.read_summary': tool({
    impact: 'read', scope: 'venture', input: z.object({}),
    describe: () => 'Read venture summary',
    run(ctx, { task }) {
      const to = dayOf(ctx.iso());
      const f = summarize(ctx, task.venture_id, { from: addDays(to, -29), to });
      const counts = all(ctx.db, 'SELECT status, COUNT(*) n FROM tasks WHERE venture_id=? GROUP BY status', task.venture_id);
      return { finance_30d: f.metrics.map((m) => ({ key: m.key, value: m.value, unavailable_reason: m.unavailable_reason })), tasks_by_status: counts, contains_demo_data: f.contains_demo_data };
    },
  }),
  'finance.summarize': tool({
    impact: 'read', scope: 'venture', input: z.object({ days: z.number().int().min(1).max(366).default(30) }),
    describe: (i) => `Summarise finances for ${i.days ?? 30} days`,
    run(ctx, { task }, input) {
      const to = dayOf(ctx.iso());
      return summarize(ctx, task.venture_id, { from: addDays(to, -(input.days - 1)), to });
    },
  }),
  'report.weekly_generate': tool({
    impact: 'internal_write', scope: 'venture', input: z.object({ end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
    describe: () => 'Generate weekly venture report',
    run(ctx, { task, actor }, input) { return { report_id: generateWeekly(ctx, actor, task.venture_id, input.end_date) }; },
  }),
  'portfolio.growth_review': tool({
    impact: 'read', scope: 'portfolio', input: z.object({ days: z.number().int().min(7).max(366).default(90) }),
    describe: (i) => `Compare acquisition channels across ventures over ${i.days ?? 90} days`,
    run(ctx, _c, i) { return growthReview(ctx, all(ctx.db, `SELECT id FROM ventures WHERE status<>'archived'`).map((v) => v.id), { days: i.days }); },
  }),
  'portfolio.briefing': tool({
    impact: 'internal_write', scope: 'portfolio', input: z.object({ end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
    describe: () => 'Generate portfolio briefing',
    run(ctx, { actor }, input) {
      const ids = all(ctx.db, `SELECT id FROM ventures WHERE status<>'archived'`).map((r) => r.id);
      return { report_id: generatePortfolioBriefing(ctx, actor, ids, input.end_date) };
    },
  }),
  'task.create': tool({
    impact: 'internal_write', scope: 'venture',
    input: z.object({ title: z.string().min(1), description: z.string().default(''), agent_id: z.string().nullable().default(null), tool_name: z.string().nullable().default(null), tool_input: z.record(z.any()).default({}), priority: z.number().int().min(1).max(5).default(3), approval: ApprovalContext.partial().optional() }),
    describe: (i) => `Create subtask "${i.title}"`,
    run(ctx, { task, actor }, input) {
      const child = createTask(ctx, actor, { ...input, venture_id: task.venture_id, parent_task_id: task.id });
      return { task_id: child.id, status: child.status };
    },
  }),
  'document.draft': tool({
    impact: 'draft', scope: 'venture', input: z.object({ title: z.string().min(1), kind: z.string().min(1), body: z.string().min(1) }),
    describe: (i) => `Draft document "${i.title}"`,
    run(ctx, { task, actor }, input) {
      const did = id();
      run(ctx.db, 'INSERT INTO documents (id,venture_id,title,kind,body,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)', did, task.venture_id, input.title, input.kind, input.body, 'draft', actor.id, ctx.iso());
      audit(ctx, { actor, venture_id: task.venture_id, action: 'document.drafted', entity_type: 'document', entity_id: did });
      return { document_id: did, status: 'draft' };
    },
  }),
  'research.add_evidence': tool({
    impact: 'draft', scope: 'venture',
    input: z.object({ claim: z.string().min(3), kind: z.enum(['primary', 'secondary', 'vendor_claim', 'assumption', 'hypothesis']), source_url: z.string().url().optional(), source_note: z.string().optional(), observed_on: z.string().optional(), confidence: z.enum(['low', 'medium', 'high']) })
      .superRefine((v, c) => {
        const needsSource = ['primary', 'secondary', 'vendor_claim'].includes(v.kind);
        if (needsSource && !v.source_url && !v.source_note) c.addIssue({ code: 'custom', message: `${v.kind} evidence needs source_url or source_note` });
        if (needsSource && !v.observed_on) c.addIssue({ code: 'custom', message: `${v.kind} evidence needs observed_on` });
        if (v.kind === 'vendor_claim' && v.confidence === 'high') c.addIssue({ code: 'custom', message: 'vendor claims cannot be high confidence' });
      }),
    describe: (i) => `Record ${i.kind} evidence`,
    run(ctx, { task, actor }, i) {
      const eid = id();
      run(ctx.db, 'INSERT INTO evidence (id,venture_id,claim,kind,source_url,source_note,observed_on,confidence,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', eid, task.venture_id, i.claim, i.kind, i.source_url ?? null, i.source_note ?? null, i.observed_on ?? null, i.confidence, actor.id, ctx.iso());
      audit(ctx, { actor, venture_id: task.venture_id, action: 'evidence.recorded', entity_type: 'evidence', entity_id: eid, detail: { kind: i.kind, confidence: i.confidence } });
      return { evidence_id: eid };
    },
  }),
  'risk.register': tool({
    impact: 'draft', scope: 'venture', input: z.object({ title: z.string().min(3), category: z.string().min(2), severity: z.enum(['low', 'medium', 'high', 'critical']), needs_professional_review: z.boolean().default(false), notes: z.string().optional() }),
    describe: (i) => `Register risk "${i.title}"`,
    run(ctx, { task, actor }, i) {
      const rid = id();
      run(ctx.db, 'INSERT INTO risks (id,venture_id,title,category,severity,needs_professional_review,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)', rid, task.venture_id, i.title, i.category, i.severity, i.needs_professional_review ? 1 : 0, i.notes ?? null, actor.id, ctx.iso());
      audit(ctx, { actor, venture_id: task.venture_id, action: 'risk.registered', entity_type: 'risk', entity_id: rid, detail: { severity: i.severity } });
      return { risk_id: rid };
    },
  }),
  'venture.strategy_change': tool({
    impact: 'high', scope: 'venture', reversible: true, input: z.object({ primary_objective: z.string().min(3).optional(), description: z.string().min(3).optional() }).refine((v) => v.primary_objective || v.description, 'Provide a change'),
    describe: (i) => `Change venture strategy${i.primary_objective ? `: objective -> "${i.primary_objective}"` : ''}`,
    run(ctx, { task, actor }, i) {
      const before = get(ctx.db, 'SELECT primary_objective, description FROM ventures WHERE id=?', task.venture_id);
      run(ctx.db, 'UPDATE ventures SET primary_objective=COALESCE(?,primary_objective), description=COALESCE(?,description), updated_at=? WHERE id=?', i.primary_objective ?? null, i.description ?? null, ctx.iso(), task.venture_id);
      audit(ctx, { actor, venture_id: task.venture_id, action: 'venture.strategy_changed', entity_type: 'venture', entity_id: task.venture_id, detail: { before, after: i } });
      return { changed: Object.keys(i), previous: before };
    },
  }),
  'product.propose_requirement': tool({
    impact: 'draft', scope: 'venture', input: RequirementInput,
    describe: (i) => `Propose requirement "${i.title}"`,
    run(ctx, { task, actor }, i) { return addRequirement(ctx, actor, task.venture_id, i, 'agent'); },
  }),
  'product.plan_roadmap_item': tool({
    impact: 'internal_write', scope: 'venture', input: RoadmapInput,
    describe: (i) => `Plan roadmap item "${i.title}" (${i.horizon})`,
    run(ctx, { task, actor }, i) { return createRoadmapItem(ctx, actor, task.venture_id, i); },
  }),
  'crm.log_deal_event': tool({
    impact: 'internal_write', scope: 'venture', input: z.object({ deal_id: z.string().min(1), kind: z.enum(['note', 'meeting', 'proposal_sent']).default('note'), note: z.string().min(2).max(2000) }),
    describe: (i) => `Log ${i.kind} on a deal`,
    run(ctx, { task, actor }, i) { return noteDeal(ctx, actor, task.venture_id, i.deal_id, i); },
  }),
  'support.draft_reply': tool({
    impact: 'draft', scope: 'venture', input: z.object({ ticket_id: z.string().min(1), body: z.string().min(2).max(8000) }),
    describe: () => 'Draft a reply to a support ticket',
    run(ctx, { task, actor }, i) { return draftReply(ctx, actor, task.venture_id, i.ticket_id, { body: i.body }); },
  }),
  'marketing.draft_campaign': tool({
    impact: 'draft', scope: 'venture',
    input: z.object({ name: z.string().min(3).max(140), objective: z.string().max(1000).default(''), channel: z.enum(CHANNELS), currency: z.string().regex(/^[A-Z]{3}$/), budget_cents: z.number().int().min(0).default(0) }),
    describe: (i) => `Draft campaign "${i.name}" on ${i.channel}`,
    run(ctx, { task, actor }, i) { return { ...createCampaign(ctx, actor, task.venture_id, i, 'planned'), note: 'Created as planned. Nothing is published and no money is spent until a person starts it.' }; },
  }),
  'checks.run': tool({
    impact: 'read', scope: 'venture', input: z.object({}),
    describe: () => 'Check the venture records for contradictions',
    run(ctx, { task }) {
      const r = runChecks(ctx, [task.venture_id], { includePortfolio: false });
      return { ...r, results: r.results.filter((x) => !x.passed), passed_checks: r.results.filter((x) => x.passed).map((x) => x.key) };
    },
  }),
  'engineering.open_incident': tool({
    impact: 'internal_write', scope: 'venture', input: IncidentInput,
    describe: (i) => `Open ${i.severity} incident "${i.title}"`,
    run(ctx, { task, actor }, i) { return openIncident(ctx, actor, task.venture_id, i); },
  }),
  'research.add_source': tool({
    impact: 'draft', scope: 'venture', input: SourceInput,
    describe: (i) => `Record source "${i.title}" (${i.kind})`,
    run(ctx, { task, actor }, i) { return addSource(ctx, actor, task.venture_id, i); },
  }),
  'outreach.send_email': tool({
    impact: 'external', scope: 'venture', reversible: false, input: z.object({ to: z.array(z.string().email()).min(1).max(50), subject: z.string().min(1), body: z.string().min(1) }),
    describe: (i) => `Send email "${i.subject}" to ${i.to.length} recipient(s)`,
    run() { throw new ToolUnavailable('Email delivery is not implemented. No email was sent.'); },
  }),
  'aicompany.submit_brief': tool({
    amountOf: (i) => i.budget_cents ?? null,
    impact: 'external', scope: 'venture', reversible: false, input: z.object({ brief: BriefSchema, budget_cents: z.number().int().min(0).optional() }),
    describe: () => 'Submit build brief to the AI Company',
    async run(ctx, { task, actor }, i) {
      const adapter = adapterFor(ctx, get(ctx.db, `SELECT * FROM integrations WHERE kind='ai_company'`));
      if (!adapter) throw new ToolUnavailable('AI Company integration is not configured. Set it to mock or http in Integrations.');
      const { externalId } = await adapter.submitBrief({ ventureId: task.venture_id, brief: i.brief });
      const jid = id();
      const appr = get(ctx.db, 'SELECT id FROM approvals WHERE task_id=? AND status=\'approved\'', task.id);
      run(ctx.db, 'INSERT INTO ai_company_jobs (id,venture_id,approval_id,task_id,external_id,adapter,brief_json,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)', jid, task.venture_id, appr?.id ?? null, task.id, externalId, adapter.name, json(i.brief), 'accepted', ctx.iso());
      advanceFromSystem(ctx, task.venture_id, 'build_handoff', 'A build brief was submitted to the AI Company engine.', { job_id: jid, external_id: externalId });
      run(ctx.db, `UPDATE ventures SET status='building', updated_at=? WHERE id=?`, ctx.iso(), task.venture_id);
      audit(ctx, { actor, venture_id: task.venture_id, action: 'aicompany.submitted', entity_type: 'ai_company_job', entity_id: jid, detail: { adapter: adapter.name, external_id: externalId } });
      return { job_id: jid, external_id: externalId, adapter: adapter.name };
    },
  }),
  'aicompany.poll': tool({
    impact: 'internal_write', scope: 'venture', input: z.object({}),
    describe: () => 'Poll AI Company build status',
    async run(ctx, { task, actor }) {
      const adapter = adapterFor(ctx, get(ctx.db, `SELECT * FROM integrations WHERE kind='ai_company'`));
      if (!adapter) throw new ToolUnavailable('AI Company integration is not configured.');
      const jobs = all(ctx.db, `SELECT * FROM ai_company_jobs WHERE venture_id=? AND status NOT IN ('deployed','failed')`, task.venture_id);
      const updated = [];
      for (const j of jobs) {
        const r = await adapter.getStatus(j.external_id, j.poll_count);
        if (!JOB_STATUSES.includes(r.status)) throw new Error(`Unknown AI Company status "${r.status}"`);
        run(ctx.db, 'UPDATE ai_company_jobs SET status=?, handover_json=?, poll_count=poll_count+1, last_polled_at=? WHERE id=?', r.status, r.handover ? json(r.handover) : null, ctx.iso(), j.id);
        let release = null;
        if (r.status === 'deployed') {
          advanceFromSystem(ctx, task.venture_id, 'launch_readiness', 'The AI Company engine reported the build deployed.', { job_id: j.id, external_id: j.external_id });
          run(ctx.db, `UPDATE ventures SET status='launch', updated_at=? WHERE id=?`, ctx.iso(), task.venture_id);
          release = releaseFromAiCompany(ctx, actor, j, r.handover ?? null);
        }
        audit(ctx, { actor, venture_id: task.venture_id, action: 'aicompany.status', entity_type: 'ai_company_job', entity_id: j.id, detail: { status: r.status } });
        updated.push({ job_id: j.id, status: r.status, release });
      }
      return { polled: updated.length, jobs: updated };
    },
  }),
};

for (const [name, t] of Object.entries(TOOLS)) t.name = name;
export const TOOL_CATALOG = Object.values(TOOLS).map((t) => ({ name: t.name, impact: t.impact, scope: t.scope }));
