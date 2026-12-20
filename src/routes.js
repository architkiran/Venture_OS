import express from 'express';
import { ZodError, z } from 'zod';
import { all, get, run, id, parse, json } from './db.js';
import { audit, listAudit, verifyChain } from './audit.js';
import { HttpError, bad, conflict, forbidden, notFound, userActor } from './context.js';
import { authenticate, login, logout, requireCap, requireFounder, can, isFounder, visibleVentureIds, ventureRole, createUser, addMember, VENTURE_ROLES } from './auth.js';
import { createVenture, intakeVenture, updateVenture, createAgent, updateAgent, agentView } from './ventures.js';
import { createTask, cancelTask, retryTask, reassignTask, completeManualTask, taskView, getTask } from './tasks.js';
import { decide, listApprovals, approvalView } from './approvals.js';
import { createPolicy, revokePolicy, listPolicies, agentPolicySummary } from './policies.js';
import { tick } from './runtime.js';
import { addRevenue, addExpense, importCsv, summarize, customerCounts, setFxRate, monthlyEquivalent, convert } from './finance.js';
import { generateWeekly, generatePortfolioBriefing, reportView, addDays, dayOf } from './reports.js';
import { answer, QUESTIONS } from './intelligence.js';
import { runChecks } from './checks.js';
import { growthReview } from './growth.js';
import { createVendor, updateVendor, listVendors, vendorView } from './vendors.js';
import { createCriterion, judgeCriterion, deleteCriterion, criteriaFor, gateFor, decide as decideVenture, decisionsFor, MEASURES } from './gates.js';
import { allocate, removeAllocation, capitalFor, capitalAcross } from './capital.js';
import { incidentsOverview, openIncident, addIncidentUpdate, setIncidentStatus, SEVERITIES } from './incidents.js';
import { knowledgeOverview, addSource, citeSource } from './knowledge.js';
import { demoDataSummary, removeDemoData } from './demo.js';
import { buildExport, financeCsv } from './export.js';
import { storeFile, readFile, deleteFile, listFiles, maxBytes } from './files.js';
import { newCsrfToken, csrfMatches, setRetention, retentionStatus, applyRetention, RetentionInput, writeBackup, backupStatus, metrics } from './ops.js';
import { marketingOverview, createCampaign, setCampaignStatus, addResult, attributeContact, CHANNELS, METRICS } from './marketing.js';
import { pipeline, addContact, createDeal, moveDeal, noteDeal, closeDeal, STAGES as DEAL_STAGES, CONSENT_BASES } from './sales.js';
import { supportOverview, createTicket, addMessage, draftReply, markSentByHand, setTicketStatus } from './support.js';
import { workflowsOverview, createWorkflow, updateWorkflow, startRun, runView } from './workflows.js';
import { productOverview, createProduct, setProductStatus, addRequirement, setRequirementStatus, createRoadmapItem, setRoadmapStatus, createRelease, setReleaseStatus, recordDeployment } from './product.js';
import { INTEGRATION_KINDS } from './app.js';
import { TOOL_CATALOG } from './tools.js';
import { AUTONOMY, STAGES, STATUSES, VENTURE_AGENT_ROLES, PORTFOLIO_AGENT_ROLES } from './domain.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((v) => { if (v !== undefined && !res.headersSent) res.json(v); }).catch(next);

function parseCookies(h = '') { return Object.fromEntries(h.split(';').map((c) => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))])); }

export function buildRouter(ctx) {
  const r = express.Router();
  const logins = new Map();

  r.post('/auth/login', wrap((req, res) => {
    const key = req.ip;
    const now = Date.now();
    const hits = (logins.get(key) ?? []).filter((t) => now - t < 60_000);
    if (hits.length >= 10) throw new HttpError(429, 'Too many login attempts');
    hits.push(now); logins.set(key, hits);
    const out = login(ctx, req.body?.token);
    if (!out) throw new HttpError(401, 'Invalid token');
    const secure = ctx.env.NODE_ENV === 'production' ? '; Secure' : '';
    const csrf = newCsrfToken();
    // The session cookie is HttpOnly so script cannot read it. The CSRF cookie deliberately is not,
    // because the page has to read it to echo it back in a header a cross-site page cannot set.
    res.setHeader('Set-Cookie', [
      `vos_sid=${encodeURIComponent(out.sid)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}`,
      `vos_csrf=${csrf}; SameSite=Strict; Path=/; Max-Age=43200${secure}`,
    ]);
    return { user: out.user, csrf_token: csrf };
  }));
  r.post('/auth/logout', wrap((req, res) => {
    const sid = parseCookies(req.headers.cookie).vos_sid;
    if (sid) logout(ctx, sid);
    res.setHeader('Set-Cookie', ['vos_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0', 'vos_csrf=; SameSite=Strict; Path=/; Max-Age=0']);
    return { ok: true };
  }));
  r.get('/health', (req, res) => {
    try { get(ctx.db, 'SELECT 1'); res.json({ ok: true, audit_chain: verifyChain(ctx).ok, time: ctx.iso() }); } catch { res.status(503).json({ ok: false }); }
  });

  r.use((req, res, next) => {
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null;
    const cookies = parseCookies(req.headers.cookie);
    const user = authenticate(ctx, { sid: cookies.vos_sid, bearer });
    if (!user) return next(new HttpError(401, 'Authentication required'));
    // A bearer token is exempt: a cross-site page cannot set an Authorization header without consent.
    // A cookie-authenticated write must echo the CSRF token, which only this origin can read.
    if (!bearer && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !csrfMatches(cookies.vos_csrf, req.get('x-csrf-token'))) {
      return next(new HttpError(403, 'Missing or invalid CSRF token. Sign in again if this keeps happening.'));
    }
    req.user = user;
    req.actor = userActor(user);
    next();
  });

  const vis = (req) => visibleVentureIds(ctx, req.user);
  const venture = (req, cap = 'view') => {
    const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', req.params.vid);
    if (!v || !ventureRole(ctx, req.user, v.id)) throw notFound('Venture not found');
    requireCap(ctx, req.user, v.id, cap);
    return v;
  };
  const taskFor = (req) => {
    const t = getTask(ctx, req.params.id);
    if (!t) throw notFound('Task not found');
    if (t.venture_id) { if (!ventureRole(ctx, req.user, t.venture_id)) throw notFound('Task not found'); }
    else requireFounder(req.user);
    return t;
  };
  const rangeFrom = (q) => { const days = Math.min(Math.max(parseInt(q.days ?? '30', 10) || 30, 1), 366); const to = dayOf(ctx.iso()); return { from: addDays(to, -(days - 1)), to, days }; };

  r.get('/me', wrap((req) => ({ user: req.user, autonomy_levels: AUTONOMY, tools: TOOL_CATALOG, stages: STAGES, statuses: STATUSES, venture_roles: VENTURE_ROLES, agent_roles: { venture: VENTURE_AGENT_ROLES, portfolio: PORTFOLIO_AGENT_ROLES } })));

  // ---------- portfolio ----------
  r.get('/portfolio/overview', wrap((req) => {
    const { from, to, days } = rangeFrom(req.query);
    const prev = { from: addDays(from, -days), to: addDays(from, -1) };
    const ids = vis(req);
    const rows = [];
    const totals = { revenue: {}, expenses: {}, net: {}, mrr: {} };
    const add = (m, k, v) => { for (const [c, x] of Object.entries(v ?? {})) m[k][c] = (m[k][c] ?? 0) + x; };
    let demo = false;
    for (const vid of ids) {
      const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid);
      const canFin = can(ctx, req.user, vid, 'finance.read');
      const canCust = can(ctx, req.user, vid, 'customers.read');
      const f = canFin ? summarize(ctx, vid, { from, to }) : null;
      const fp = canFin ? summarize(ctx, vid, prev) : null;
      const mv = (s, k) => s?.metrics.find((m) => m.key === k)?.value ?? null;
      if (f && v.status !== 'archived') { add(totals, 'revenue', mv(f, 'revenue')); add(totals, 'expenses', mv(f, 'expenses')); add(totals, 'net', mv(f, 'net_operating_result')); add(totals, 'mrr', mv(f, 'mrr')); demo ||= f.contains_demo_data; }
      const rev = mv(f, 'revenue')?.[v.base_currency] ?? 0;
      const revPrev = mv(fp, 'revenue')?.[v.base_currency] ?? 0;
      const risk = get(ctx.db, `SELECT title, severity FROM risks WHERE venture_id=? AND status<>'closed' ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 1`, vid);
      const last = get(ctx.db, 'SELECT MAX(at) m, (SELECT action FROM audit_events WHERE venture_id=? ORDER BY seq DESC LIMIT 1) a FROM audit_events WHERE venture_id=?', vid, vid);
      const next = get(ctx.db, `SELECT title FROM tasks WHERE venture_id=? AND status IN ('awaiting_approval','queued','planned') ORDER BY (status='awaiting_approval') DESC, priority LIMIT 1`, vid);
      const pend = get(ctx.db, `SELECT COUNT(*) n FROM approvals WHERE venture_id=? AND status='pending'`, vid).n;
      const waiting = get(ctx.db, `SELECT COUNT(*) n FROM tickets WHERE venture_id=? AND first_response_at IS NULL AND status NOT IN ('resolved','closed')`, vid).n;
      const pipe = canCust ? all(ctx.db, `SELECT amount_cents, currency FROM deals WHERE venture_id=? AND status='open'`, vid) : null;
      rows.push({
        pipeline: pipe ? { open_deals: pipe.length, value_cents: pipe.filter((d) => d.currency === v.base_currency).reduce((s, d) => s + d.amount_cents, 0), currency: v.base_currency, note: 'Amounts entered on open deals. Not revenue and not a forecast.' } : null,
        support: canCust ? { awaiting_first_reply: waiting } : null,
        id: v.id, name: v.name, stage: v.stage, status: v.status, is_demo: !!v.is_demo,
        revenue: f ? { value_cents: rev, currency: v.base_currency, prior_cents: revPrev, trend_pct: revPrev > 0 ? +(((rev - revPrev) / revPrev) * 100).toFixed(1) : null } : null,
        customers: canCust ? customerCounts(ctx, vid, from, to) : null,
        churn_pct: f ? f.metrics.find((m) => m.key === 'churn_pct').value : null, operating_cost: f ? { value_cents: mv(f, 'expenses')?.[v.base_currency] ?? 0, currency: v.base_currency } : null,
        key_risk: risk ? `${risk.title} (${risk.severity})` : null, last_update: last?.m ?? null, last_action: last?.a ?? null,
        next_action: pend ? `Decide ${pend} pending approval(s)` : waiting ? `Answer ${waiting} ticket(s) nobody has replied to` : next?.title ?? null,
      });
    }
    const inList = ids.length ? ids.map(() => '?').join(',') : "''";
    const taskCounts = Object.fromEntries(all(ctx.db, `SELECT status, COUNT(*) n FROM tasks WHERE venture_id IN (${inList}) GROUP BY status`, ...ids).map((x) => [x.status, x.n]));
    const customers = rows.reduce((s, x) => s + (x.customers?.active ?? 0), 0);
    const crit = all(ctx.db, `SELECT r.id,r.title,r.severity,r.venture_id FROM risks r WHERE r.status<>'closed' AND r.severity IN ('high','critical') AND r.venture_id IN (${inList})`, ...ids);
    const failed = all(ctx.db, `SELECT id,title,venture_id,error FROM tasks WHERE status='failed' AND venture_id IN (${inList}) ORDER BY updated_at DESC LIMIT 10`, ...ids);
    const pending = isFounder(req.user) ? get(ctx.db, `SELECT COUNT(*) n FROM approvals WHERE status='pending'`).n : 0;
    const upcoming = [
      ...all(ctx.db, `SELECT id,title,due_at,venture_id FROM tasks WHERE due_at IS NOT NULL AND status IN ('planned','queued','awaiting_approval','running') AND venture_id IN (${inList}) ORDER BY due_at LIMIT 8`, ...ids).map((t) => ({ kind: 'task_due', label: t.title, date: t.due_at, venture_id: t.venture_id, ref: { type: 'task', id: t.id } })),
    ];
    for (const s of all(ctx.db, `SELECT s.*, v.name vname FROM subscriptions s JOIN ventures v ON v.id=s.venture_id WHERE s.status='active' AND s.venture_id IN (${inList})`, ...ids)) {
      if (!can(ctx, req.user, s.venture_id, 'finance.read')) continue;
      const d = new Date(s.started_at + 'T00:00:00Z');
      const nowD = new Date(to + 'T00:00:00Z');
      while (d <= nowD) s.interval === 'year' ? d.setUTCFullYear(d.getUTCFullYear() + 1) : d.setUTCMonth(d.getUTCMonth() + 1);
      const date = d.toISOString().slice(0, 10);
      if (date <= addDays(to, 30)) upcoming.push({ kind: 'renewal', label: `${s.vname} subscription renews`, date, venture_id: s.venture_id, ref: { type: 'subscription', id: s.id } });
    }
    upcoming.sort((a, b) => a.date.localeCompare(b.date));
    // chart series per currency over the range, finance-readable ventures only
    const seriesMap = {};
    for (const vid of ids) {
      if (!can(ctx, req.user, vid, 'finance.read')) continue;
      for (const [t, field, sign] of [['revenue_records', 'revenue', 1], ['expense_records', 'expenses', 1]]) {
        const where = t === 'revenue_records' ? `AND kind IN ('recurring','one_time')` : '';
        for (const x of all(ctx.db, `SELECT occurred_on d, currency c, SUM(amount_cents) s FROM ${t} WHERE venture_id=? AND basis='actual' AND occurred_on BETWEEN ? AND ? ${where} GROUP BY d,c`, vid, from, to)) {
          seriesMap[x.c] ??= {}; seriesMap[x.c][x.d] ??= { revenue_cents: 0, expenses_cents: 0 };
          seriesMap[x.c][x.d][field + '_cents'] += x.s * sign;
        }
      }
    }
    const series = Object.entries(seriesMap).map(([currency, pts]) => ({ currency, points: Object.entries(pts).sort(([a], [b]) => a.localeCompare(b)).map(([date, p]) => ({ date, ...p })) }));
    const agents = all(ctx.db, `SELECT status, COUNT(*) n FROM agents WHERE venture_id IN (${inList}) OR venture_id IS NULL GROUP BY status`, ...ids);
    return {
      period: { from, to, days }, contains_demo_data: demo, active_ventures: rows.filter((x) => !['archived', 'paused'].includes(x.status)).length, ventures: rows,
      finance: { ...Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, { by_currency: v, converted: null }])), note: 'Totals are per currency. No cross-currency sum unless exchange rates are entered.', cash_balance: { value: null, reason: 'No verified financial source is connected.' } },
      active_customers: customers, tasks: taskCounts, agents, approvals_pending: pending, upcoming: upcoming.slice(0, 10), alerts: { risks: crit, failed_tasks: failed }, series,
      definitions: 'See each venture finance view for metric definitions, sources and timestamps.',
    };
  }));

  r.post('/portfolio/briefing', wrap((req) => { requireFounder(req.user); return { report_id: generatePortfolioBriefing(ctx, req.actor, vis(req)) }; }));
  r.get('/reports', wrap((req) => {
    const ids = vis(req);
    return all(ctx.db, `SELECT * FROM reports WHERE venture_id IS NULL OR venture_id IN (${ids.map(() => '?').join(',') || "''"}) ORDER BY created_at DESC LIMIT 50`, ...ids)
      .filter((x) => x.venture_id !== null || isFounder(req.user)).map(reportView);
  }));
  r.get('/intelligence/questions', wrap(() => QUESTIONS));
  r.get('/intelligence/:key', wrap((req) => {
    const ids = vis(req).filter((v) => isFounder(req.user) || can(ctx, req.user, v, 'finance.read'));
    const a = answer(ctx, req.params.key, ids);
    if (!a) throw notFound('Unknown question');
    return a;
  }));

  // ---------- ventures ----------
  r.get('/ventures', wrap((req) => vis(req).map((vid) => {
    const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid);
    const agents = all(ctx.db, `SELECT id,name,role,status FROM agents WHERE venture_id=? AND status<>'retired'`, vid);
    const open = get(ctx.db, `SELECT COUNT(*) n FROM tasks WHERE venture_id=? AND status IN ('created','planned','awaiting_approval','queued','running')`, vid).n;
    const failed = get(ctx.db, `SELECT COUNT(*) n FROM tasks WHERE venture_id=? AND status='failed'`, vid).n;
    const pend = get(ctx.db, `SELECT COUNT(*) n FROM approvals WHERE venture_id=? AND status='pending'`, vid).n;
    const health = failed || pend ? { level: 'attention', reason: `${failed} failed task(s), ${pend} pending approval(s)` } : { level: 'ok', reason: 'No failed tasks or pending approvals. Health is not a business-performance score.' };
    const recent = all(ctx.db, 'SELECT action, at FROM audit_events WHERE venture_id=? ORDER BY seq DESC LIMIT 3', vid);
    return { ...v, unknowns: parse(v.unknowns_json, []), unknowns_json: undefined, intake_json: undefined, agents, open_tasks: open, health, recent_activity: recent, my_role: ventureRole(ctx, req.user, vid) };
  })));

  r.post('/ventures', wrap((req) => { requireFounder(req.user); return createVenture(ctx, req.actor, req.body); }));
  r.post('/ventures/intake', wrap((req) => { requireFounder(req.user); return intakeVenture(ctx, req.actor, req.body); }));
  r.get('/ventures/:vid', wrap((req) => {
    const v = venture(req);
    return { ...v, unknowns: parse(v.unknowns_json, []), intake: parse(v.intake_json, null), unknowns_json: undefined, intake_json: undefined, my_role: ventureRole(ctx, req.user, v.id),
      caps: Object.fromEntries(['finance.read', 'finance.write', 'tasks.write', 'evidence.write', 'product.write', 'marketing.write', 'sales.write', 'support.write', 'customers.read', 'customers.write', 'manage'].map((c) => [c, can(ctx, req.user, v.id, c)])) };
  }));
  r.patch('/ventures/:vid', wrap((req) => {
    const v = venture(req, 'manage');
    if (['archived', 'paused'].includes(req.body?.status) && !isFounder(req.user)) throw forbidden('Only the founder can pause or archive a venture');
    return updateVenture(ctx, req.actor, v.id, req.body);
  }));
  r.post('/ventures/:vid/members', wrap((req) => {
    requireFounder(req.user);
    const v = venture(req, 'manage');
    const { email, role } = z.object({ email: z.string().email(), role: z.enum(VENTURE_ROLES) }).parse(req.body);
    const u = get(ctx.db, 'SELECT id FROM users WHERE email=?', email);
    if (!u) throw notFound('No user with that email. Create the user first.');
    addMember(ctx, req.actor, v.id, u.id, role);
    return { ok: true };
  }));
  r.get('/ventures/:vid/members', wrap((req) => { const v = venture(req, 'manage'); return all(ctx.db, 'SELECT u.id,u.name,u.email,m.role FROM venture_members m JOIN users u ON u.id=m.user_id WHERE m.venture_id=?', v.id); }));

  // generic venture lists
  const listing = (path, table, cap, order = 'created_at DESC') => r.get(`/ventures/:vid/${path}`, wrap((req) => { const v = venture(req, cap); return all(ctx.db, `SELECT * FROM ${table} WHERE venture_id=? ORDER BY ${order} LIMIT 500`, v.id); }));
  listing('evidence', 'evidence', 'view'); listing('risks', 'risks', 'view'); listing('documents', 'documents', 'view'); listing('customers', 'customers', 'customers.read');
  listing('experiments', 'experiments', 'view'); listing('objectives', 'objectives', 'view'); listing('ai-company/jobs', 'ai_company_jobs', 'view');
  r.get('/ventures/:vid/key-results', wrap((req) => { const v = venture(req); return all(ctx.db, 'SELECT * FROM key_results WHERE venture_id=?', v.id); }));
  r.get('/ventures/:vid/tasks', wrap((req) => { const v = venture(req); return all(ctx.db, 'SELECT * FROM tasks WHERE venture_id=? ORDER BY created_at DESC LIMIT 300', v.id).map((t) => taskView(ctx, t)); }));
  r.get('/ventures/:vid/agents', wrap((req) => { const v = venture(req); return all(ctx.db, 'SELECT * FROM agents WHERE venture_id=? ORDER BY created_at', v.id).map((a) => agentView(ctx, a)); }));
  r.get('/ventures/:vid/activity', wrap((req) => { const v = venture(req); return listAudit(ctx, { ventureId: v.id, limit: 100 }); }));
  r.get('/ventures/:vid/reports', wrap((req) => { const v = venture(req); return all(ctx.db, 'SELECT * FROM reports WHERE venture_id=? ORDER BY created_at DESC LIMIT 30', v.id).map(reportView); }));
  r.post('/ventures/:vid/reports/weekly', wrap((req) => { const v = venture(req, 'finance.read'); return { report_id: generateWeekly(ctx, req.actor, v.id, req.body?.end_date) }; }));

  const create = (path, cap, schema, fn) => r.post(`/ventures/:vid/${path}`, wrap((req) => { const v = venture(req, cap); return fn(v, schema.parse(req.body), req); }));
  create('evidence', 'evidence.write', z.object({ claim: z.string().min(3), kind: z.enum(['primary', 'secondary', 'vendor_claim', 'assumption', 'hypothesis']), source_url: z.string().url().optional(), source_note: z.string().optional(), observed_on: z.string().optional(), confidence: z.enum(['low', 'medium', 'high']) }).superRefine((e, c) => {
    if (['primary', 'secondary', 'vendor_claim'].includes(e.kind) && !(e.source_url || e.source_note)) c.addIssue({ code: 'custom', message: 'Sourced evidence needs source_url or source_note' });
    if (e.kind === 'vendor_claim' && e.confidence === 'high') c.addIssue({ code: 'custom', message: 'Vendor claims cannot be high confidence' });
  }), (v, b, req) => { const eid = id(); run(ctx.db, 'INSERT INTO evidence (id,venture_id,claim,kind,source_url,source_note,observed_on,confidence,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', eid, v.id, b.claim, b.kind, b.source_url ?? null, b.source_note ?? null, b.observed_on ?? null, b.confidence, req.user.id, ctx.iso()); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'evidence.recorded', entity_type: 'evidence', entity_id: eid }); return { id: eid }; });
  create('risks', 'evidence.write', z.object({ title: z.string().min(3), category: z.string().min(2), severity: z.enum(['low', 'medium', 'high', 'critical']), needs_professional_review: z.boolean().default(false), notes: z.string().optional() }),
    (v, b, req) => { const rid = id(); run(ctx.db, 'INSERT INTO risks (id,venture_id,title,category,severity,needs_professional_review,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)', rid, v.id, b.title, b.category, b.severity, b.needs_professional_review ? 1 : 0, b.notes ?? null, req.user.id, ctx.iso()); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'risk.registered', entity_type: 'risk', entity_id: rid }); return { id: rid }; });
  create('customers', 'customers.write', z.object({ name: z.string().min(1), email: z.string().email().optional(), status: z.enum(['lead', 'active', 'churned']).default('active'), started_at: z.string().optional(), source_experiment_id: z.string().optional() }),
    (v, b, req) => { if (b.source_experiment_id && !get(ctx.db, 'SELECT 1 x FROM experiments WHERE id=? AND venture_id=?', b.source_experiment_id, v.id)) throw bad('Unknown experiment for this venture'); const cid = id(); run(ctx.db, 'INSERT INTO customers (id,venture_id,name,email,status,source_experiment_id,started_at,created_at) VALUES (?,?,?,?,?,?,?,?)', cid, v.id, b.name, b.email ?? null, b.status, b.source_experiment_id ?? null, b.started_at ?? dayOf(ctx.iso()), ctx.iso()); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'customer.added', entity_type: 'customer', entity_id: cid }); return { id: cid }; });
  r.post('/ventures/:vid/customers/:cid/churn', wrap((req) => {
    const v = venture(req, 'customers.write');
    const c = get(ctx.db, 'SELECT * FROM customers WHERE id=? AND venture_id=?', req.params.cid, v.id);
    if (!c) throw notFound('Customer not found');
    if (c.status === 'churned') throw conflict('That customer is already recorded as churned');
    const today = dayOf(ctx.iso());
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(today).parse(req.body?.date ?? today);
    if (date > today) throw bad('A churn date cannot be in the future');
    if (c.started_at && date < c.started_at) throw bad(`That customer started on ${c.started_at}, so they cannot have churned on ${date}`);
    run(ctx.db, `UPDATE customers SET status='churned', churned_at=? WHERE id=?`, date, c.id);
    audit(ctx, { actor: req.actor, venture_id: v.id, action: 'customer.churned', entity_type: 'customer', entity_id: c.id, detail: { churned_at: date } });
    return { ok: true, churned_at: date };
  }));
  create('experiments', 'tasks.write', z.object({ hypothesis: z.string().min(5), target_segment: z.string().optional(), intervention: z.string().min(3), budget_cents: z.number().int().nonnegative().default(0), duration_days: z.number().int().positive().optional(), success_metric: z.string().min(3) }),
    (v, b, req) => { const eid = id(); run(ctx.db, 'INSERT INTO experiments (id,venture_id,hypothesis,target_segment,intervention,budget_cents,duration_days,success_metric,created_at) VALUES (?,?,?,?,?,?,?,?,?)', eid, v.id, b.hypothesis, b.target_segment ?? null, b.intervention, b.budget_cents, b.duration_days ?? null, b.success_metric, ctx.iso()); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'experiment.created', entity_type: 'experiment', entity_id: eid }); return { id: eid }; });
  r.post('/ventures/:vid/experiments/:eid/conclude', wrap((req) => {
    const v = venture(req, 'tasks.write');
    const b = z.object({ measured_value: z.number(), measured_unit: z.string().min(1), observation: z.string().min(3), decision: z.enum(['continue', 'change', 'scale', 'stop']) }).parse(req.body);
    const e = get(ctx.db, 'SELECT * FROM experiments WHERE id=? AND venture_id=?', req.params.eid, v.id);
    if (!e) throw notFound('Experiment not found');
    run(ctx.db, `UPDATE experiments SET status='concluded', result_json=?, decision=? WHERE id=?`, json(b), b.decision, e.id);
    audit(ctx, { actor: req.actor, venture_id: v.id, action: 'experiment.concluded', entity_type: 'experiment', entity_id: e.id, detail: b });
    return { ok: true };
  }));
  create('objectives', 'manage', z.object({ title: z.string().min(3), quarter: z.string().regex(/^\d{4}-Q[1-4]$/), owner: z.string().min(1), key_results: z.array(z.object({ title: z.string().min(3), baseline: z.number(), target: z.number(), unit: z.string().optional(), deadline: z.string(), measurement_source: z.string().min(2) })).min(1) }),
    (v, b, req) => { const oid = id(); run(ctx.db, 'INSERT INTO objectives (id,venture_id,title,quarter,owner,created_at) VALUES (?,?,?,?,?,?)', oid, v.id, b.title, b.quarter, b.owner, ctx.iso()); for (const k of b.key_results) run(ctx.db, 'INSERT INTO key_results (id,objective_id,venture_id,title,baseline,target,current,unit,deadline,measurement_source,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id(), oid, v.id, k.title, k.baseline, k.target, k.baseline, k.unit ?? null, k.deadline, k.measurement_source, ctx.iso()); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'objective.created', entity_type: 'objective', entity_id: oid }); return { id: oid }; });
  r.patch('/ventures/:vid/key-results/:kid', wrap((req) => { const v = venture(req, 'manage'); const b = z.object({ current: z.number() }).parse(req.body); const k = get(ctx.db, 'SELECT * FROM key_results WHERE id=? AND venture_id=?', req.params.kid, v.id); if (!k) throw notFound('Key result not found'); run(ctx.db, 'UPDATE key_results SET current=?, updated_at=? WHERE id=?', b.current, ctx.iso(), k.id); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'key_result.updated', entity_type: 'key_result', entity_id: k.id, detail: { from: k.current, to: b.current } }); return { ok: true }; }));
  r.patch('/ventures/:vid/documents/:did', wrap((req) => { requireFounder(req.user); const v = venture(req); const b = z.object({ status: z.enum(['draft', 'approved', 'archived']) }).parse(req.body); run(ctx.db, 'UPDATE documents SET status=? WHERE id=? AND venture_id=?', b.status, req.params.did, v.id); audit(ctx, { actor: req.actor, venture_id: v.id, action: `document.${b.status}`, entity_type: 'document', entity_id: req.params.did }); return { ok: true }; }));
  create('documents', 'tasks.write', z.object({ title: z.string().min(1), kind: z.string().min(1), body: z.string().min(1) }), (v, b, req) => { const did = id(); run(ctx.db, 'INSERT INTO documents (id,venture_id,title,kind,body,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)', did, v.id, b.title, b.kind, b.body, 'draft', req.user.id, ctx.iso()); audit(ctx, { actor: req.actor, venture_id: v.id, action: 'document.drafted', entity_type: 'document', entity_id: did }); return { id: did }; });

  // ---------- product and engineering ----------
  r.get('/ventures/:vid/product', wrap((req) => productOverview(ctx, venture(req).id)));
  r.post('/ventures/:vid/products', wrap((req) => { const v = venture(req, 'product.write'); return createProduct(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/products/:pid/status', wrap((req) => { const v = venture(req, 'product.write'); const b = z.object({ status: z.enum(['concept', 'building', 'live', 'sunset']) }).parse(req.body); return setProductStatus(ctx, req.actor, v.id, req.params.pid, b.status); }));
  r.post('/ventures/:vid/requirements', wrap((req) => { const v = venture(req, 'product.write'); return addRequirement(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/requirements/:rid/status', wrap((req) => { const v = venture(req, 'product.write'); const b = z.object({ status: z.enum(['proposed', 'accepted', 'built', 'dropped']) }).parse(req.body); return setRequirementStatus(ctx, req.actor, v.id, req.params.rid, b.status); }));
  r.post('/ventures/:vid/roadmap', wrap((req) => { const v = venture(req, 'product.write'); return createRoadmapItem(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/roadmap/:iid/status', wrap((req) => { const v = venture(req, 'product.write'); const b = z.object({ status: z.enum(['idea', 'planned', 'in_build', 'shipped', 'dropped']), release_id: z.string().optional() }).parse(req.body); return setRoadmapStatus(ctx, req.actor, v.id, req.params.iid, b.status, b.release_id ?? null); }));
  r.post('/ventures/:vid/releases', wrap((req) => { const v = venture(req, 'manage'); return createRelease(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/releases/:rid/status', wrap((req) => { const v = venture(req, 'manage'); const b = z.object({ status: z.enum(['planned', 'building', 'released', 'rolled_back']) }).parse(req.body); return setReleaseStatus(ctx, req.actor, v.id, req.params.rid, b.status); }));
  r.post('/ventures/:vid/releases/:rid/deployments', wrap((req) => { const v = venture(req, 'manage'); return recordDeployment(ctx, req.actor, v.id, req.params.rid, req.body); }));

  // ---------- marketing ----------
  r.get('/ventures/:vid/marketing', wrap((req) => marketingOverview(ctx, venture(req, 'customers.read').id)));
  r.post('/ventures/:vid/campaigns', wrap((req) => { const v = venture(req, 'marketing.write'); return createCampaign(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/campaigns/:cid/status', wrap((req) => { const v = venture(req, 'marketing.write'); const b = z.object({ status: z.enum(['planned', 'running', 'paused', 'finished']), ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body); return setCampaignStatus(ctx, req.actor, v.id, req.params.cid, b.status, b.ends_on); }));
  r.post('/ventures/:vid/campaigns/:cid/results', wrap((req) => { const v = venture(req, 'marketing.write'); return addResult(ctx, req.actor, v.id, req.params.cid, req.body); }));
  r.post('/ventures/:vid/contacts/:cid/campaign', wrap((req) => { const v = venture(req, 'marketing.write'); const b = z.object({ campaign_id: z.string().nullable().optional() }).parse(req.body); return attributeContact(ctx, req.actor, v.id, req.params.cid, b.campaign_id ?? null); }));

  // ---------- sales pipeline ----------
  r.get('/ventures/:vid/pipeline', wrap((req) => pipeline(ctx, venture(req, 'customers.read').id)));
  r.post('/ventures/:vid/contacts', wrap((req) => { const v = venture(req, 'sales.write'); return addContact(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/deals', wrap((req) => { const v = venture(req, 'sales.write'); return createDeal(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/deals/:did/stage', wrap((req) => { const v = venture(req, 'sales.write'); const b = z.object({ stage: z.enum(DEAL_STAGES), probability: z.number().int().min(0).max(100).optional(), note: z.string().max(500).optional() }).parse(req.body); return moveDeal(ctx, req.actor, v.id, req.params.did, b); }));
  r.post('/ventures/:vid/deals/:did/events', wrap((req) => { const v = venture(req, 'sales.write'); const b = z.object({ kind: z.enum(['note', 'meeting', 'proposal_sent']).default('note'), note: z.string().min(2).max(2000) }).parse(req.body); return noteDeal(ctx, req.actor, v.id, req.params.did, b); }));
  r.post('/ventures/:vid/deals/:did/close', wrap((req) => { const v = venture(req, 'sales.write'); const b = z.object({ outcome: z.enum(['won', 'lost']), reason: z.string().max(500).optional(), create_customer: z.boolean().default(false), closed_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body); return closeDeal(ctx, req.actor, v.id, req.params.did, b); }));
  r.get('/ventures/:vid/deals/:did/events', wrap((req) => { const v = venture(req, 'customers.read'); return all(ctx.db, 'SELECT * FROM deal_events WHERE deal_id=? AND venture_id=? ORDER BY at', req.params.did, v.id); }));

  // ---------- support ----------
  r.get('/ventures/:vid/support', wrap((req) => supportOverview(ctx, venture(req, 'customers.read').id)));
  r.post('/ventures/:vid/tickets', wrap((req) => { const v = venture(req, 'support.write'); return createTicket(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/tickets/:tid/messages', wrap((req) => { const v = venture(req, 'support.write'); return addMessage(ctx, req.actor, v.id, req.params.tid, req.body); }));
  r.post('/ventures/:vid/tickets/:tid/status', wrap((req) => { const v = venture(req, 'support.write'); const b = z.object({ status: z.enum(['new', 'open', 'waiting', 'resolved', 'closed']).optional(), assigned_user_id: z.string().optional() }).parse(req.body); return setTicketStatus(ctx, req.actor, v.id, req.params.tid, b); }));
  r.post('/ventures/:vid/messages/:mid/sent-by-hand', wrap((req) => { const v = venture(req, 'support.write'); return markSentByHand(ctx, req.actor, v.id, req.params.mid); }));

  // finance
  r.get('/ventures/:vid/finance', wrap((req) => { const v = venture(req, 'finance.read'); const { from, to } = rangeFrom(req.query); return summarize(ctx, v.id, { from, to }); }));
  r.get('/ventures/:vid/finance/records', wrap((req) => {
    const v = venture(req, 'finance.read');
    return { revenue: all(ctx.db, 'SELECT * FROM revenue_records WHERE venture_id=? ORDER BY occurred_on DESC LIMIT 200', v.id), expenses: all(ctx.db, 'SELECT * FROM expense_records WHERE venture_id=? ORDER BY occurred_on DESC LIMIT 200', v.id), subscriptions: all(ctx.db, 'SELECT * FROM subscriptions WHERE venture_id=? ORDER BY started_at DESC', v.id) };
  }));
  r.post('/ventures/:vid/finance/revenue', wrap((req) => { const v = venture(req, 'finance.write'); return { id: addRevenue(ctx, req.actor, v.id, req.body) }; }));
  r.post('/ventures/:vid/finance/expenses', wrap((req) => { const v = venture(req, 'finance.write'); return { id: addExpense(ctx, req.actor, v.id, req.body) }; }));
  r.post('/ventures/:vid/finance/import', wrap((req) => { const v = venture(req, 'finance.write'); const b = z.object({ kind: z.enum(['revenue', 'expense']), csv: z.string().min(5).max(500_000) }).parse(req.body); return importCsv(ctx, req.actor, v.id, b.kind, b.csv); }));
  r.post('/ventures/:vid/finance/subscriptions', wrap((req) => {
    const v = venture(req, 'finance.write');
    const b = z.object({ customer_id: z.string().optional(), amount_cents: z.number().int().positive(), currency: z.string().regex(/^[A-Z]{3}$/), interval: z.enum(['month', 'year']), started_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.body);
    const sid = id(); run(ctx.db, 'INSERT INTO subscriptions (id,venture_id,customer_id,amount_cents,currency,interval,started_at) VALUES (?,?,?,?,?,?,?)', sid, v.id, b.customer_id ?? null, b.amount_cents, b.currency, b.interval, b.started_at);
    audit(ctx, { actor: req.actor, venture_id: v.id, action: 'subscription.created', entity_type: 'subscription', entity_id: sid }); return { id: sid };
  }));
  r.get('/fx', wrap(() => all(ctx.db, 'SELECT * FROM fx_rates')));
  r.put('/fx', wrap((req) => { requireFounder(req.user); const b = z.object({ from: z.string().length(3), to: z.string().length(3), rate: z.number().positive(), as_of: z.string(), source: z.string().min(2) }).parse(req.body); setFxRate(ctx, req.actor, b); return { ok: true }; }));

  // ---------- agents ----------
  r.get('/agents', wrap((req) => {
    const ids = vis(req);
    return all(ctx.db, `SELECT a.*, v.name vname FROM agents a LEFT JOIN ventures v ON v.id=a.venture_id WHERE a.status<>'retired' OR 1=1 ORDER BY a.venture_id IS NOT NULL, v.name, a.created_at`)
      .filter((a) => (a.venture_id === null ? isFounder(req.user) : ids.includes(a.venture_id))).map((a) => ({ ...agentView(ctx, a), venture_name: a.vname }));
  }));
  r.post('/ventures/:vid/agents', wrap((req) => { requireFounder(req.user); const v = venture(req, 'manage'); return agentView(ctx, createAgent(ctx, req.actor, v.id, req.body)); }));
  r.post('/agents', wrap((req) => { requireFounder(req.user); return agentView(ctx, createAgent(ctx, req.actor, null, req.body)); }));
  r.patch('/agents/:id', wrap((req) => {
    requireFounder(req.user);
    return agentView(ctx, updateAgent(ctx, req.actor, req.params.id, req.body));
  }));
  r.get('/agents/:id/policies', wrap((req) => { requireFounder(req.user); const a = get(ctx.db, 'SELECT * FROM agents WHERE id=?', req.params.id); if (!a) throw notFound('Agent not found'); return { ...agentPolicySummary(ctx, a), list: listPolicies(ctx, { agentId: a.id }) }; }));
  r.get('/agents/:id/calls', wrap((req) => { requireFounder(req.user); return all(ctx.db, 'SELECT id,task_id,tool_name,started_at,finished_at,error FROM tool_calls WHERE agent_id=? ORDER BY started_at DESC LIMIT 50', req.params.id); }));

  // ---------- operations workflows ----------
  // Stage gates. Reading is open to anyone who can see the venture; writing a
  // criterion or a decision is the founder's or a manager's call.
  r.get('/ventures/:vid/gate', wrap((req) => gateFor(ctx, venture(req).id)));
  r.get('/ventures/:vid/criteria', wrap((req) => criteriaFor(ctx, venture(req).id, req.query.stage || null)));
  r.post('/ventures/:vid/criteria', wrap((req) => createCriterion(ctx, req.actor, venture(req, 'manage').id, req.body)));
  r.post('/ventures/:vid/criteria/:id/judge', wrap((req) => {
    const v = venture(req, 'manage');
    const c = criteriaFor(ctx, v.id).find((x) => x.id === req.params.id);
    if (!c) throw notFound('Criterion not found');
    return judgeCriterion(ctx, req.actor, req.params.id, req.body);
  }));
  r.delete('/ventures/:vid/criteria/:id', wrap((req) => {
    const v = venture(req, 'manage');
    const c = criteriaFor(ctx, v.id).find((x) => x.id === req.params.id);
    if (!c) throw notFound('Criterion not found');
    return deleteCriterion(ctx, req.actor, req.params.id);
  }));
  r.get('/ventures/:vid/decisions', wrap((req) => decisionsFor(ctx, venture(req).id)));
  r.post('/ventures/:vid/decisions', wrap((req) => decideVenture(ctx, req.actor, venture(req, 'manage').id, req.body)));
  r.get('/measures', wrap(() => Object.entries(MEASURES).map(([key, m]) => ({ key, label: m.label, describes: m.describes, money: !!m.money }))));

  // Capital. Amounts are money, so they sit behind the finance capability.
  r.get('/ventures/:vid/capital', wrap((req) => capitalFor(ctx, venture(req, 'finance.read').id)));
  r.post('/ventures/:vid/capital', wrap((req) => allocate(ctx, req.actor, venture(req, 'finance.write').id, req.body)));
  r.delete('/ventures/:vid/capital/:id', wrap((req) => {
    const v = venture(req, 'finance.write');
    const a = capitalFor(ctx, v.id).allocations.find((x) => x.id === req.params.id);
    if (!a) throw notFound('Allocation not found');
    return removeAllocation(ctx, req.actor, req.params.id);
  }));

  r.get('/ventures/:vid/vendors', wrap((req) => listVendors(ctx, venture(req, 'finance.read').id)));
  r.post('/ventures/:vid/vendors', wrap((req) => { const v = venture(req, 'finance.write'); return createVendor(ctx, req.actor, v.id, req.body); }));
  r.patch('/ventures/:vid/vendors/:id', wrap((req) => {
    const v = venture(req, 'finance.write');
    const existing = vendorView(ctx, req.params.id);
    if (!existing || existing.venture_id !== v.id) throw notFound('Supplier not found');
    return updateVendor(ctx, req.actor, req.params.id, req.body);
  }));

  r.get('/ventures/:vid/workflows', wrap((req) => workflowsOverview(ctx, venture(req).id)));
  r.post('/ventures/:vid/workflows', wrap((req) => { const v = venture(req, 'manage'); return createWorkflow(ctx, req.actor, v.id, req.body); }));
  r.patch('/ventures/:vid/workflows/:wid', wrap((req) => { const v = venture(req, 'manage'); return updateWorkflow(ctx, req.actor, v.id, req.params.wid, req.body); }));
  r.post('/ventures/:vid/workflows/:wid/runs', wrap((req) => { const v = venture(req, 'tasks.write'); return startRun(ctx, req.actor, v.id, req.params.wid, { note: req.body?.note ?? null }); }));
  r.get('/ventures/:vid/workflows/runs/:rid', wrap((req) => { const v = venture(req); const run_ = get(ctx.db, 'SELECT * FROM workflow_runs WHERE id=? AND venture_id=?', req.params.rid, v.id); if (!run_) throw notFound('Run not found'); return runView(ctx, run_); }));

  // ---------- operations ----------
  r.get('/ops/metrics', wrap((req) => { requireFounder(req.user); return metrics(ctx); }));
  r.get('/ops/retention', wrap((req) => { requireFounder(req.user); return retentionStatus(ctx); }));
  r.put('/ops/retention', wrap((req) => { requireFounder(req.user); return setRetention(ctx, req.actor, RetentionInput.parse(req.body)); }));
  r.post('/ops/retention/apply', wrap((req) => { requireFounder(req.user); return applyRetention(ctx, req.actor); }));
  r.get('/ops/backups', wrap((req) => { requireFounder(req.user); return backupStatus(ctx); }));
  r.post('/ops/backups', wrap((req) => { requireFounder(req.user); return writeBackup(ctx, req.actor); }));

  // ---------- export ----------
  r.get('/export', wrap((req) => buildExport(ctx, req.actor, vis(req), { founder: isFounder(req.user) })));
  r.get('/ventures/:vid/export', wrap((req) => buildExport(ctx, req.actor, [venture(req).id], { founder: false })));
  r.get('/ventures/:vid/export/:kind.csv', (req, res, next) => {
    try {
      const v = venture(req, 'finance.read');
      const kind = req.params.kind === 'revenue' ? 'revenue' : req.params.kind === 'expenses' ? 'expenses' : null;
      if (!kind) throw notFound('Unknown export');
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${kind}-${v.id}.csv"`);
      res.send(financeCsv(ctx, v.id, kind));
    } catch (e) { next(e); }
  });

  // ---------- demo data ----------
  r.get('/admin/demo-data', wrap((req) => { requireFounder(req.user); return demoDataSummary(ctx); }));
  r.delete('/admin/demo-data', wrap((req) => { requireFounder(req.user); return removeDemoData(ctx, req.actor); }));

  // ---------- files ----------
  r.get('/ventures/:vid/files', wrap((req) => listFiles(ctx, venture(req).id)));
  r.post('/ventures/:vid/files', express.raw({ type: () => true, limit: maxBytes(ctx) }), wrap((req) => {
    const v = venture(req, 'documents.write');
    return storeFile(ctx, req.actor, v.id, {
      bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      filename: req.get('x-filename'), content_type: req.get('content-type'),
      document_id: req.get('x-document-id') || null, note: req.get('x-note') || null,
    });
  }));
  r.get('/ventures/:vid/files/:fid/content', (req, res, next) => {
    try {
      const v = venture(req);
      const f = readFile(ctx, v.id, req.params.fid);
      res.setHeader('content-type', f.content_type);
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('content-disposition', `${f.disposition}; filename="${f.filename.replaceAll('"', '')}"`);
      if (!f.integrity_ok) res.setHeader('x-integrity', 'checksum-mismatch');
      res.send(f.bytes);
    } catch (e) { next(e); }
  });
  r.delete('/ventures/:vid/files/:fid', wrap((req) => { const v = venture(req, 'documents.write'); return deleteFile(ctx, req.actor, v.id, req.params.fid, req.body?.reason ?? null); }));

  // ---------- incidents ----------
  r.get('/ventures/:vid/incidents', wrap((req) => incidentsOverview(ctx, venture(req).id)));
  r.post('/ventures/:vid/incidents', wrap((req) => { const v = venture(req, 'product.write'); return openIncident(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/incidents/:iid/updates', wrap((req) => { const v = venture(req, 'product.write'); return addIncidentUpdate(ctx, req.actor, v.id, req.params.iid, String(req.body?.note ?? '')); }));
  r.post('/ventures/:vid/incidents/:iid/status', wrap((req) => { const v = venture(req, 'product.write'); const b = z.object({ status: z.enum(['open', 'mitigated', 'resolved']), root_cause: z.string().max(4000).optional(), note: z.string().max(1000).optional() }).parse(req.body); return setIncidentStatus(ctx, req.actor, v.id, req.params.iid, b); }));

  // ---------- knowledge sources ----------
  r.get('/ventures/:vid/knowledge', wrap((req) => knowledgeOverview(ctx, venture(req).id)));
  r.post('/ventures/:vid/knowledge', wrap((req) => { const v = venture(req, 'evidence.write'); return addSource(ctx, req.actor, v.id, req.body); }));
  r.post('/ventures/:vid/evidence/:eid/source', wrap((req) => { const v = venture(req, 'evidence.write'); const b = z.object({ source_id: z.string().nullable().optional() }).parse(req.body); return citeSource(ctx, req.actor, v.id, req.params.eid, b.source_id ?? null); }));

  // Where capital stands now, so a closed venture is not in it. Its spend is
  // still in the export and the audit log.
  r.get('/portfolio/capital', wrap((req) => capitalAcross(ctx, vis(req)
    .filter((vid) => can(ctx, req.user, vid, 'finance.read'))
    .map((vid) => get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid))
    .filter((v) => v && v.status !== 'archived'))));
  r.get('/portfolio/growth', wrap((req) => growthReview(ctx, vis(req), { days: Number(req.query.days ?? 90) })));

  // ---------- data checks ----------
  r.get('/checks', wrap((req) => runChecks(ctx, vis(req), { includePortfolio: isFounder(req.user) })));
  r.get('/ventures/:vid/checks', wrap((req) => runChecks(ctx, [venture(req).id], { includePortfolio: false })));

  // ---------- notifications ----------
  // Notifications are venture-scoped alerts. Read state is per user, so one person reading does not clear it for another.
  r.get('/notifications', wrap((req) => {
    const ids = vis(req);
    const where = isFounder(req.user) ? '1=1' : ids.length ? `venture_id IN (${ids.map(() => '?').join(',')})` : '0=1';
    const args = isFounder(req.user) ? [] : ids;
    const rows = all(ctx.db, `SELECT n.*, v.name venture_name, (r.user_id IS NOT NULL) is_read FROM notifications n
      LEFT JOIN ventures v ON v.id=n.venture_id
      LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.user_id=?
      WHERE ${where} ORDER BY n.created_at DESC LIMIT 60`, req.user.id, ...args);
    return { notifications: rows.map((n) => ({ ...n, is_read: !!n.is_read })), unread: rows.filter((n) => !n.is_read).length,
      note: 'Written when a task fails or an approval is requested. Nothing is sent anywhere; this is the only place they appear.' };
  }));
  r.post('/notifications/read', wrap((req) => {
    const b = z.object({ ids: z.array(z.string()).max(200).optional() }).parse(req.body ?? {});
    const ids = vis(req);
    const scope = isFounder(req.user) ? '1=1' : ids.length ? `venture_id IN (${ids.map(() => '?').join(',')})` : '0=1';
    const args = isFounder(req.user) ? [] : ids;
    const targets = b.ids?.length
      ? all(ctx.db, `SELECT id FROM notifications WHERE id IN (${b.ids.map(() => '?').join(',')}) AND ${scope}`, ...b.ids, ...args)
      : all(ctx.db, `SELECT id FROM notifications WHERE ${scope}`, ...args);
    for (const t of targets) run(ctx.db, 'INSERT OR IGNORE INTO notification_reads (notification_id,user_id,read_at) VALUES (?,?,?)', t.id, req.user.id, ctx.iso());
    return { marked: targets.length };
  }));

  // ---------- autonomy policies ----------
  r.get('/policies', wrap((req) => { requireFounder(req.user); return listPolicies(ctx, { agentId: req.query.agent_id ? String(req.query.agent_id) : null }); }));
  r.post('/policies', wrap((req) => { requireFounder(req.user); return createPolicy(ctx, req.actor, req.body); }));
  r.post('/policies/:id/revoke', wrap((req) => { requireFounder(req.user); return revokePolicy(ctx, req.actor, req.params.id, String(req.body?.reason ?? '')); }));
  r.get('/policies/:id/uses', wrap((req) => { requireFounder(req.user); return all(ctx.db, 'SELECT u.*, t.title FROM policy_uses u LEFT JOIN tasks t ON t.id=u.task_id WHERE u.policy_id=? ORDER BY u.at DESC LIMIT 100', req.params.id); }));

  // ---------- tasks ----------
  r.get('/tasks', wrap((req) => {
    const ids = vis(req);
    const where = []; const p = [];
    if (req.query.status) { where.push('status=?'); p.push(String(req.query.status)); }
    if (req.query.venture_id) { where.push('venture_id=?'); p.push(String(req.query.venture_id)); }
    return all(ctx.db, `SELECT * FROM tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT 300`, ...p)
      .filter((t) => (t.venture_id === null ? isFounder(req.user) : ids.includes(t.venture_id))).map((t) => taskView(ctx, t));
  }));
  r.post('/tasks', wrap((req) => {
    const body = req.body ?? {};
    if (body.venture_id) { if (!ventureRole(ctx, req.user, body.venture_id)) throw notFound('Venture not found'); requireCap(ctx, req.user, body.venture_id, 'tasks.write'); }
    else requireFounder(req.user);
    return taskView(ctx, createTask(ctx, req.actor, body));
  }));
  r.get('/tasks/:id', wrap((req) => {
    const t = taskFor(req);
    return { ...taskView(ctx, t), logs: all(ctx.db, 'SELECT at,level,message FROM task_logs WHERE task_id=? ORDER BY at, rowid', t.id), tool_calls: all(ctx.db, 'SELECT id,tool_name,started_at,finished_at,error FROM tool_calls WHERE task_id=?', t.id), approvals: all(ctx.db, 'SELECT * FROM approvals WHERE task_id=?', t.id).map(approvalView), children: all(ctx.db, 'SELECT id,title,status FROM tasks WHERE parent_task_id=?', t.id) };
  }));
  const taskAction = (path, fn, cap = 'tasks.write') => r.post(`/tasks/:id/${path}`, wrap((req) => { const t = taskFor(req); if (t.venture_id) requireCap(ctx, req.user, t.venture_id, cap); return taskView(ctx, fn(req, t)); }));
  taskAction('cancel', (req, t) => cancelTask(ctx, req.actor, t.id, req.body?.note ?? 'cancelled by user'));
  taskAction('retry', (req, t) => retryTask(ctx, req.actor, t.id));
  taskAction('complete', (req, t) => completeManualTask(ctx, req.actor, t.id, req.body?.note));
  r.post('/tasks/:id/reassign', wrap((req) => { requireFounder(req.user); const t = taskFor(req); return taskView(ctx, reassignTask(ctx, req.actor, t.id, z.object({ agent_id: z.string().optional(), assigned_user_id: z.string().optional() }).parse(req.body))); }));
  r.post('/runtime/tick', wrap(async (req) => { requireFounder(req.user); return tick(ctx, { max: 10 }); }));

  // ---------- approvals ----------
  r.get('/approvals', wrap((req) => { requireFounder(req.user); return listApprovals(ctx, { ventureIds: vis(req), status: req.query.status ? String(req.query.status) : undefined }); }));
  r.get('/approvals/:id', wrap((req) => { requireFounder(req.user); const a = get(ctx.db, 'SELECT * FROM approvals WHERE id=?', req.params.id); if (!a) throw notFound('Approval not found'); return approvalView(a); }));
  for (const [path, status] of [['approve', 'approved'], ['reject', 'rejected'], ['request-changes', 'changes_requested']]) {
    r.post(`/approvals/:id/${path}`, wrap((req) => { requireFounder(req.user); return decide(ctx, req.user, req.params.id, status, String(req.body?.note ?? '')); }));
  }

  // ---------- audit, search, costs, integrations ----------
  r.get('/audit', wrap((req) => {
    if (req.query.venture_id) { const vid = String(req.query.venture_id); if (!ventureRole(ctx, req.user, vid)) throw notFound('Venture not found'); requireCap(ctx, req.user, vid, 'manage'); return listAudit(ctx, { ventureId: vid, limit: 200 }); }
    requireFounder(req.user);
    return listAudit(ctx, { limit: 200 });
  }));
  r.get('/audit/verify', wrap((req) => { requireFounder(req.user); return verifyChain(ctx); }));
  r.get('/search', wrap((req) => {
    const q = String(req.query.q ?? '').trim();
    if (q.length < 2) return [];
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const ids = vis(req);
    const inList = ids.length ? ids.map(() => '?').join(',') : "''";
    const out = [];
    for (const x of all(ctx.db, `SELECT id,name FROM ventures WHERE id IN (${inList}) AND (name LIKE ? OR description LIKE ?) LIMIT 8`, ...ids, like, like)) out.push({ type: 'venture', id: x.id, label: x.name, venture_id: x.id });
    for (const x of all(ctx.db, `SELECT id,title,venture_id FROM tasks WHERE venture_id IN (${inList}) AND title LIKE ? LIMIT 8`, ...ids, like)) out.push({ type: 'task', id: x.id, label: x.title, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,name,venture_id FROM agents WHERE venture_id IN (${inList}) AND name LIKE ? LIMIT 6`, ...ids, like)) out.push({ type: 'agent', id: x.id, label: x.name, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,title,venture_id FROM documents WHERE venture_id IN (${inList}) AND title LIKE ? LIMIT 6`, ...ids, like)) out.push({ type: 'document', id: x.id, label: x.title, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,title,venture_id,product_id FROM requirements WHERE venture_id IN (${inList}) AND title LIKE ? LIMIT 6`, ...ids, like)) out.push({ type: 'requirement', id: x.id, label: x.title, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,name,venture_id FROM products WHERE venture_id IN (${inList}) AND name LIKE ? LIMIT 4`, ...ids, like)) out.push({ type: 'product', id: x.id, label: x.name, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,subject,venture_id FROM tickets WHERE venture_id IN (${inList}) AND subject LIKE ? LIMIT 6`, ...ids, like)) if (can(ctx, req.user, x.venture_id, 'customers.read')) out.push({ type: 'ticket', id: x.id, label: x.subject, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,title,venture_id FROM deals WHERE venture_id IN (${inList}) AND title LIKE ? LIMIT 6`, ...ids, like)) if (can(ctx, req.user, x.venture_id, 'customers.read')) out.push({ type: 'deal', id: x.id, label: x.title, venture_id: x.venture_id });
    for (const x of all(ctx.db, `SELECT id,name,venture_id FROM customers WHERE venture_id IN (${inList}) AND name LIKE ? LIMIT 6`, ...ids, like)) if (can(ctx, req.user, x.venture_id, 'customers.read')) out.push({ type: 'customer', id: x.id, label: x.name, venture_id: x.venture_id });
    return out;
  }));
  r.get('/costs', wrap((req) => {
    requireFounder(req.user);
    const month = ctx.iso().slice(0, 7) + '-01';
    const by = (col) => all(ctx.db, `SELECT ${col} k, COUNT(*) calls, SUM(cost_cents) cost_cents, SUM(input_tokens) input_tokens, SUM(output_tokens) output_tokens FROM model_usage WHERE at>=? GROUP BY ${col}`, month);
    const total = get(ctx.db, 'SELECT COUNT(*) n FROM model_usage WHERE at>=?', month).n;
    return { period_from: month, by_agent: by('agent_id'), by_venture: by('venture_id'), by_provider: by('provider'), note: total ? null : 'No model usage recorded. No model provider is connected, and built-in tools are deterministic and cost nothing.' };
  }));
  r.get('/integrations', wrap((req) => {
    requireFounder(req.user);
    const rows = Object.fromEntries(all(ctx.db, 'SELECT * FROM integrations').map((x) => [x.kind, x]));
    return INTEGRATION_KINDS.map(([kind, label]) => ({ kind, label, mode: rows[kind]?.mode ?? 'disconnected', credential_ref: rows[kind]?.credential_ref ?? null, config: kind === 'ai_company' ? parse(rows[kind]?.config_json, {}) : {},
      status: kind === 'ai_company' ? (rows[kind]?.mode === 'disconnected' ? 'not connected' : rows[kind].mode === 'mock' ? 'connected to local mock' : 'connected over HTTP') : 'planned: no adapter yet', configurable: kind === 'ai_company' }));
  }));
  r.put('/integrations/ai_company', wrap((req) => {
    requireFounder(req.user);
    const b = z.object({ mode: z.enum(['disconnected', 'mock', 'http']), base_url: z.string().url().refine((u) => u.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)/.test(u), 'Use https, or http on localhost').optional(), credential_ref: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'credential_ref is the NAME of an environment variable, not a secret').optional() }).parse(req.body);
    if (b.mode === 'http' && !b.base_url) throw bad('base_url is required for http mode');
    run(ctx.db, 'UPDATE integrations SET mode=?, config_json=?, credential_ref=?, updated_at=? WHERE kind=?', b.mode, json({ base_url: b.base_url ?? null }), b.credential_ref ?? null, ctx.iso(), 'ai_company');
    audit(ctx, { actor: req.actor, action: 'integration.configured', entity_type: 'integration', entity_id: 'ai_company', detail: { mode: b.mode, base_url: b.base_url, credential_ref: b.credential_ref } });
    return { ok: true };
  }));
  r.get('/users', wrap((req) => { requireFounder(req.user); return all(ctx.db, 'SELECT id,email,name,role FROM users'); }));
  r.post('/users', wrap((req) => { requireFounder(req.user); const b = z.object({ email: z.string().email(), name: z.string().min(1) }).parse(req.body); const out = createUser(ctx, { ...b, role: 'member' }); return { user: out.user, token: out.token, note: 'Shown once. Store it now.' }; }));

  return r;
}

export function errorHandler(ctx) {
  return (err, req, res, next) => {
    void next;
    if (err instanceof ZodError) return res.status(400).json({ error: 'Validation failed', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (/UNIQUE constraint|CHECK constraint|FOREIGN KEY/.test(err?.message ?? '')) return res.status(409).json({ error: 'Conflicts with existing data', detail: err.message });
    console.error('[error]', req.method, req.path, err);
    res.status(500).json({ error: 'Internal error' });
  };
}
