import { all, get, run, id, json, parse } from './db.js';
import { audit } from './audit.js';
import { agentActor, SYSTEM } from './context.js';
import { transition, getTask, taskLog, notify } from './tasks.js';
import { startDueWorkflows } from './workflows.js';
import { writeBackup, backupStatus, applyRetention } from './ops.js';

const monthStart = (ctx) => ctx.iso().slice(0, 7) + '-01T00:00:00.000Z';

export const agentSpend = (ctx, agentId) =>
  get(ctx.db, 'SELECT COALESCE(SUM(cost_cents),0) c FROM model_usage WHERE agent_id=? AND at>=?', agentId, monthStart(ctx)).c;
export const ventureSpend = (ctx, ventureId) =>
  get(ctx.db, 'SELECT COALESCE(SUM(cost_cents),0) c FROM model_usage WHERE venture_id=? AND at>=?', ventureId, monthStart(ctx)).c;

function blocker(ctx, t, agent, venture) {
  if (agent.status !== 'idle') return `agent ${agent.status}`;
  if (venture && ['paused', 'archived'].includes(venture.status)) return `venture ${venture.status}`;
  const deps = all(ctx.db, 'SELECT d.status FROM task_dependencies td JOIN tasks d ON d.id=td.depends_on_id WHERE td.task_id=?', t.id);
  if (deps.some((d) => d.status !== 'completed')) return 'waiting on dependencies';
  if (get(ctx.db, `SELECT COUNT(*) n FROM tasks WHERE agent_id=? AND status='running'`, agent.id).n >= agent.max_concurrent) return 'agent at concurrency limit';
  const hourAgo = new Date(ctx.now().getTime() - 3600e3).toISOString();
  if (get(ctx.db, 'SELECT COUNT(*) n FROM tool_calls WHERE agent_id=? AND started_at>?', agent.id, hourAgo).n >= agent.rate_limit_per_hour) return 'agent rate limit reached';
  if (agent.monthly_budget_cents > 0 && agentSpend(ctx, agent.id) >= agent.monthly_budget_cents) return 'agent monthly budget exhausted';
  if (venture?.monthly_budget_cents > 0 && ventureSpend(ctx, venture.id) >= venture.monthly_budget_cents) return 'venture monthly budget exhausted';
  return null;
}

async function withTimeout(p, ms) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`Timed out after ${ms}ms`), { retryable: true })), ms); });
  try { return await Promise.race([p, timeout]); } finally { clearTimeout(timer); }
}

async function execute(ctx, task) {
  const agent = get(ctx.db, 'SELECT * FROM agents WHERE id=?', task.agent_id);
  const actor = agentActor(agent);
  const tool = ctx.tools[task.tool_name];
  const input = parse(task.tool_input_json, {});
  transition(ctx, task.id, 'running', actor, `attempt ${task.attempt + 1}`);
  const callId = id();
  run(ctx.db, 'INSERT INTO tool_calls (id,task_id,agent_id,venture_id,tool_name,input_json,started_at) VALUES (?,?,?,?,?,?,?)', callId, task.id, agent.id, task.venture_id, task.tool_name, json(input), ctx.iso());
  audit(ctx, { actor, venture_id: task.venture_id, action: 'tool.called', entity_type: 'tool_call', entity_id: callId, detail: { tool: task.tool_name, task_id: task.id } });
  try {
    const out = await withTimeout(Promise.resolve(tool.run(ctx, { task: getTask(ctx, task.id), agent, actor }, input)), task.timeout_ms);
    run(ctx.db, 'UPDATE tool_calls SET output_json=?, finished_at=? WHERE id=?', json(out), ctx.iso(), callId);
    transition(ctx, task.id, 'completed', actor, 'tool succeeded', { output_json: json(out) });
    return 'completed';
  } catch (e) {
    const msg = e.message ?? String(e);
    run(ctx.db, 'UPDATE tool_calls SET error=?, finished_at=? WHERE id=?', msg, ctx.iso(), callId);
    const cur = getTask(ctx, task.id);
    transition(ctx, task.id, 'failed', actor, msg, { error: msg, retryable: e.retryable === false ? 0 : 1 });
    if (e.retryable !== false && cur.attempt < cur.max_attempts) {
      transition(ctx, task.id, 'queued', SYSTEM, `automatic retry ${cur.attempt}/${cur.max_attempts}`);
      return 'retry';
    }
    notify(ctx, 'task_failed', `Task failed: ${task.title}: ${msg}`, cur);
    return 'failed';
  }
}


const DEAD_DEP = `SELECT t.id, t.status FROM tasks t WHERE t.status IN ('created','planned','awaiting_approval','queued')
  AND EXISTS (SELECT 1 FROM task_dependencies td JOIN tasks d ON d.id=td.depends_on_id
    WHERE td.task_id=t.id AND (d.status='cancelled' OR (d.status='failed' AND (d.attempt>=d.max_attempts OR d.retryable=0))))`;

/**
 * A task whose dependency can never complete is cancelled, whether or not it has a tool.
 * Manual steps need this as much as agent steps; otherwise a person is left holding work that
 * waits on something already dead.
 */
export function cancelDeadDependents(ctx) {
  const dead = all(ctx.db, DEAD_DEP);
  for (const t of dead) transition(ctx, t.id, 'cancelled', SYSTEM, 'a dependency failed or was cancelled');
  return dead.length;
}

/**
 * A backup and a retention sweep, at most once per interval. Set VENTURE_OS_BACKUP_HOURS to 0 to turn
 * backups off. Both only happen while the server is running; nothing catches up a missed window.
 */
export function runHousekeeping(ctx) {
  const hours = ctx.env.VENTURE_OS_BACKUP_HOURS === undefined ? 24 : Number(ctx.env.VENTURE_OS_BACKUP_HOURS);
  if (!hours || Number.isNaN(hours)) return null;
  const since = backupStatus(ctx).hours_since_last;
  if (since !== null && since < hours) return null;
  try {
    const backup = writeBackup(ctx, SYSTEM);
    const retention = applyRetention(ctx, SYSTEM);
    return { backup: { path: backup.path, size_bytes: backup.size_bytes }, retention };
  } catch (e) {
    audit(ctx, { actor: SYSTEM, action: 'backup.failed', entity_type: 'backup', entity_id: null, detail: { error: e.message } });
    return { error: e.message };
  }
}

/** Run up to `max` runnable tasks. Safe to call repeatedly; tasks are claimed by status transition. */
export async function tick(ctx, { max = 5 } = {}) {
  const startedWorkflows = startDueWorkflows(ctx);
  cancelDeadDependents(ctx);
  const housekeeping = runHousekeeping(ctx);
  const queued = all(ctx.db, `SELECT * FROM tasks WHERE status='queued' AND tool_name IS NOT NULL ORDER BY priority, created_at LIMIT 100`);
  const results = [];
  const skipped = [];
  for (const t of queued) {
    if (results.length >= max) break;
    const agent = get(ctx.db, 'SELECT * FROM agents WHERE id=?', t.agent_id);
    const venture = t.venture_id ? get(ctx.db, 'SELECT * FROM ventures WHERE id=?', t.venture_id) : null;
    if (get(ctx.db, 'SELECT 1 x FROM tasks WHERE id=? AND status=?', t.id, 'cancelled')) continue;
    const reason = blocker(ctx, t, agent, venture);
    if (reason) { skipped.push({ task_id: t.id, reason }); continue; }
    results.push({ task_id: t.id, outcome: await execute(ctx, t) });
  }
  return { ran: results, skipped, started_workflows: startedWorkflows, housekeeping };
}

/** After a crash, tasks stuck in running beyond their timeout are failed and re-queued within retry limits. */
export function recoverStale(ctx) {
  let n = 0;
  for (const t of all(ctx.db, `SELECT * FROM tasks WHERE status='running'`)) {
    if (new Date(t.started_at).getTime() + t.timeout_ms * 2 > ctx.now().getTime()) continue;
    transition(ctx, t.id, 'failed', SYSTEM, 'stale after restart', { error: 'Interrupted by restart' });
    if (t.attempt < t.max_attempts) transition(ctx, t.id, 'queued', SYSTEM, 'recovered after restart');
    n++;
  }
  return n;
}
