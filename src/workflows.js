import { z } from 'zod';
import { all, get, run, id, json, parse, tx } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict, SYSTEM } from './context.js';
import { createTask } from './tasks.js';
import { dayOf, addDays } from './reports.js';

export const CADENCES = { manual: null, weekly: 7, fortnightly: 14, monthly: 30 };

export const StepInput = z.object({
  title: z.string().min(3).max(200), detail: z.string().max(2000).default(''),
  agent_id: z.string().optional(), tool_name: z.string().optional(), tool_input: z.record(z.any()).optional(),
  assignee_user_id: z.string().optional(),
  waits_for_previous: z.boolean().default(true),
  due_days: z.number().int().min(0).max(90).optional(),
  priority: z.number().int().min(1).max(5).default(3),
});
export const WorkflowInput = z.object({
  name: z.string().min(3).max(140), description: z.string().max(2000).default(''),
  cadence: z.enum(Object.keys(CADENCES)).default('manual'),
  auto_start: z.boolean().default(false),
  steps: z.array(StepInput).min(1).max(20),
});

const nextDue = (cadence, from) => (CADENCES[cadence] ? addDays(from, CADENCES[cadence]) : null);

const OPEN_RUN = `SELECT r.id FROM workflow_runs r WHERE r.workflow_id=? AND EXISTS (
  SELECT 1 FROM workflow_run_steps rs JOIN tasks t ON t.id=rs.task_id
  WHERE rs.run_id=r.id AND t.status NOT IN ('completed','failed','cancelled')) LIMIT 1`;

export function createWorkflow(ctx, actor, ventureId, body) {
  const b = WorkflowInput.parse(body);
  for (const s of b.steps) {
    if (s.tool_name && !s.agent_id) throw bad(`Step "${s.title}" names a tool but no agent to run it`);
    if (s.agent_id) {
      const a = get(ctx.db, 'SELECT * FROM agents WHERE id=? AND venture_id IS ?', s.agent_id, ventureId);
      if (!a) throw bad(`Step "${s.title}" names an agent that does not belong to this venture`);
      if (s.tool_name && !parse(a.tools_json, []).includes(s.tool_name)) throw bad(`Agent "${a.name}" does not hold ${s.tool_name}`);
    }
    if (!s.agent_id && !s.assignee_user_id) throw bad(`Step "${s.title}" needs an agent or a person to own it`);
  }
  const today = dayOf(ctx.iso());
  return tx(ctx.db, () => {
    const wid = id();
    run(ctx.db, 'INSERT INTO workflows (id,venture_id,name,description,cadence,auto_start,next_due_on,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      wid, ventureId, b.name, b.description, b.cadence, b.auto_start ? 1 : 0, b.cadence === 'manual' ? null : nextDue(b.cadence, today), actor.id ?? 'system', ctx.iso(), ctx.iso());
    b.steps.forEach((s, i) => run(ctx.db, 'INSERT INTO workflow_steps (id,workflow_id,position,title,detail,agent_id,tool_name,tool_input_json,assignee_user_id,waits_for_previous,due_days,priority) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      id(), wid, i, s.title, s.detail, s.agent_id ?? null, s.tool_name ?? null, s.tool_input ? json(s.tool_input) : null, s.assignee_user_id ?? null, s.waits_for_previous ? 1 : 0, s.due_days ?? null, s.priority));
    audit(ctx, { actor, venture_id: ventureId, action: 'workflow.created', entity_type: 'workflow', entity_id: wid, detail: { name: b.name, steps: b.steps.length, cadence: b.cadence, auto_start: b.auto_start } });
    return { id: wid, next_due_on: b.cadence === 'manual' ? null : nextDue(b.cadence, today) };
  });
}

export function updateWorkflow(ctx, actor, ventureId, wid, patch) {
  const w = get(ctx.db, 'SELECT * FROM workflows WHERE id=? AND venture_id=?', wid, ventureId);
  if (!w) throw notFound('Workflow not found');
  const p = z.object({ status: z.enum(['active', 'archived']).optional(), auto_start: z.boolean().optional(), cadence: z.enum(Object.keys(CADENCES)).optional() }).parse(patch);
  const cadence = p.cadence ?? w.cadence;
  const due = cadence === 'manual' ? null : (w.next_due_on ?? nextDue(cadence, dayOf(ctx.iso())));
  run(ctx.db, 'UPDATE workflows SET status=?, auto_start=?, cadence=?, next_due_on=?, updated_at=? WHERE id=?',
    p.status ?? w.status, p.auto_start === undefined ? w.auto_start : p.auto_start ? 1 : 0, cadence, due, ctx.iso(), w.id);
  audit(ctx, { actor, venture_id: ventureId, action: 'workflow.updated', entity_type: 'workflow', entity_id: w.id, detail: p });
  return { ok: true };
}

/**
 * Starting a run turns each step into a real task. The task engine then owns it, so a step that needs
 * approval or that a policy does not cover stops exactly where any other task would.
 */
export function startRun(ctx, actor, ventureId, wid, { note = null, trigger = 'manual' } = {}) {
  const w = get(ctx.db, 'SELECT * FROM workflows WHERE id=? AND venture_id=?', wid, ventureId);
  if (!w) throw notFound('Workflow not found');
  if (w.status !== 'active') throw conflict('That workflow is archived');
  const open = get(ctx.db, OPEN_RUN, w.id);
  if (open) throw conflict('That workflow already has a run in progress');
  const steps = all(ctx.db, 'SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY position', w.id);
  if (!steps.length) throw conflict('That workflow has no steps');
  const today = dayOf(ctx.iso());
  return tx(ctx.db, () => {
    const rid = id();
    run(ctx.db, 'INSERT INTO workflow_runs (id,workflow_id,venture_id,trigger,note,started_by,started_at) VALUES (?,?,?,?,?,?,?)', rid, w.id, ventureId, trigger, note, actor.id ?? 'system', ctx.iso());
    let previous = null;
    const created = [];
    for (const s of steps) {
      const task = createTask(ctx, actor, {
        venture_id: ventureId, title: s.title, description: s.detail || undefined,
        agent_id: s.agent_id ?? undefined, assigned_user_id: s.assignee_user_id ?? undefined,
        tool_name: s.tool_name ?? undefined, tool_input: s.tool_name ? parse(s.tool_input_json, {}) : undefined,
        priority: s.priority, depends_on: s.waits_for_previous && previous ? [previous] : [],
        due_at: s.due_days != null ? addDays(today, s.due_days) + 'T17:00:00.000Z' : undefined,
        idempotency_key: `wf:${rid}:${s.id}`,
      });
      run(ctx.db, 'INSERT INTO workflow_run_steps (run_id,step_id,task_id) VALUES (?,?,?)', rid, s.id, task.id);
      created.push(task.id);
      previous = task.id;
    }
    run(ctx.db, 'UPDATE workflows SET last_run_at=?, next_due_on=?, updated_at=? WHERE id=?', ctx.iso(), w.cadence === 'manual' ? null : nextDue(w.cadence, today), ctx.iso(), w.id);
    audit(ctx, { actor, venture_id: ventureId, action: 'workflow.run_started', entity_type: 'workflow_run', entity_id: rid, detail: { workflow: w.name, trigger, tasks: created.length } });
    return { run_id: rid, task_ids: created };
  });
}

const CLOSED = ['completed', 'failed', 'cancelled'];

/** A run's state is read from its tasks. Nothing stores a second copy of the truth. */
export function runView(ctx, r) {
  const tasks = all(ctx.db, 'SELECT t.*, s.position, s.title step_title FROM workflow_run_steps rs JOIN tasks t ON t.id=rs.task_id JOIN workflow_steps s ON s.id=rs.step_id WHERE rs.run_id=? ORDER BY s.position', r.id);
  const done = tasks.filter((t) => t.status === 'completed').length;
  const bad = tasks.filter((t) => ['failed', 'cancelled'].includes(t.status));
  const waiting = tasks.filter((t) => t.status === 'awaiting_approval');
  const openOnes = tasks.filter((t) => !CLOSED.includes(t.status));
  const status = !tasks.length ? 'empty' : openOnes.length ? 'running' : bad.length ? 'incomplete' : 'completed';
  return {
    ...r, status, steps_total: tasks.length, steps_done: done, steps_blocked: bad.length, steps_awaiting_approval: waiting.length,
    tasks: tasks.map((t) => ({ id: t.id, position: t.position, title: t.step_title, status: t.status, error: t.error })),
    note_on_status: status === 'incomplete' ? `${bad.length} step(s) failed or were cancelled. The run stopped there.` : waiting.length ? `${waiting.length} step(s) are waiting for your approval.` : null,
  };
}

export function workflowsOverview(ctx, ventureId) {
  const today = dayOf(ctx.iso());
  const workflows = all(ctx.db, 'SELECT * FROM workflows WHERE venture_id=? ORDER BY status, created_at', ventureId);
  for (const w of workflows) {
    w.steps = all(ctx.db, 'SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY position', w.id).map((s) => ({ ...s, tool_input: parse(s.tool_input_json, null), tool_input_json: undefined }));
    w.auto_start = !!w.auto_start;
    w.overdue = !!(w.next_due_on && w.next_due_on <= today);
    w.runs = all(ctx.db, 'SELECT * FROM workflow_runs WHERE workflow_id=? ORDER BY started_at DESC LIMIT 5', w.id).map((r) => runView(ctx, r));
  }
  return {
    workflows, today,
    notes: [
      'A workflow turns its steps into ordinary tasks. Steps that need approval still stop at the Approvals inbox.',
      workflows.some((w) => w.auto_start)
        ? 'Automatic workflows start only while the server is running. If it was down when one came due, it starts once at the next start, and missed occurrences are not backfilled.'
        : workflows.some((w) => w.cadence !== 'manual')
          ? 'These workflows show a due date but do not start themselves. Turn on automatic start, or start a run by hand.'
          : null,
    ].filter(Boolean),
  };
}

/** Called from the runtime tick. Starts due workflows that the founder has explicitly set to start themselves. */
export function startDueWorkflows(ctx) {
  const today = dayOf(ctx.iso());
  const due = all(ctx.db, `SELECT * FROM workflows WHERE status='active' AND auto_start=1 AND cadence<>'manual' AND next_due_on IS NOT NULL AND next_due_on<=?`, today);
  const started = [];
  for (const w of due) {
    if (get(ctx.db, OPEN_RUN, w.id)) continue;
    try { started.push({ workflow_id: w.id, ...startRun(ctx, SYSTEM, w.venture_id, w.id, { trigger: 'schedule', note: `Due on ${w.next_due_on}` }) }); }
    catch (e) {
      run(ctx.db, 'UPDATE workflows SET next_due_on=?, updated_at=? WHERE id=?', nextDue(w.cadence, today), ctx.iso(), w.id);
      audit(ctx, { actor: SYSTEM, venture_id: w.venture_id, action: 'workflow.run_skipped', entity_type: 'workflow', entity_id: w.id, detail: { reason: e.message } });
    }
  }
  return started;
}
