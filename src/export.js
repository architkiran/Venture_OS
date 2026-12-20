import { all, get, parse } from './db.js';
import { verifyChain } from './audit.js';
import { audit } from './audit.js';
import { notFound } from './context.js';

// Venture-owned tables, in a readable order. Nothing here holds a secret.
const VENTURE_TABLES = [
  'products', 'requirements', 'roadmap_items', 'releases', 'deployments',
  'campaigns', 'campaign_results', 'contacts', 'deals', 'deal_events', 'tickets', 'ticket_messages',
  'customers', 'subscriptions', 'revenue_records', 'expense_records', 'vendors', 'criteria', 'venture_decisions', 'allocations',
  'objectives', 'key_results', 'experiments', 'evidence', 'risks', 'documents', 'reports',
  'agents', 'policies', 'policy_uses', 'tasks', 'task_logs', 'task_dependencies', 'tool_calls', 'model_usage',
  'approvals', 'ai_company_jobs', 'workflows', 'workflow_steps', 'workflow_runs', 'notifications',
  'incidents', 'incident_updates', 'knowledge_sources', 'files',
];

const JOINED = {
  roadmap_requirements: `SELECT * FROM roadmap_requirements WHERE roadmap_item_id IN (SELECT id FROM roadmap_items WHERE venture_id=?)`,
  workflow_steps: `SELECT * FROM workflow_steps WHERE workflow_id IN (SELECT id FROM workflows WHERE venture_id=?)`,
  task_logs: `SELECT * FROM task_logs WHERE task_id IN (SELECT id FROM tasks WHERE venture_id=?)`,
  task_dependencies: `SELECT * FROM task_dependencies WHERE task_id IN (SELECT id FROM tasks WHERE venture_id=?)`,
  policy_uses: `SELECT * FROM policy_uses WHERE policy_id IN (SELECT id FROM policies WHERE venture_id=?)`,
  workflow_run_steps: `SELECT * FROM workflow_run_steps WHERE run_id IN (SELECT id FROM workflow_runs WHERE venture_id=?)`,
};

const rowsFor = (ctx, table, ventureId) =>
  JOINED[table] ? all(ctx.db, JOINED[table], ventureId) : all(ctx.db, `SELECT * FROM ${table} WHERE venture_id=?`, ventureId);

export function exportVenture(ctx, ventureId) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw notFound('Venture not found');
  const records = {};
  for (const table of [...VENTURE_TABLES, 'roadmap_requirements', 'workflow_run_steps']) records[table] = rowsFor(ctx, table, ventureId);
  records.venture_members = all(ctx.db, `SELECT m.venture_id, m.role, u.email, u.name FROM venture_members m JOIN users u ON u.id=m.user_id WHERE m.venture_id=?`, ventureId);
  records.audit_events = all(ctx.db, 'SELECT * FROM audit_events WHERE venture_id=? ORDER BY seq', ventureId);
  return {
    venture: { ...v, unknowns: parse(v.unknowns_json, []), intake: parse(v.intake_json, {}) },
    records,
    counts: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.length])),
  };
}

/**
 * A plain JSON copy of everything stored, with no secret in it: password hashes, session tokens and
 * stored credential values are never exported. Credential references are exported because they are the
 * names of environment variables, not the values.
 */
export function buildExport(ctx, actor, ventureIds, { founder = false } = {}) {
  const ventures = ventureIds.map((id) => exportVenture(ctx, id));
  const chain = verifyChain(ctx);
  const out = {
    format: 'venture-os-export', format_version: 1,
    generated_at: ctx.iso(),
    ventures,
    portfolio: founder ? {
      agents: all(ctx.db, 'SELECT * FROM agents WHERE venture_id IS NULL'),
      tasks: all(ctx.db, 'SELECT * FROM tasks WHERE venture_id IS NULL'),
      approvals: all(ctx.db, 'SELECT * FROM approvals WHERE venture_id IS NULL'),
      reports: all(ctx.db, 'SELECT * FROM reports WHERE venture_id IS NULL'),
      policies: all(ctx.db, 'SELECT * FROM policies WHERE venture_id IS NULL'),
      fx_rates: all(ctx.db, 'SELECT * FROM fx_rates'),
      integrations: all(ctx.db, 'SELECT kind, mode, credential_ref, config_json, updated_at FROM integrations'),
      users: all(ctx.db, 'SELECT id, email, name, role, is_demo, created_at FROM users'),
      audit_events: all(ctx.db, 'SELECT * FROM audit_events WHERE venture_id IS NULL ORDER BY seq'),
    } : null,
    audit_chain: { verified: chain.ok, broken_at_seq: chain.ok ? null : chain.broken_at_seq },
    excluded: ['file contents (metadata and checksums only; copy the files folder separately)', 'user token hashes', 'session tokens', 'credential values (only the environment variable name is stored, and that name is included)'],
    note: chain.ok
      ? 'The audit chain verified at export time. Each event carries the hash of the one before it, so this copy can be checked against a later one.'
      : 'The audit chain did NOT verify at export time. Treat this copy as unverified.',
  };
  audit(ctx, { actor, action: 'data.exported', entity_type: 'venture', entity_id: null, detail: { ventures: ventureIds.length, founder, chain_verified: chain.ok } });
  return out;
}

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // A leading =, +, - or @ is treated as a formula by spreadsheet software, so it is prefixed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export function toCsv(rows, columns) {
  const cols = columns ?? (rows.length ? Object.keys(rows[0]) : []);
  return [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';
}

export function financeCsv(ctx, ventureId, kind) {
  const table = kind === 'revenue' ? 'revenue_records' : 'expense_records';
  const rows = all(ctx.db, `SELECT * FROM ${table} WHERE venture_id=? ORDER BY occurred_on`, ventureId);
  const cols = kind === 'revenue'
    ? ['occurred_on', 'kind', 'amount_cents', 'currency', 'basis', 'description', 'source', 'is_demo', 'customer_id']
    : ['occurred_on', 'category', 'amount_cents', 'currency', 'basis', 'description', 'source', 'is_demo', 'campaign_id'];
  return toCsv(rows, cols.filter((c) => !rows.length || c in rows[0]));
}
