import { all, get, run, tx } from './db.js';
import { audit } from './audit.js';
import { conflict } from './context.js';

// Child tables before their parents, because foreign keys are on.
const TABLES = [
  ['files', `venture_id IN (:v)`],
  ['notification_reads', `notification_id IN (SELECT id FROM notifications WHERE venture_id IN (:v))`],
  ['notifications', `venture_id IN (:v)`],
  ['policy_uses', `policy_id IN (SELECT id FROM policies WHERE venture_id IN (:v))`],
  ['policies', `venture_id IN (:v)`],
  ['workflow_run_steps', `run_id IN (SELECT id FROM workflow_runs WHERE venture_id IN (:v))`],
  ['workflow_runs', `venture_id IN (:v)`],
  ['workflow_steps', `workflow_id IN (SELECT id FROM workflows WHERE venture_id IN (:v))`],
  ['workflows', `venture_id IN (:v)`],
  ['campaign_results', `venture_id IN (:v)`],
  ['ticket_messages', `venture_id IN (:v)`],
  ['tickets', `venture_id IN (:v)`],
  ['deal_events', `venture_id IN (:v)`],
  ['deals', `venture_id IN (:v)`],
  ['contacts', `venture_id IN (:v)`],
  ['campaigns', `venture_id IN (:v)`],
  ['vendors', `venture_id IN (:v) OR is_demo=1`],
  ['criteria', `venture_id IN (:v) OR is_demo=1`],
  ['venture_decisions', `venture_id IN (:v) OR is_demo=1`],
  ['allocations', `venture_id IN (:v) OR is_demo=1`],
  ['deployments', `venture_id IN (:v)`],
  ['releases', `venture_id IN (:v)`],
  ['roadmap_requirements', `roadmap_item_id IN (SELECT id FROM roadmap_items WHERE venture_id IN (:v))`],
  ['roadmap_items', `venture_id IN (:v)`],
  ['requirements', `venture_id IN (:v)`],
  ['products', `venture_id IN (:v)`],
  ['ai_company_jobs', `venture_id IN (:v)`],
  ['approvals', `venture_id IN (:v)`],
  ['tool_calls', `venture_id IN (:v)`],
  ['model_usage', `venture_id IN (:v)`],
  ['task_logs', `task_id IN (SELECT id FROM tasks WHERE venture_id IN (:v))`],
  ['task_dependencies', `task_id IN (SELECT id FROM tasks WHERE venture_id IN (:v))`],
  ['tasks', `venture_id IN (:v)`],
  ['agents', `venture_id IN (:v)`],
  ['key_results', `venture_id IN (:v)`],
  ['objectives', `venture_id IN (:v)`],
  ['experiments', `venture_id IN (:v)`],
  ['evidence', `venture_id IN (:v)`],
  ['risks', `venture_id IN (:v)`],
  ['documents', `venture_id IN (:v)`],
  ['reports', `venture_id IN (:v)`],
  ['subscriptions', `venture_id IN (:v)`],
  ['customers', `venture_id IN (:v)`],
  ['revenue_records', `venture_id IN (:v) OR is_demo=1`],
  ['expense_records', `venture_id IN (:v) OR is_demo=1`],
  ['venture_members', `venture_id IN (:v)`],
  ['ventures', `id IN (:v)`],
  ['sessions', `user_id IN (SELECT id FROM users WHERE is_demo=1)`],
  ['users', `is_demo=1`],
];

const demoVentureIds = (ctx) => all(ctx.db, 'SELECT id FROM ventures WHERE is_demo=1').map((r) => r.id);

function plan(ctx) {
  const ids = demoVentureIds(ctx);
  const marks = ids.length ? ids.map(() => '?').join(',') : `''`;
  const rows = [];
  for (const [table, where] of TABLES) {
    const sql = where.replaceAll(':v', marks);
    const args = [...Array(where.split(':v').length - 1)].flatMap(() => ids);
    const n = get(ctx.db, `SELECT COUNT(*) n FROM ${table} WHERE ${sql}`, ...args).n;
    if (n) rows.push({ table, rows: n, sql, args });
  }
  return { ids, rows };
}

export function demoDataSummary(ctx) {
  const { ids, rows } = plan(ctx);
  return {
    demo_ventures: all(ctx.db, 'SELECT id, name FROM ventures WHERE is_demo=1'),
    tables: rows.map(({ table, rows: n }) => ({ table, rows: n })),
    total_rows: rows.reduce((s, r) => s + r.rows, 0),
    present: ids.length > 0 || rows.length > 0,
    keeps: 'The audit log keeps its record of the demo data. It is append-only and hash-chained, so removing entries from it would break the chain and make every later entry unverifiable.',
    note: 'Only rows belonging to a demo venture, or flagged as demo, are removed. Nothing of yours is touched.',
  };
}

export function removeDemoData(ctx, actor) {
  const { ids, rows } = plan(ctx);
  if (!ids.length && !rows.length) throw conflict('There is no demo data to remove');
  const removed = {};
  tx(ctx.db, () => {
    for (const { table, sql, args, rows: n } of rows) { run(ctx.db, `DELETE FROM ${table} WHERE ${sql}`, ...args); removed[table] = n; }
  });
  audit(ctx, { actor, action: 'demo.removed', entity_type: 'venture', entity_id: null, detail: { ventures: ids.length, removed } });
  return { removed, ventures: ids.length, total_rows: Object.values(removed).reduce((s, n) => s + n, 0),
    note: 'The audit log still holds what the demo data did. That record is append-only by design.' };
}
