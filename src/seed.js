import { fileURLToPath } from 'node:url';
import { bootstrap } from './app.js';
import { all, get, run, id, json } from './db.js';
import { createVenture, updateAgent } from './ventures.js';
import { createVendor } from './vendors.js';
import { createCriterion, judgeCriterion, decide } from './gates.js';
import { allocate } from './capital.js';
import { createTask } from './tasks.js';
import { addRevenue, addExpense } from './finance.js';
import { createUser, addMember } from './auth.js';
import { addDays, dayOf } from './reports.js';
import { tick } from './runtime.js';
import { audit } from './audit.js';
import { SYSTEM } from './context.js';
import { createProduct, setProductStatus, addRequirement, setRequirementStatus, createRoadmapItem, setRoadmapStatus, createRelease, setReleaseStatus, recordDeployment } from './product.js';
import { addContact, createDeal, moveDeal, noteDeal, closeDeal } from './sales.js';
import { createTicket, addMessage, draftReply, markSentByHand, setTicketStatus } from './support.js';
import { createPolicy } from './policies.js';
import { createWorkflow, startRun } from './workflows.js';
import { createCampaign, setCampaignStatus, addResult, attributeContact } from './marketing.js';

/** Demo data only. Every venture is flagged is_demo and named "[Demo] ...". Figures are generated, not real. */
export async function seedDemo(ctx) {
  if (get(ctx.db, 'SELECT 1 x FROM ventures')) return { skipped: true };
  const founder = get(ctx.db, `SELECT id FROM users WHERE role='founder'`);
  const actor = { type: 'user', id: founder.id };
  const today = dayOf(ctx.iso());
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const ventures = {};
  const defs = [
    { key: 'trace', name: '[Demo] TraceBatch', description: 'Batch traceability and audit prep for small food manufacturers.', industry: 'Food manufacturing', target_customer: 'QA leads at food makers under 50 staff', primary_objective: 'Reach 10 paying customers', stage: 'operating', status: 'operating', growth: 1.6 },
    { key: 'ledger', name: '[Demo] LedgerLite', description: 'Lightweight invoicing for freelance translators.', industry: 'Professional services', target_customer: 'Freelance translators', primary_objective: 'Cut churn below 3% monthly', stage: 'operating', status: 'operating', growth: 1.1 },
    { key: 'route', name: '[Demo] RouteWise', description: 'Delivery route planning for independent couriers. Idea stage.', industry: 'Logistics', target_customer: 'Independent couriers', primary_objective: 'Validate willingness to pay', stage: 'validation', status: 'validation', growth: 0 },
  ];
  for (const d of defs) {
    const v = createVenture(ctx, actor, { name: d.name, description: d.description, industry: d.industry, target_customer: d.target_customer, primary_objective: d.primary_objective, monthly_budget_cents: 0,
      agent_roles: ['general_manager', 'market_research', 'marketing', 'sales', 'finance', 'product_manager'] }, { is_demo: 1, stage: d.stage, status: d.status });
    ventures[d.key] = { ...v, growth: d.growth };
  }
  for (const v of [ventures.trace, ventures.ledger]) {
    for (let day = 59; day >= 0; day--) {
      const date = addDays(today, -day);
      if (rnd() < 0.35) addRevenue(ctx, actor, v.id, { kind: 'one_time', amount_cents: Math.round((4000 + rnd() * 12000) * (1 + (60 - day) / 60 * v.growth)), currency: 'USD', occurred_on: date, description: 'Demo sale' }, { is_demo: 1 });
      if (day % 10 === 0) addExpense(ctx, actor, v.id, { category: 'hosting', amount_cents: 4500 + Math.round(rnd() * 2000) + (day < 30 ? 1500 : 0), currency: 'USD', occurred_on: date, description: 'Demo hosting' }, { is_demo: 1 });
      if (day % 15 === 0) addExpense(ctx, actor, v.id, { category: 'marketing', amount_cents: 20000 + Math.round(rnd() * 8000), currency: 'USD', occurred_on: date, description: 'Demo ads' }, { is_demo: 1 });
    }
    const names = ['Harvest Co', 'Bluebird Bakery', 'North Mill', 'Kestrel Foods', 'Orchard Lane', 'Pine & Co'];
    names.slice(0, v === ventures.trace ? 6 : 4).forEach((n, i) => {
      const cid = id();
      const started = addDays(today, -(55 - i * 9));
      run(ctx.db, `INSERT INTO customers (id,venture_id,name,status,started_at,created_at) VALUES (?,?,?,?,?,?)`, cid, v.id, `Demo ${n}`, 'active', started, ctx.iso());
      run(ctx.db, 'INSERT INTO subscriptions (id,venture_id,customer_id,amount_cents,currency,interval,started_at,source) VALUES (?,?,?,?,?,?,?,?)', id(), v.id, cid, i % 3 === 0 ? 120000 : 9900, 'USD', i % 3 === 0 ? 'year' : 'month', started, 'demo');
      if (v === ventures.ledger && i === 3) run(ctx.db, `UPDATE customers SET status='churned', churned_at=? WHERE id=?`, addDays(today, -6), cid);
    });
  }
  const r = (v, title, cat, sev, review = 0) => run(ctx.db, 'INSERT INTO risks (id,venture_id,title,category,severity,needs_professional_review,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)', id(), v.id, title, cat, sev, review, 'demo', ctx.iso());
  r(ventures.trace, 'Customer batch data is regulated food-safety data', 'privacy', 'high', 1);
  r(ventures.ledger, 'Single payment processor dependency', 'operational', 'medium');
  r(ventures.route, 'No evidence yet of willingness to pay', 'market', 'high');
  const ev = (v, claim, kind, conf, note) => { const eid = id(); run(ctx.db, 'INSERT INTO evidence (id,venture_id,claim,kind,source_note,observed_on,confidence,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)', eid, v.id, claim, kind, note, addDays(today, -3), conf, 'demo', ctx.iso()); return eid; };
  const traceEv = ev(ventures.trace, 'QA leads re-key batch records into spreadsheets before every audit', 'primary', 'medium', 'Demo: 4 interviews');
  ev(ventures.route, 'Couriers re-plan routes by hand every morning', 'primary', 'low', 'Demo: 2 conversations');
  ev(ventures.route, 'Couriers will pay $20/month', 'assumption', 'low', null);
  const oid = id();
  run(ctx.db, 'INSERT INTO objectives (id,venture_id,title,quarter,owner,created_at) VALUES (?,?,?,?,?,?)', oid, ventures.trace.id, 'Prove repeatable demand', `${today.slice(0, 4)}-Q${Math.floor((+today.slice(5, 7) - 1) / 3) + 1}`, 'Founder', ctx.iso());
  run(ctx.db, 'INSERT INTO key_results (id,objective_id,venture_id,title,baseline,target,current,unit,deadline,measurement_source,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id(), oid, ventures.trace.id, 'Paying customers', 2, 10, 6, 'customers', addDays(today, 45), 'customers table', ctx.iso());

  const agentOf = (v, role) => get(ctx.db, 'SELECT id FROM agents WHERE venture_id=? AND role=?', v.id, role).id;
  createTask(ctx, actor, { venture_id: ventures.trace.id, title: 'Generate weekly report', agent_id: agentOf(ventures.trace, 'general_manager'), tool_name: 'report.weekly_generate' });
  createTask(ctx, actor, { venture_id: ventures.ledger.id, title: 'Summarise 30-day finances', agent_id: agentOf(ventures.ledger, 'finance'), tool_name: 'finance.summarize', tool_input: { days: 30 } });
  createTask(ctx, actor, { venture_id: ventures.route.id, title: 'Draft interview script', agent_id: agentOf(ventures.route, 'market_research'), tool_name: 'document.draft', tool_input: { title: 'Courier interview script', kind: 'interview_plan', body: '1. Walk me through how you plan tomorrow\'s route.\n2. What do you use today and what does it cost?\n3. When did you last pay for a tool in this area?' } });
  createTask(ctx, SYSTEM, { venture_id: ventures.trace.id, title: 'Send onboarding email to 3 pilot prospects', agent_id: agentOf(ventures.trace, 'sales'), tool_name: 'outreach.send_email', tool_input: { to: ['pilot@example.com'], subject: 'Pilot invitation', body: 'Hello...' }, approval: { rationale: 'Three QA leads asked for a pilot in interviews.', expected_benefit: 'Move two prospects into paid pilots.', downside: 'Email delivery is not implemented in this build, so this will fail after approval.', reversible: false } });
  createTask(ctx, SYSTEM, { venture_id: ventures.ledger.id, title: 'Change venture objective', agent_id: agentOf(ventures.ledger, 'general_manager'), tool_name: 'venture.strategy_change', tool_input: { primary_objective: 'Reduce monthly churn below 2.5%' }, approval: { rationale: 'One churn event this month on a small base.', expected_benefit: 'Sharper retention focus.', downside: 'Distracts from acquisition.', reversible: true, evidence: ['Customer churned this month (demo record)'] } });
  createTask(ctx, actor, { venture_id: ventures.route.id, title: 'Interview 5 independent couriers', description: 'Needs real conversations. No agent can do this.', assigned_user_id: founder.id, priority: 1, due_at: addDays(today, 5) + 'T17:00:00.000Z' });
  await tick(ctx, { max: 10 });

  // product, roadmap and releases (demo)
  const traceProduct = createProduct(ctx, actor, ventures.trace.id, { name: 'TraceBatch Web', summary: 'Batch records, audit export and supplier lots.' });
  setRequirementStatus(ctx, actor, ventures.trace.id, (() => { const r = addRequirement(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'One-click audit export', detail: 'Export a date range of batch records as a signed PDF.', kind: 'functional', priority: 'must', evidence_id: traceEv, acceptance_criteria: 'A QA lead exports 90 days in under a minute.' }).id; return r; })(), 'accepted');
  const reqLots = addRequirement(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'Supplier lot linking', detail: 'Link an incoming supplier lot to every batch that used it.', kind: 'functional', priority: 'must', evidence_id: traceEv }).id;
  setRequirementStatus(ctx, actor, ventures.trace.id, reqLots, 'accepted');
  const reqSso = addRequirement(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'Single sign-on', detail: 'Asked for by nobody yet. Kept as a scope decision.', kind: 'non_functional', priority: 'could' }).id;
  const reqMobile = addRequirement(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'Offline capture on the factory floor', kind: 'functional', priority: 'should' }).id;

  const shipped = createRoadmapItem(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'Audit export', detail: 'The reason QA leads said they would pay.', horizon: 'now', requirement_ids: [reqLots] });
  setRoadmapStatus(ctx, actor, ventures.trace.id, shipped.id, 'planned');
  setRoadmapStatus(ctx, actor, ventures.trace.id, shipped.id, 'in_build');
  const rel = createRelease(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, version: 'v0.4.0', title: 'Audit export and supplier lots', notes: 'Demo release. No real software was deployed.' });
  setReleaseStatus(ctx, actor, ventures.trace.id, rel.id, 'released');
  recordDeployment(ctx, actor, ventures.trace.id, rel.id, { environment: 'production', status: 'live', url: 'https://demo.invalid/tracebatch', note: 'Demo URL. It does not resolve.' });
  setRoadmapStatus(ctx, actor, ventures.trace.id, shipped.id, 'shipped', rel.id);
  createRoadmapItem(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'Offline capture', horizon: 'next', target_quarter: `${today.slice(0, 4)}-Q${Math.min(4, Math.floor((+today.slice(5, 7) - 1) / 3) + 2)}`, requirement_ids: [reqMobile] });
  createRoadmapItem(ctx, actor, ventures.trace.id, { product_id: traceProduct.id, title: 'Enterprise sign-in', detail: 'No evidence anyone needs this yet.', horizon: 'later', requirement_ids: [reqSso] });

  setProductStatus(ctx, actor, ventures.trace.id, traceProduct.id, 'live');
  const ledgerProduct = createProduct(ctx, actor, ventures.ledger.id, { name: 'LedgerLite', summary: 'Invoices and reminders for freelance translators.' });
  const reqDunning = addRequirement(ctx, actor, ventures.ledger.id, { product_id: ledgerProduct.id, title: 'Automatic payment reminders', kind: 'functional', priority: 'must' }).id;
  setRequirementStatus(ctx, actor, ventures.ledger.id, reqDunning, 'accepted');
  const dunning = createRoadmapItem(ctx, actor, ventures.ledger.id, { product_id: ledgerProduct.id, title: 'Payment reminders', detail: 'Aimed at the churn objective.', horizon: 'now', requirement_ids: [reqDunning] });
  setRoadmapStatus(ctx, actor, ventures.ledger.id, dunning.id, 'planned');

  // pipeline and support (demo)
  const tv = ventures.trace.id;
  const contact = (name, company, email, source, basis) => addContact(ctx, actor, tv, { name, company, email: email ?? undefined, source, consent_basis: basis }).id;
  const c1 = contact('Demo Rhea Patel', 'Demo Kestrel Foods', 'rhea@kestrel.invalid', 'inbound', 'inbound_request');
  const c2 = contact('Demo Tom Oyelaran', 'Demo Pine & Co', 'tom@pine.invalid', 'referral', 'public_business_contact');
  const c3 = contact('Demo Ana Ruiz', 'Demo Harbour Bakery', null, 'event', 'none_recorded');
  const deal = (title, cid, amount, prob, stage, note) => { const d = createDeal(ctx, actor, tv, { title, contact_id: cid ?? undefined, amount_cents: amount, currency: 'USD', probability: prob, expected_close_on: addDays(today, 21), note }); if (stage !== 'new') moveDeal(ctx, actor, tv, d.id, { stage, note: 'Demo progression' }); return d.id; };
  deal('Demo Kestrel Foods pilot', c1, 240000, 60, 'proposal', 'Asked for audit export after the interview');
  deal('Demo Pine & Co annual', c2, 480000, 30, 'evaluating', 'Referred by Harvest Co');
  deal('Demo Harbour Bakery', c3, 120000, 10, 'qualified', 'Met at a trade fair');
  const dWon = deal('Demo North Mill annual', null, 360000, 80, 'proposal', 'Trial finished');
  noteDeal(ctx, actor, tv, dWon, { kind: 'proposal_sent', note: 'Demo proposal sent for the annual plan' });
  closeDeal(ctx, actor, tv, dWon, { outcome: 'won', create_customer: false, closed_on: addDays(today, -4) });
  const dLost = deal('Demo Orchard Lane', null, 90000, 20, 'evaluating', 'Small site, two staff');
  closeDeal(ctx, actor, tv, dLost, { outcome: 'lost', reason: 'price', closed_on: addDays(today, -2) });

  const t1 = createTicket(ctx, actor, tv, { subject: 'Demo: audit export times out past 60 days', body: 'The PDF export spins and then fails when I pick a 90 day range.', channel: 'email', priority: 'high' }).id;
  addMessage(ctx, actor, tv, t1, { body: 'Thanks, we reproduced it with a 90 day range and are looking at the export job.', author: 'team' });
  const t2 = createTicket(ctx, actor, tv, { subject: 'Demo: how do I add a second QA user?', body: 'I want my colleague to see the batch records too.', channel: 'form', priority: 'normal' }).id;
  const supportAgent = get(ctx.db, 'SELECT id FROM agents WHERE venture_id=? AND role=?', tv, 'sales');
  if (supportAgent) { const dr = draftReply(ctx, { type: 'agent', id: supportAgent.id }, tv, t2, { body: 'You can invite a colleague from Settings. This reply is a draft: nothing in this build can send it.' }); void dr; }
  const t3 = createTicket(ctx, actor, tv, { subject: 'Demo: invoice copy for October', body: 'Could you resend the October invoice?', channel: 'email', priority: 'low' }).id;
  addMessage(ctx, actor, tv, t3, { body: 'Resent it to the billing address on file.', author: 'team' });
  setTicketStatus(ctx, actor, tv, t3, { status: 'resolved' });
  // Backdate the demo tickets so the response-time medians have something real to measure.
  const at = (daysAgo, hour) => `${addDays(today, -daysAgo)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const shift = (tid, createdAt, replyAt, resolvedAt) => {
    run(ctx.db, 'UPDATE tickets SET created_at=?, first_response_at=?, resolved_at=?, updated_at=? WHERE id=?', createdAt, replyAt, resolvedAt ?? null, replyAt ?? createdAt, tid);
    const msgs = all(ctx.db, 'SELECT id FROM ticket_messages WHERE ticket_id=? ORDER BY at', tid);
    if (msgs[0]) run(ctx.db, 'UPDATE ticket_messages SET at=? WHERE id=?', createdAt, msgs[0].id);
    if (msgs[1] && replyAt) run(ctx.db, 'UPDATE ticket_messages SET at=? WHERE id=?', replyAt, msgs[1].id);
  };
  shift(t1, at(3, 9), at(3, 14), null);
  shift(t2, at(1, 11), null, null);
  shift(t3, at(6, 10), at(6, 12), at(5, 12));
  void markSentByHand;

  // One real level-3 policy, so the Agent Control Room shows what a policy looks like in force.
  const pmAgent = get(ctx.db, 'SELECT * FROM agents WHERE venture_id=? AND role=?', ventures.trace.id, 'product_manager');
  if (pmAgent) {
    updateAgent(ctx, actor, pmAgent.id, { autonomy_level: 3 });
    createPolicy(ctx, actor, { agent_id: pmAgent.id, tool_name: 'aicompany.submit_brief', name: 'Demo: small build requests',
      reason: 'Demo policy. Small, budgeted build requests this agent already runs weekly.',
      max_per_day: 2, max_amount_cents: 50000, max_spend_cents_per_month: 150000, expires_on: addDays(today, 45) });
  }

  // Campaigns with real tagged spend and real attribution, so the numbers are computed not typed.
  const camp1 = createCampaign(ctx, actor, tv, { name: 'Demo: QA newsletter', objective: 'Reach QA leads in regulated food production.', channel: 'content', currency: 'USD', budget_cents: 60000, starts_on: addDays(today, -40) }).id;
  setCampaignStatus(ctx, actor, tv, camp1, 'running');
  addExpense(ctx, actor, tv, { category: 'marketing', amount_cents: 24000, currency: 'USD', occurred_on: addDays(today, -30), description: 'Demo: newsletter sponsorship', campaign_id: camp1 }, { is_demo: 1 });
  addExpense(ctx, actor, tv, { category: 'marketing', amount_cents: 12000, currency: 'USD', occurred_on: addDays(today, -10), description: 'Demo: second placement', campaign_id: camp1 }, { is_demo: 1 });
  addResult(ctx, actor, tv, camp1, { metric: 'reach', value: 4200, measured_on: addDays(today, -9), source_note: 'Demo: figure from the newsletter owner' });
  addResult(ctx, actor, tv, camp1, { metric: 'replies', value: 9, measured_on: addDays(today, -9), source_note: 'Demo: counted by hand in the shared inbox' });
  const camp2 = createCampaign(ctx, actor, tv, { name: 'Demo: Food safety trade fair', objective: 'Meet QA leads in person.', channel: 'events', currency: 'USD', budget_cents: 150000, starts_on: addDays(today, -20), ends_on: addDays(today, -18) }).id;
  setCampaignStatus(ctx, actor, tv, camp2, 'running');
  setCampaignStatus(ctx, actor, tv, camp2, 'finished', addDays(today, -18));
  addExpense(ctx, actor, tv, { category: 'marketing', amount_cents: 165000, currency: 'USD', occurred_on: addDays(today, -20), description: 'Demo: stand and travel', campaign_id: camp2 }, { is_demo: 1 });
  addResult(ctx, actor, tv, camp2, { metric: 'meetings', value: 12, measured_on: addDays(today, -18), source_note: 'Demo: counted from the sign-up sheet' });
  attributeContact(ctx, actor, tv, c1, camp1);
  attributeContact(ctx, actor, tv, c3, camp2);

  // A recurring workflow, run once, so Operations shows a real run rather than an empty shell.
  const opsAgent = get(ctx.db, 'SELECT * FROM agents WHERE venture_id=? AND role=?', ventures.trace.id, 'general_manager');
  if (opsAgent) {
    const wf = createWorkflow(ctx, actor, ventures.trace.id, {
      name: 'Demo: Monday review', description: 'The weekly operating rhythm for this venture.', cadence: 'weekly', auto_start: false,
      steps: [
        { title: 'Read the venture summary', agent_id: opsAgent.id, tool_name: 'venture.read_summary' },
        { title: 'Generate the weekly report', agent_id: opsAgent.id, tool_name: 'report.weekly_generate' },
        { title: 'Read the report and set next week\u2019s priorities', assignee_user_id: founder.id, due_days: 1 },
      ],
    });
    startRun(ctx, actor, ventures.trace.id, wf.id, { note: 'Demo run' });
  }

  const u = createUser(ctx, { email: 'demo.marketing@local', name: 'Demo Marketer', role: 'member' });
  run(ctx.db, 'UPDATE users SET is_demo=1 WHERE id=?', u.user.id);
  // Capital and gates. RouteWise is the interesting case: it sits at validation
  // with a criterion it has not met and a date that has gone, which is exactly
  // the situation a studio has to decide about rather than drift through.
  const allocFor = (v, cents, start, end, note) => {
    const a = allocate(ctx, actor, v.id, { amount_cents: cents, currency: 'USD', period_start: start, period_end: end, note });
    run(ctx.db, 'UPDATE allocations SET is_demo=1 WHERE id=?', a.id);
  };
  const half = (d) => new Date(ctx.now().getTime() + d * 864e5).toISOString().slice(0, 10);
  allocFor(ventures.trace, 6000000, half(-120), half(60), 'Demo: operating budget through the pilot push');
  allocFor(ventures.ledger, 3000000, half(-90), half(90), 'Demo: keep-the-lights-on budget');
  allocFor(ventures.route, 1500000, half(-60), half(30), 'Demo: validation budget');

  const criterion = (v, body, judge = null) => {
    const c = createCriterion(ctx, actor, v.id, body);
    run(ctx.db, 'UPDATE criteria SET is_demo=1 WHERE id=?', c.id);
    if (judge) judgeCriterion(ctx, actor, c.id, judge);
    return c;
  };
  criterion(ventures.trace, { stage: 'operating', title: 'Demo: ten paying customers', measure: 'paying_customers', target_value: 10 });
  criterion(ventures.trace, { stage: 'operating', title: 'Demo: MRR above $500', measure: 'mrr_cents', target_value: 50000 });
  criterion(ventures.ledger, { stage: 'operating', title: 'Demo: MRR above $2,000', measure: 'mrr_cents', target_value: 200000 });
  criterion(ventures.route, { stage: 'validation', title: 'Demo: eight customer interviews', measure: 'customer_interviews', target_value: 8, due_on: half(-10) });
  criterion(ventures.route, { stage: 'validation', title: 'Demo: one paid pilot agreed', measure: 'won_deals', target_value: 1, due_on: half(-10) });
  criterion(ventures.route, { stage: 'validation', title: 'Demo: couriers describe the problem unprompted', measure: 'judgement' },
    { judged: 'met', note: 'Demo: four of six interviewees raised route rework before being asked about it.' });

  // One recorded review, so the decision log is not empty on a first look.
  const firstReview = decide(ctx, actor, ventures.ledger.id, {
    kind: 'portfolio_review', decision: 'hold',
    rationale: 'Demo: churn is the only thing that matters here this quarter. Holding spend flat until the retention work lands.',
    acknowledge_unmet: true,
  });
  run(ctx.db, 'UPDATE venture_decisions SET is_demo=1 WHERE id=?', firstReview.id);

  // Suppliers. Three of these are bought by more than one venture, which is
  // what makes the portfolio's shared-capability question answerable.
  const supplier = (v, name, category, billing, cents, extra = {}) => {
    const r = createVendor(ctx, actor, v.id, { name, category, billing, ...(cents == null ? {} : { cost_cents: cents, currency: 'USD' }), ...extra });
    run(ctx.db, 'UPDATE vendors SET is_demo=1 WHERE id=?', r.id);
    return r;
  };
  supplier(ventures.trace, 'Stripe', 'payments', 'usage', null, { purpose: 'Demo: subscription billing' });
  supplier(ventures.trace, 'Vercel', 'hosting', 'monthly', 2000, { purpose: 'Demo: app hosting' });
  supplier(ventures.trace, 'Anthropic', 'ai_model', 'usage', null, { purpose: 'Demo: agent model calls' });
  supplier(ventures.trace, 'Linear', 'other', 'monthly', 1600, { purpose: 'Demo: issue tracking' });
  supplier(ventures.ledger, 'Stripe', 'payments', 'usage', null, { purpose: 'Demo: card payments' });
  supplier(ventures.ledger, 'Vercel', 'hosting', 'monthly', 2000, { purpose: 'Demo: marketing site' });
  supplier(ventures.ledger, 'Anthropic', 'ai_model', 'usage', null, { purpose: 'Demo: agent model calls' });
  supplier(ventures.ledger, 'Xero', 'accounting', 'annual', 42000, { purpose: 'Demo: bookkeeping' });
  supplier(ventures.route, 'Anthropic', 'ai_model', 'usage', null, { purpose: 'Demo: agent model calls' });
  supplier(ventures.route, 'Mapbox', 'data', 'monthly', 9900, { purpose: 'Demo: route geometry' });
  supplier(ventures.route, 'Vercel', 'hosting', 'monthly', 2000, { purpose: 'Demo: pilot app' });

  addMember(ctx, SYSTEM, ventures.trace.id, u.user.id, 'marketing');
  audit(ctx, { actor: SYSTEM, action: 'seed.demo', detail: { ventures: 3 } });
  run(ctx.db, 'INSERT OR REPLACE INTO integrations (kind, mode, config_json, updated_at) VALUES (?,?,?,?)', 'ai_company', 'mock', json({ base_url: null }), ctx.iso());
  return { skipped: false, demo_member_token: u.token };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ctx, founderToken } = bootstrap({ path: process.env.VENTURE_OS_DB || 'venture-os.db' });
  const out = await seedDemo(ctx);
  if (out.skipped) console.log('Database already has ventures. Seed skipped.');
  else {
    console.log('Demo data created (all flagged is_demo).');
    if (founderToken) console.log(`Founder token: ${founderToken}`);
    console.log(`Demo collaborator (marketing role, TraceBatch only) token: ${out.demo_member_token}`);
  }
}
