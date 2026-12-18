import { z } from 'zod';
import { all, get, run, id, json, parse, tx } from './db.js';
import { audit } from './audit.js';
import { bad, conflict, forbidden, notFound, userActor, agentActor } from './context.js';
import { TASK_TRANSITIONS, OPEN_STATUSES, decide, MAX_DELEGATION_DEPTH, MAX_CHILDREN_PER_TASK } from './domain.js';
import { matchPolicy, recordUse, amountOf } from './policies.js';

export const ApprovalContext = z.object({
  rationale: z.string().min(3), expected_benefit: z.string().min(3), downside: z.string().min(3),
  est_cost_cents: z.number().int().nonnegative().default(0), currency: z.string().length(3).default('USD'),
  reversible: z.boolean().nullable().default(null), evidence: z.array(z.string()).default([]),
});

export const TaskInput = z.object({
  venture_id: z.string().nullable().default(null), title: z.string().min(1).max(200), description: z.string().max(4000).default(''),
  agent_id: z.string().nullable().default(null), assigned_user_id: z.string().nullable().default(null),
  priority: z.number().int().min(1).max(5).default(3), tool_name: z.string().nullable().default(null),
  tool_input: z.record(z.any()).default({}), depends_on: z.array(z.string()).default([]), parent_task_id: z.string().nullable().default(null),
  due_at: z.string().nullable().default(null), idempotency_key: z.string().max(120).nullable().default(null),
  max_attempts: z.number().int().min(1).max(5).default(2), timeout_ms: z.number().int().min(500).max(120000).default(15000),
  approval: ApprovalContext.partial().optional(), require_approval: z.boolean().default(false),
});

export const getTask = (ctx, tid) => get(ctx.db, 'SELECT * FROM tasks WHERE id=?', tid);

export function taskLog(ctx, taskId, level, message, data) {
  run(ctx.db, 'INSERT INTO task_logs (id,task_id,at,level,message,data_json) VALUES (?,?,?,?,?,?)', id(), taskId, ctx.iso(), level, message, data ? json(data) : null);
}

export function transition(ctx, taskId, to, actor, note = '', patch = {}) {
  const t = getTask(ctx, taskId);
  if (!t) throw notFound('Task not found');
  if (!TASK_TRANSITIONS[t.status]?.includes(to)) throw conflict(`Illegal task transition ${t.status} -> ${to}`);
  const now = ctx.iso();
  const sets = ['status=?', 'updated_at=?'];
  const vals = [to, now];
  if (to === 'running') { sets.push('started_at=?', 'attempt=attempt+1', 'error=NULL'); vals.push(now); }
  if (['completed', 'failed', 'cancelled'].includes(to)) { sets.push('finished_at=?'); vals.push(now); }
  for (const [k, v] of Object.entries(patch)) { sets.push(`${k}=?`); vals.push(v); }
  run(ctx.db, `UPDATE tasks SET ${sets.join(',')} WHERE id=?`, ...vals, taskId);
  taskLog(ctx, taskId, to === 'failed' ? 'error' : 'info', `${t.status} -> ${to}${note ? ': ' + note : ''}`);
  audit(ctx, { actor, venture_id: t.venture_id, action: `task.${to}`, entity_type: 'task', entity_id: taskId, detail: { from: t.status, note } });
  return getTask(ctx, taskId);
}

function notify(ctx, kind, message, task) {
  run(ctx.db, 'INSERT INTO notifications (id,user_id,venture_id,kind,message,entity_type,entity_id,created_at) VALUES (?,?,?,?,?,?,?,?)', id(), null, task.venture_id, kind, message, 'task', task.id, ctx.iso());
}
export { notify };

export function openTaskCount(ctx, ventureId) {
  return get(ctx.db, `SELECT COUNT(*) n FROM tasks WHERE venture_id=? AND status IN (${OPEN_STATUSES.map(() => '?').join(',')})`, ventureId, ...OPEN_STATUSES).n;
}

/** Evaluate policy for a planned task and move it to queued or awaiting_approval. */
function route(ctx, actor, task, ap, creatorIsUser) {
  if (!task.tool_name) { transition(ctx, task.id, 'queued', actor, 'manual task'); return; }
  const tool = ctx.tools[task.tool_name];
  const agent = get(ctx.db, 'SELECT * FROM agents WHERE id=?', task.agent_id);
  const toolInput = parse(task.tool_input_json, {});
  let verdict = decide(agent.autonomy_level, tool.impact);
  let policy = null;
  let policyNote = null;
  if (task.approval_required_flag) {
    if (verdict === 'allow') verdict = 'approve';
    policyNote = 'This task was marked as needing approval, so no policy was considered.';
  } else if (verdict === 'approve') {
    const m = matchPolicy(ctx, { agent, tool, input: toolInput, ventureId: task.venture_id });
    if (m.policy) { policy = m.policy; verdict = 'allow'; policyNote = `Covered by policy "${m.policy.name}".`; }
    else policyNote = `No policy covered this: ${m.reason}.`;
  }
  if (verdict === 'deny') {
    transition(ctx, task.id, 'cancelled', actor, `denied: agent autonomy level ${agent.autonomy_level} cannot run ${tool.impact} tool ${tool.name}`);
    throw forbidden(`Agent "${agent.name}" (level ${agent.autonomy_level}) is not permitted to run ${tool.name}`);
  }
  if (verdict === 'allow') {
    if (policy) recordUse(ctx, actor, policy, task, amountOf(tool, toolInput) ?? 0);
    transition(ctx, task.id, 'queued', actor, policy ? `allowed by policy "${policy.name}" (${policy.id})` : `auto-allowed at level ${agent.autonomy_level}`);
    return;
  }
  const parsed = ApprovalContext.safeParse(creatorIsUser ? { rationale: 'Instructed directly by the founder.', expected_benefit: 'As specified by the founder.', downside: 'As specified by the founder.', ...ap } : ap ?? {});
  if (!parsed.success) {
    transition(ctx, task.id, 'cancelled', actor, 'approval context missing');
    throw bad('This action needs approval. Provide rationale, expected_benefit and downside.', { issues: parsed.error.issues.map((i) => i.path.join('.')) });
  }
  const a = parsed.data;
  const aid = id();
  run(ctx.db, `INSERT INTO approvals (id,venture_id,task_id,agent_id,action_summary,rationale,expected_benefit,downside,est_cost_cents,currency,payload_json,reversible,evidence_json,policy_note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    aid, task.venture_id, task.id, task.agent_id, tool.describe(toolInput), a.rationale, a.expected_benefit, a.downside, a.est_cost_cents, a.currency,
    json({ tool_name: task.tool_name, tool_input: toolInput, venture_id: task.venture_id }), (a.reversible ?? tool.reversible ?? null) === null ? null : (a.reversible ?? tool.reversible) ? 1 : 0, json(a.evidence), policyNote, ctx.iso());
  transition(ctx, task.id, 'awaiting_approval', actor, `approval ${aid} requested (${verdict}, ${tool.impact})`);
  audit(ctx, { actor, venture_id: task.venture_id, action: 'approval.requested', entity_type: 'approval', entity_id: aid, detail: { task_id: task.id, tool: tool.name } });
  notify(ctx, 'approval', `Approval needed: ${tool.describe(toolInput)}`, task);
}

export function createTask(ctx, actor, raw) {
  try { return createTaskInner(ctx, actor, raw); } catch (e) {
    if (e.status === 403) audit(ctx, { actor, venture_id: raw?.venture_id ?? null, action: 'task.denied', detail: { title: raw?.title, tool: raw?.tool_name, agent_id: raw?.agent_id, reason: e.message } });
    throw e;
  }
}

function createTaskInner(ctx, actor, raw) {
  const input = TaskInput.parse(raw);
  const creatorIsUser = actor.type === 'user';
  if (input.idempotency_key) {
    const ex = get(ctx.db, 'SELECT * FROM tasks WHERE venture_id IS ? AND idempotency_key=?', input.venture_id, input.idempotency_key);
    if (ex) return ex;
  }
  let venture = null;
  if (input.venture_id) {
    venture = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', input.venture_id);
    if (!venture) throw notFound('Venture not found');
    if (venture.status === 'archived') throw conflict('Venture is archived');
    if (openTaskCount(ctx, venture.id) >= venture.max_open_tasks) throw conflict(`Venture open task limit (${venture.max_open_tasks}) reached`);
  }
  let depth = 0;
  if (input.parent_task_id) {
    const p = getTask(ctx, input.parent_task_id);
    if (!p) throw notFound('Parent task not found');
    depth = p.depth + 1;
    if (depth > MAX_DELEGATION_DEPTH) throw conflict(`Delegation depth limit (${MAX_DELEGATION_DEPTH}) reached`);
    if (get(ctx.db, 'SELECT COUNT(*) n FROM tasks WHERE parent_task_id=?', p.id).n >= MAX_CHILDREN_PER_TASK) throw conflict(`A task may delegate at most ${MAX_CHILDREN_PER_TASK} subtasks`);
    if (p.venture_id !== input.venture_id) throw bad('Subtask must stay in the parent venture');
  }
  if (input.tool_name) {
    const tool = ctx.tools[input.tool_name];
    if (!tool) throw bad(`Unknown tool ${input.tool_name}`);
    if (!input.agent_id) throw bad('A task that runs a tool needs an agent');
    const parsed = tool.input.safeParse(input.tool_input);
    if (!parsed.success) throw bad(`Invalid input for ${tool.name}`, { issues: parsed.error.issues });
    input.tool_input = parsed.data;
    if (tool.scope === 'venture' && !input.venture_id) throw bad(`${tool.name} needs a venture`);
    if (tool.scope === 'portfolio' && input.venture_id) throw bad(`${tool.name} is portfolio-wide; omit venture_id`);
  }
  if (input.agent_id) {
    const a = get(ctx.db, 'SELECT * FROM agents WHERE id=?', input.agent_id);
    if (!a) throw notFound('Agent not found');
    if (a.status === 'retired') throw conflict('Agent is retired');
    if (a.venture_id && a.venture_id !== input.venture_id) throw forbidden('Agent is scoped to a different venture');
    if (input.tool_name && !parse(a.tools_json, []).includes(input.tool_name)) throw forbidden(`Agent "${a.name}" is not permitted to use ${input.tool_name}`);
  }
  for (const d of input.depends_on) {
    const dep = getTask(ctx, d);
    if (!dep) throw notFound(`Dependency ${d} not found`);
    if (dep.venture_id !== input.venture_id) throw bad('Dependencies must be in the same venture');
  }
  const tid = id();
  const now = ctx.iso();
  try { tx(ctx.db, () => {
    run(ctx.db, `INSERT INTO tasks (id,venture_id,parent_task_id,depth,title,description,agent_id,assigned_user_id,priority,tool_name,tool_input_json,due_at,source,max_attempts,timeout_ms,idempotency_key,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      tid, input.venture_id, input.parent_task_id, depth, input.title, input.description, input.agent_id, input.assigned_user_id, input.priority, input.tool_name,
      input.tool_name ? json(input.tool_input) : null, input.due_at, creatorIsUser ? 'founder' : actor.type, input.max_attempts, input.timeout_ms, input.idempotency_key, actor.id ?? 'system', now, now);
    for (const d of input.depends_on) run(ctx.db, 'INSERT INTO task_dependencies (task_id,depends_on_id) VALUES (?,?)', tid, d);
    audit(ctx, { actor, venture_id: input.venture_id, action: 'task.created', entity_type: 'task', entity_id: tid, detail: { title: input.title, tool: input.tool_name, agent_id: input.agent_id } });
    transition(ctx, tid, 'planned', actor, 'planned');
    const t = getTask(ctx, tid);
    t.approval_required_flag = input.require_approval;
    route(ctx, actor, t, input.approval, creatorIsUser);
  }); } catch (e) {
    if (e.status === 403 || e.status === 400) audit(ctx, { actor, venture_id: input.venture_id, action: 'task.rejected_at_creation', detail: { title: input.title, tool: input.tool_name, agent_id: input.agent_id, reason: e.message } });
    throw e;
  }
  return getTask(ctx, tid);
}

export function cancelTask(ctx, actor, tid, note = 'cancelled') {
  const t = getTask(ctx, tid);
  if (!t) throw notFound('Task not found');
  const out = transition(ctx, tid, 'cancelled', actor, note);
  run(ctx.db, `UPDATE approvals SET status='rejected', decision_note='Task cancelled', decided_at=? WHERE task_id=? AND status='pending'`, ctx.iso(), tid);
  return out;
}

export function retryTask(ctx, actor, tid) {
  const t = getTask(ctx, tid);
  if (!t) throw notFound('Task not found');
  if (t.status !== 'failed') throw conflict('Only failed tasks can be retried');
  return transition(ctx, tid, 'queued', actor, 'manual retry', { max_attempts: Math.max(t.max_attempts, t.attempt + 1) });
}

/** Reassigning re-evaluates policy against the new agent, so approval can never be inherited from another agent. */
export function reassignTask(ctx, actor, tid, { agent_id, assigned_user_id }) {
  const t = getTask(ctx, tid);
  if (!t) throw notFound('Task not found');
  if (!['planned', 'awaiting_approval', 'queued', 'failed'].includes(t.status)) throw conflict(`Cannot reassign a ${t.status} task`);
  if (agent_id) {
    const a = get(ctx.db, 'SELECT * FROM agents WHERE id=?', agent_id);
    if (!a || a.status === 'retired') throw notFound('Agent unavailable');
    if (a.venture_id && a.venture_id !== t.venture_id) throw forbidden('Agent is scoped to a different venture');
    if (t.tool_name && !parse(a.tools_json, []).includes(t.tool_name)) throw forbidden(`Agent "${a.name}" is not permitted to use ${t.tool_name}`);
  }
  tx(ctx.db, () => {
    run(ctx.db, 'UPDATE tasks SET agent_id=?, assigned_user_id=?, updated_at=? WHERE id=?', agent_id ?? t.agent_id, assigned_user_id ?? t.assigned_user_id, ctx.iso(), tid);
    audit(ctx, { actor, venture_id: t.venture_id, action: 'task.reassigned', entity_type: 'task', entity_id: tid, detail: { agent_id, assigned_user_id } });
    if (agent_id && agent_id !== t.agent_id && t.tool_name) {
      const prev = get(ctx.db, `SELECT * FROM approvals WHERE task_id=? ORDER BY created_at DESC LIMIT 1`, tid);
      run(ctx.db, `UPDATE approvals SET status='rejected', decision_note='Superseded by reassignment', decided_at=? WHERE task_id=? AND status='pending'`, ctx.iso(), tid);
      if (t.status === 'queued' || t.status === 'awaiting_approval' || t.status === 'failed') {
        if (t.status === 'queued') transition(ctx, tid, 'cancelled', actor, 'reassigned, replaced by new task');
        else if (t.status === 'awaiting_approval') transition(ctx, tid, 'planned', actor, 'reassigned');
        else transition(ctx, tid, 'cancelled', actor, 'reassigned, replaced by new task');
      }
      const cur = getTask(ctx, tid);
      if (cur.status === 'planned') {
        cur.approval_required_flag = false;
        route(ctx, actor, cur, prev ? { rationale: prev.rationale, expected_benefit: prev.expected_benefit, downside: prev.downside, est_cost_cents: prev.est_cost_cents, currency: prev.currency, evidence: parse(prev.evidence_json, []) } : undefined, actor.type === 'user');
      } else {
        // cancelled: clone as a fresh task for the new agent so the history stays intact
        createTask(ctx, actor, { venture_id: t.venture_id, title: t.title, description: t.description, agent_id, priority: t.priority, tool_name: t.tool_name, tool_input: parse(t.tool_input_json, {}), approval: prev ? { rationale: prev.rationale, expected_benefit: prev.expected_benefit, downside: prev.downside } : undefined });
      }
    }
  });
  return getTask(ctx, tid);
}

export function completeManualTask(ctx, actor, tid, note) {
  const t = getTask(ctx, tid);
  if (!t) throw notFound('Task not found');
  if (t.tool_name) throw conflict('Tool tasks are completed by the runtime');
  transition(ctx, tid, 'running', actor, 'started manually');
  return transition(ctx, tid, 'completed', actor, note ?? 'completed manually');
}

export const taskView = (ctx, t) => ({
  ...t, tool_input: parse(t.tool_input_json, null), output: parse(t.output_json, null), approval_context: undefined,
  tool_input_json: undefined, output_json: undefined, approval_context_json: undefined,
  depends_on: all(ctx.db, 'SELECT depends_on_id FROM task_dependencies WHERE task_id=?', t.id).map((r) => r.depends_on_id),
});
