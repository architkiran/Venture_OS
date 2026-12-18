import { all, get, run, tx, parse } from './db.js';
import { audit } from './audit.js';
import { conflict, notFound, bad } from './context.js';
import { transition, getTask, taskLog } from './tasks.js';

export const approvalView = (a) => ({ ...a, payload: parse(a.payload_json, {}), evidence: parse(a.evidence_json, []), reversible: a.reversible === null ? null : !!a.reversible, payload_json: undefined, evidence_json: undefined });

export function decide(ctx, user, approvalId, decision, note = '') {
  const a = get(ctx.db, 'SELECT * FROM approvals WHERE id=?', approvalId);
  if (!a) throw notFound('Approval not found');
  if (a.status !== 'pending') throw conflict(`Approval already ${a.status}`);
  if (decision !== 'approved' && !note.trim()) throw bad('A note is required to reject or request changes');
  const actor = { type: 'user', id: user.id };
  tx(ctx.db, () => {
    run(ctx.db, 'UPDATE approvals SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=?', decision, user.id, ctx.iso(), note || null, approvalId);
    audit(ctx, { actor, venture_id: a.venture_id, action: `approval.${decision}`, entity_type: 'approval', entity_id: approvalId, detail: { task_id: a.task_id, note, approver: user.name } });
    const t = getTask(ctx, a.task_id);
    if (t.status !== 'awaiting_approval') return;
    taskLog(ctx, t.id, 'info', `approval ${decision} by ${user.name}${note ? ': ' + note : ''}`);
    if (decision === 'approved') transition(ctx, t.id, 'queued', actor, 'approved');
    else if (decision === 'rejected') transition(ctx, t.id, 'cancelled', actor, 'approval rejected');
    else transition(ctx, t.id, 'planned', actor, 'changes requested: ' + note);
  });
  return approvalView(get(ctx.db, 'SELECT * FROM approvals WHERE id=?', approvalId));
}

export const listApprovals = (ctx, { ventureIds, status }) => {
  const rows = all(ctx.db, `SELECT * FROM approvals ${status ? 'WHERE status=?' : ''} ORDER BY created_at DESC LIMIT 300`, ...(status ? [status] : []));
  return rows.filter((r) => r.venture_id === null || ventureIds.includes(r.venture_id)).map(approvalView);
};
