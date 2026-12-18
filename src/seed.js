import { fileURLToPath } from 'node:url';
import { bootstrap } from './app.js';
import { get, run, id, json } from './db.js';
import { createVenture } from './ventures.js';
import { createTask } from './tasks.js';
import { addRevenue, addExpense } from './finance.js';
import { createUser, addMember } from './auth.js';
import { addDays, dayOf } from './reports.js';
import { tick } from './runtime.js';
import { audit } from './audit.js';
import { SYSTEM } from './context.js';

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
  const ev = (v, claim, kind, conf, note) => run(ctx.db, 'INSERT INTO evidence (id,venture_id,claim,kind,source_note,observed_on,confidence,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)', id(), v.id, claim, kind, note, addDays(today, -3), conf, 'demo', ctx.iso());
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

  const u = createUser(ctx, { email: 'demo.marketing@local', name: 'Demo Marketer', role: 'member' });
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
