import { z } from 'zod';
import { all, get, run, id, json, parse, tx } from './db.js';
import { audit } from './audit.js';
import { agentPolicySummary } from './policies.js';
import { bad, conflict, notFound } from './context.js';
import { STAGES, STATUSES, INTAKE_FIELDS, VENTURE_AGENT_ROLES, PORTFOLIO_AGENT_ROLES } from './domain.js';
import { createTask } from './tasks.js';

export const VentureInput = z.object({
  name: z.string().min(2).max(80), description: z.string().max(1000).default(''), industry: z.string().max(100).optional(),
  target_customer: z.string().max(200).optional(), geography: z.string().max(100).optional(), primary_objective: z.string().max(300).optional(),
  base_currency: z.string().regex(/^[A-Z]{3}$/).default('USD'), monthly_budget_cents: z.number().int().nonnegative().default(0),
  agent_roles: z.array(z.string()).default([]),
});

export function createVenture(ctx, actor, raw, { is_demo = 0, stage = 'intake', status = 'research', intake = null, unknowns = [] } = {}) {
  const v = VentureInput.parse(raw);
  for (const r of v.agent_roles) if (!VENTURE_AGENT_ROLES[r]) throw bad(`Unknown agent role ${r}`);
  const vid = id();
  tx(ctx.db, () => {
    const now = ctx.iso();
    run(ctx.db, `INSERT INTO ventures (id,name,description,industry,target_customer,geography,stage,status,primary_objective,base_currency,monthly_budget_cents,intake_json,unknowns_json,is_demo,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      vid, v.name, v.description, v.industry ?? null, v.target_customer ?? null, v.geography ?? null, stage, status, v.primary_objective ?? null, v.base_currency, v.monthly_budget_cents, intake ? json(intake) : null, json(unknowns), is_demo, actor.id, now, now);
    audit(ctx, { actor, venture_id: vid, action: 'venture.created', entity_type: 'venture', entity_id: vid, detail: { name: v.name, is_demo } });
    for (const r of v.agent_roles) createAgent(ctx, actor, vid, { role: r });
  });
  return get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid);
}

/** Intake accepts incomplete answers. Missing fields become explicit unknowns and seed research tasks. Nothing is invented. */
export function intakeVenture(ctx, actor, raw) {
  const schema = z.object({ name: z.string().min(2), ...Object.fromEntries(INTAKE_FIELDS.map((f) => [f, z.string().max(2000).optional()])) });
  const i = schema.parse(raw);
  const unknowns = INTAKE_FIELDS.filter((f) => !i[f]?.trim());
  const venture = createVenture(ctx, actor, {
    name: i.name, description: i.problem ?? '', industry: i.industry, target_customer: i.customer, geography: i.geography,
    primary_objective: 'Establish whether the problem is real and painful enough that customers will pay.',
    agent_roles: ['general_manager', 'market_research'],
  }, { stage: 'research', status: 'research', intake: i, unknowns });
  const tasks = [];
  tasks.push(createTask(ctx, actor, { venture_id: venture.id, title: 'Customer discovery: confirm buyer, problem frequency and willingness to pay', description: 'Needs real conversations with prospective customers. No agent can supply this evidence.', priority: 2, assigned_user_id: actor.id }));
  for (const u of unknowns) tasks.push(createTask(ctx, actor, { venture_id: venture.id, title: `Resolve unknown: ${u.replace(/_/g, ' ')}`, description: 'Left blank at intake. Research it or ask the founder.', priority: 3, assigned_user_id: actor.id }));
  return { venture, unknowns, tasks: tasks.map((t) => t.id) };
}

export function updateVenture(ctx, actor, vid, patch) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid);
  if (!v) throw notFound('Venture not found');
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'stage')) {
    throw conflict('A stage is the result of a decision, not a field. Record the decision at /ventures/:id/decisions and the stage follows from it.');
  }
  const p = z.object({ name: z.string().min(2).optional(), description: z.string().optional(), status: z.enum(STATUSES).optional(),
    primary_objective: z.string().optional(), monthly_budget_cents: z.number().int().nonnegative().optional(), max_open_tasks: z.number().int().min(1).max(500).optional() }).parse(patch);
  if (v.status === 'archived' && p.status && p.status !== 'archived') throw conflict('Archived ventures cannot be reopened in the MVP');
  const keys = Object.keys(p);
  if (!keys.length) throw bad('Nothing to update');
  run(ctx.db, `UPDATE ventures SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at=? WHERE id=?`, ...keys.map((k) => p[k]), ctx.iso(), vid);
  if (p.status === 'archived' || p.status === 'paused') {
    for (const t of all(ctx.db, `SELECT id FROM tasks WHERE venture_id=? AND status IN ('created','planned','awaiting_approval')`, vid)) if (p.status === 'archived') run(ctx.db, `UPDATE tasks SET status='cancelled', updated_at=?, finished_at=? WHERE id=?`, ctx.iso(), ctx.iso(), t.id);
  }
  audit(ctx, { actor, venture_id: vid, action: 'venture.updated', entity_type: 'venture', entity_id: vid, detail: { from: Object.fromEntries(keys.map((k) => [k, v[k]])), to: p } });
  return get(ctx.db, 'SELECT * FROM ventures WHERE id=?', vid);
}

export function createAgent(ctx, actor, ventureId, { role, name, objective, autonomy_level, tools, monthly_budget_cents = 0 }) {
  const preset = (ventureId ? VENTURE_AGENT_ROLES : PORTFOLIO_AGENT_ROLES)[role];
  if (!preset && !(name && objective && tools)) throw bad(`Unknown role ${role}. Provide name, objective and tools for a custom agent.`);
  const level = autonomy_level ?? preset?.level ?? 0;
  if (level < 0 || level > 4) throw bad('autonomy_level must be 0-4');
  const aid = id();
  const now = ctx.iso();
  run(ctx.db, `INSERT INTO agents (id,venture_id,name,role,objective,autonomy_level,tools_json,monthly_budget_cents,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    aid, ventureId, name ?? preset.name, role, objective ?? preset.objective, level, json(tools ?? preset.tools), monthly_budget_cents, now, now);
  audit(ctx, { actor, venture_id: ventureId, action: 'agent.created', entity_type: 'agent', entity_id: aid, detail: { role, autonomy_level: level } });
  return get(ctx.db, 'SELECT * FROM agents WHERE id=?', aid);
}

/** Only the founder can call this (enforced in the route). Level changes are always audited. */
export function updateAgent(ctx, actor, aid, patch) {
  const a = get(ctx.db, 'SELECT * FROM agents WHERE id=?', aid);
  if (!a) throw notFound('Agent not found');
  const p = z.object({ status: z.enum(['idle', 'paused', 'retired']).optional(), autonomy_level: z.number().int().min(0).max(4).optional(),
    monthly_budget_cents: z.number().int().nonnegative().optional(), max_concurrent: z.number().int().min(1).max(10).optional(), rate_limit_per_hour: z.number().int().min(1).max(1000).optional(),
    tools: z.array(z.string()).optional() }).parse(patch);
  if (a.status === 'retired') throw conflict('Retired agents cannot be changed');
  const { tools, ...cols } = p;
  const entries = Object.entries(cols);
  if (tools) entries.push(['tools_json', json(tools)]);
  if (!entries.length) throw bad('Nothing to update');
  run(ctx.db, `UPDATE agents SET ${entries.map(([k]) => `${k}=?`).join(',')}, updated_at=? WHERE id=?`, ...entries.map(([, v]) => v), ctx.iso(), aid);
  const action = p.autonomy_level !== undefined && p.autonomy_level !== a.autonomy_level ? 'agent.autonomy_changed' : p.status ? `agent.${p.status}` : 'agent.updated';
  audit(ctx, { actor, venture_id: a.venture_id, action, entity_type: 'agent', entity_id: aid, detail: { from: { status: a.status, autonomy_level: a.autonomy_level }, to: p } });
  return get(ctx.db, 'SELECT * FROM agents WHERE id=?', aid);
}

export const agentView = (ctx, a) => {
  const stats = get(ctx.db, `SELECT SUM(status='completed') ok, SUM(status='failed') fail FROM tasks WHERE agent_id=?`, a.id);
  const current = get(ctx.db, `SELECT id,title FROM tasks WHERE agent_id=? AND status='running' LIMIT 1`, a.id);
  const lastTool = get(ctx.db, 'SELECT MAX(started_at) m FROM tool_calls WHERE agent_id=?', a.id)?.m ?? null;
  const spend = get(ctx.db, `SELECT COALESCE(SUM(cost_cents),0) c FROM model_usage WHERE agent_id=? AND at>=?`, a.id, ctx.iso().slice(0, 7) + '-01').c;
  return { ...a, tools: parse(a.tools_json, []), tools_json: undefined, completed_tasks: stats.ok ?? 0, failed_tasks: stats.fail ?? 0, current_task: current ?? null,
    last_activity: lastTool, spend_cents_month: spend, policy: agentPolicySummary(ctx, a),
    runtime_note: 'Runs only while tasks are queued and the server is up. Not a persistent background process.' };
};
