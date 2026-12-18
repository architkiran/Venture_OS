import { z } from 'zod';
import { all, get, run, id, json, parse } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';
import { dayOf } from './reports.js';

export const MAX_POLICY_DAYS = 365;

/** A tool that commits money says where the money is. Nothing else guesses at a field name. */
export const amountOf = (tool, input) => { const n = tool?.amountOf?.(input ?? {}); return Number.isInteger(n) ? n : null; };

export const PolicyInput = z.object({
  agent_id: z.string().min(1),
  tool_name: z.string().min(1),
  name: z.string().min(3).max(140),
  reason: z.string().min(10).max(1000),
  max_per_day: z.number().int().min(1).max(500),
  max_amount_cents: z.number().int().min(0).optional(),
  max_spend_cents_per_month: z.number().int().min(0).optional(),
  allowed_values: z.record(z.array(z.string().max(200)).min(1).max(50)).optional(),
  starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  expires_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const days = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);

/**
 * A policy is the only thing that makes level 3 differ from level 2. It is a named, dated, founder-signed
 * grant for one agent to run one tool inside explicit limits. Three rules keep it from becoming autonomy creep:
 * high-impact tools can never be covered, every policy expires, and every use is counted and audited.
 */
export function createPolicy(ctx, actor, body) {
  const b = PolicyInput.parse(body);
  const agent = get(ctx.db, 'SELECT * FROM agents WHERE id=?', b.agent_id);
  if (!agent) throw notFound('Agent not found');
  if (agent.status === 'retired') throw conflict('That agent is retired');
  const tool = ctx.tools[b.tool_name];
  if (!tool) throw bad('Unknown tool');
  if (tool.impact === 'high') throw bad('High-impact actions always need a human decision. No policy can cover them.');
  if (!parse(agent.tools_json, []).includes(b.tool_name)) throw bad(`Add ${b.tool_name} to the agent's tools before writing a policy for it`);
  const today = dayOf(ctx.iso());
  const starts = b.starts_on ?? today;
  if (days(today, b.expires_on) <= 0) throw bad('The expiry date must be in the future');
  if (days(starts, b.expires_on) > MAX_POLICY_DAYS) throw bad(`A policy may run for at most ${MAX_POLICY_DAYS} days. Renew it deliberately instead.`);
  if (tool.scope === 'venture' && !agent.venture_id) throw bad('A venture-scoped tool needs a venture agent');
  const pid = id();
  run(ctx.db, `INSERT INTO policies (id,venture_id,agent_id,tool_name,name,reason,max_per_day,max_amount_cents,max_spend_cents_per_month,allowed_values_json,starts_on,expires_on,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    pid, agent.venture_id, agent.id, b.tool_name, b.name, b.reason, b.max_per_day, b.max_amount_cents ?? null, b.max_spend_cents_per_month ?? null,
    b.allowed_values ? json(b.allowed_values) : null, starts, b.expires_on, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: agent.venture_id, action: 'policy.created', entity_type: 'policy', entity_id: pid,
    detail: { agent_id: agent.id, tool: b.tool_name, max_per_day: b.max_per_day, expires_on: b.expires_on, impact: tool.impact } });
  return { id: pid, effective: agent.autonomy_level >= 3, note: agent.autonomy_level >= 3 ? null : `Agent "${agent.name}" is at level ${agent.autonomy_level}. This policy does nothing until you raise it to level 3.` };
}

export function revokePolicy(ctx, actor, policyId, reason) {
  const p = get(ctx.db, 'SELECT * FROM policies WHERE id=?', policyId);
  if (!p) throw notFound('Policy not found');
  if (p.status !== 'active') throw conflict('That policy is already revoked');
  if (!reason || reason.trim().length < 3) throw bad('Say why it is being revoked');
  run(ctx.db, `UPDATE policies SET status='revoked', revoked_at=?, revoked_by=?, revoke_reason=? WHERE id=?`, ctx.iso(), actor.id ?? 'system', reason, p.id);
  audit(ctx, { actor, venture_id: p.venture_id, action: 'policy.revoked', entity_type: 'policy', entity_id: p.id, detail: { reason, tool: p.tool_name } });
  return { ok: true };
}

const monthStart = (iso) => iso.slice(0, 7) + '-01T00:00:00.000Z';

/**
 * Returns the first policy that covers this exact action, or the reason none did.
 * The reason is attached to the approval so the founder sees which limit sent it back to them.
 */
export function matchPolicy(ctx, { agent, tool, input, ventureId }) {
  const amount = amountOf(tool, input);
  if (agent.autonomy_level < 3) return { reason: `agent is at level ${agent.autonomy_level}` };
  if (tool.impact === 'high') return { reason: 'high-impact actions always need a human decision' };
  const today = dayOf(ctx.iso());
  const candidates = all(ctx.db, `SELECT * FROM policies WHERE agent_id=? AND tool_name=? AND status='active' ORDER BY created_at`, agent.id, tool.name);
  if (!candidates.length) return { reason: 'no policy covers this tool' };
  const reasons = [];
  for (const p of candidates) {
    if (p.venture_id !== (ventureId ?? null)) { reasons.push('policy belongs to another venture'); continue; }
    if (today < p.starts_on) { reasons.push(`policy "${p.name}" starts on ${p.starts_on}`); continue; }
    if (today > p.expires_on) { reasons.push(`policy "${p.name}" expired on ${p.expires_on}`); continue; }
    const allowed = parse(p.allowed_values_json, null);
    let fieldFail = null;
    if (allowed) {
      for (const [field, values] of Object.entries(allowed)) {
        const v = input?.[field];
        const list = Array.isArray(v) ? v : [v];
        if (v === undefined || list.some((x) => !values.includes(String(x)))) { fieldFail = `${field} is outside the approved values in "${p.name}"`; break; }
      }
    }
    if (fieldFail) { reasons.push(fieldFail); continue; }
    if (p.max_amount_cents !== null && (amount === null || amount > p.max_amount_cents)) { reasons.push(`amount is above the per-action limit in "${p.name}"`); continue; }
    const usedToday = get(ctx.db, `SELECT COUNT(*) n FROM policy_uses WHERE policy_id=? AND at>=?`, p.id, today + 'T00:00:00.000Z').n;
    if (usedToday >= p.max_per_day) { reasons.push(`"${p.name}" has used its ${p.max_per_day} runs for today`); continue; }
    if (p.max_spend_cents_per_month !== null) {
      const spent = get(ctx.db, `SELECT COALESCE(SUM(amount_cents),0) s FROM policy_uses WHERE policy_id=? AND at>=?`, p.id, monthStart(ctx.iso())).s;
      if (spent + (amount ?? 0) > p.max_spend_cents_per_month) { reasons.push(`"${p.name}" has reached its monthly spending limit`); continue; }
    }
    return { policy: p, amount_cents: amount ?? 0 };
  }
  return { reason: reasons[0] ?? 'no policy covers this action' };
}

export function recordUse(ctx, actor, policy, task, amountCents = 0) {
  run(ctx.db, 'INSERT INTO policy_uses (id,policy_id,task_id,venture_id,at,amount_cents) VALUES (?,?,?,?,?,?)', id(), policy.id, task.id, task.venture_id, ctx.iso(), amountCents);
  audit(ctx, { actor, venture_id: task.venture_id, action: 'policy.applied', entity_type: 'policy', entity_id: policy.id,
    detail: { task_id: task.id, tool: policy.tool_name, policy_name: policy.name, amount_cents: amountCents } });
}

export function policyView(ctx, p) {
  const today = dayOf(ctx.iso());
  const usedToday = get(ctx.db, `SELECT COUNT(*) n FROM policy_uses WHERE policy_id=? AND at>=?`, p.id, today + 'T00:00:00.000Z').n;
  const spentMonth = get(ctx.db, `SELECT COALESCE(SUM(amount_cents),0) s FROM policy_uses WHERE policy_id=? AND at>=?`, p.id, monthStart(ctx.iso())).s;
  const total = get(ctx.db, `SELECT COUNT(*) n, MAX(at) last FROM policy_uses WHERE policy_id=?`, p.id);
  const expired = today > p.expires_on;
  return {
    ...p, allowed_values: parse(p.allowed_values_json, null), allowed_values_json: undefined,
    used_today: usedToday, spent_this_month_cents: spentMonth, total_uses: total.n, last_used_at: total.last,
    effective: p.status === 'active' && !expired && today >= p.starts_on,
    state: p.status === 'revoked' ? 'revoked' : expired ? 'expired' : today < p.starts_on ? 'scheduled' : 'active',
    days_left: p.status === 'active' && !expired ? days(today, p.expires_on) : null,
  };
}

export function listPolicies(ctx, { ventureIds = null, agentId = null } = {}) {
  const where = ['1=1']; const args = [];
  if (agentId) { where.push('agent_id=?'); args.push(agentId); }
  if (ventureIds) {
    if (!ventureIds.length) return [];
    where.push(`(venture_id IS NULL OR venture_id IN (${ventureIds.map(() => '?').join(',')}))`);
    args.push(...ventureIds);
  }
  return all(ctx.db, `SELECT * FROM policies WHERE ${where.join(' AND ')} ORDER BY status, created_at DESC`, ...args).map((p) => policyView(ctx, p));
}

/** What the Agent Control Room needs to avoid implying an agent has powers it does not have. */
export function agentPolicySummary(ctx, agent) {
  const ps = listPolicies(ctx, { agentId: agent.id });
  const live = ps.filter((p) => p.effective);
  return {
    policies: ps.length, effective: live.length, tools: live.map((p) => p.tool_name),
    warning: agent.autonomy_level >= 3 && !live.length
      ? 'This agent is at level 3 but has no policy in force, so it behaves exactly as level 2.'
      : agent.autonomy_level < 3 && ps.some((p) => p.status === 'active')
        ? `This agent has ${ps.filter((p) => p.status === 'active').length} policy(ies) that do nothing below level 3.`
        : null,
  };
}
