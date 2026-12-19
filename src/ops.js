import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { all, get, run, id } from './db.js';
import { audit } from './audit.js';
import { bad, conflict } from './context.js';
import { buildExport } from './export.js';
import { dayOf, addDays } from './reports.js';

// ---------- CSRF ----------
// SameSite=Strict and the Origin check already stop the common cases. This is the belt to that pair of
// braces: a token the browser must echo in a header, which a cross-site page cannot read.
const CSRF_BYTES = 32;
export const newCsrfToken = () => randomBytes(CSRF_BYTES).toString('base64url');
export function csrfMatches(cookieToken, headerToken) {
  if (!cookieToken || !headerToken) return false;
  const a = Buffer.from(String(cookieToken));
  const b = Buffer.from(String(headerToken));
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- retention ----------
export const RETAINABLE = {
  task_logs: { label: 'Task execution logs', table: 'task_logs', column: 'at', min_days: 7, note: 'The task row and its outcome stay. Only the line-by-line log is trimmed.' },
  tool_calls: { label: 'Tool call records', table: 'tool_calls', column: 'started_at', min_days: 7, note: 'Inputs and outputs of completed tool calls.' },
  notifications: { label: 'Alerts', table: 'notifications', column: 'created_at', min_days: 1, note: 'Alerts you have already seen.' },
  deal_events: { label: 'Deal activity notes', table: 'deal_events', column: 'at', min_days: 30, note: 'The deal and its outcome stay.' },
};
export const RetentionInput = z.object({ kind: z.enum(Object.keys(RETAINABLE)), keep_days: z.number().int().min(1).max(3650).nullable() });

export function setRetention(ctx, actor, { kind, keep_days }) {
  const spec = RETAINABLE[kind];
  if (keep_days !== null && keep_days < spec.min_days) throw bad(`${spec.label} must be kept at least ${spec.min_days} day(s)`);
  run(ctx.db, 'INSERT INTO retention_policies (kind,keep_days,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(kind) DO UPDATE SET keep_days=excluded.keep_days, updated_by=excluded.updated_by, updated_at=excluded.updated_at',
    kind, keep_days, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, action: 'retention.set', entity_type: 'retention_policy', entity_id: kind, detail: { keep_days } });
  return { ok: true, kind, keep_days };
}

export function retentionStatus(ctx) {
  const set = Object.fromEntries(all(ctx.db, 'SELECT * FROM retention_policies').map((r) => [r.kind, r]));
  const today = dayOf(ctx.iso());
  return {
    policies: Object.entries(RETAINABLE).map(([kind, spec]) => {
      const p = set[kind];
      const cutoff = p?.keep_days ? addDays(today, -p.keep_days) + 'T00:00:00.000Z' : null;
      return {
        kind, label: spec.label, note: spec.note, min_days: spec.min_days,
        keep_days: p?.keep_days ?? null, updated_at: p?.updated_at ?? null,
        rows: get(ctx.db, `SELECT COUNT(*) n FROM ${spec.table}`).n,
        rows_past_cutoff: cutoff ? get(ctx.db, `SELECT COUNT(*) n FROM ${spec.table} WHERE ${spec.column}<?`, cutoff).n : 0,
      };
    }),
    note: 'Nothing is deleted until you set a period. The audit log is never covered by retention, because deleting an entry would break its hash chain.',
  };
}

/** Applies every policy that is set. Returns what it deleted, per kind, so it can be reported rather than assumed. */
export function applyRetention(ctx, actor) {
  const today = dayOf(ctx.iso());
  const deleted = {};
  for (const p of all(ctx.db, 'SELECT * FROM retention_policies WHERE keep_days IS NOT NULL')) {
    const spec = RETAINABLE[p.kind];
    if (!spec) continue;
    const cutoff = addDays(today, -p.keep_days) + 'T00:00:00.000Z';
    const n = get(ctx.db, `SELECT COUNT(*) n FROM ${spec.table} WHERE ${spec.column}<?`, cutoff).n;
    if (!n) continue;
    run(ctx.db, `DELETE FROM ${spec.table} WHERE ${spec.column}<?`, cutoff);
    deleted[p.kind] = n;
  }
  if (Object.keys(deleted).length) audit(ctx, { actor, action: 'retention.applied', entity_type: 'retention_policy', entity_id: null, detail: deleted });
  return { deleted, total: Object.values(deleted).reduce((s, n) => s + n, 0) };
}

// ---------- backups ----------
export const backupDir = (ctx) => resolve(ctx.env.VENTURE_OS_BACKUPS || './data/backups');

export function writeBackup(ctx, actor, { keep = 14 } = {}) {
  const ventureIds = all(ctx.db, `SELECT id FROM ventures`).map((v) => v.id);
  const data = buildExport(ctx, actor, ventureIds, { founder: true });
  const dir = backupDir(ctx);
  mkdirSync(dir, { recursive: true });
  const name = `venture-os-${ctx.iso().replace(/[:.]/g, '-')}.json`;
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(data));
  const bytes = statSync(path).size;
  const removed = [];
  const files = readdirSync(dir).filter((f) => f.startsWith('venture-os-') && f.endsWith('.json')).sort();
  while (files.length > keep) { const old = files.shift(); rmSync(join(dir, old), { force: true }); removed.push(old); }
  run(ctx.db, 'INSERT INTO backups (id,path,size_bytes,ventures,chain_verified,created_at) VALUES (?,?,?,?,?,?)',
    id(), path, bytes, ventureIds.length, data.audit_chain.verified ? 1 : 0, ctx.iso());
  audit(ctx, { actor, action: 'backup.written', entity_type: 'backup', entity_id: name, detail: { bytes, ventures: ventureIds.length, chain_verified: data.audit_chain.verified, pruned: removed.length } });
  return { path, size_bytes: bytes, ventures: ventureIds.length, chain_verified: data.audit_chain.verified, pruned: removed,
    note: 'This is a JSON copy on the same machine. It is not an off-box backup, and it does not include uploaded file contents.' };
}

export function backupStatus(ctx) {
  const rows = all(ctx.db, 'SELECT * FROM backups ORDER BY created_at DESC LIMIT 20').map((b) => ({ ...b, chain_verified: !!b.chain_verified }));
  const last = rows[0] ?? null;
  const hours = last ? (ctx.now().getTime() - new Date(last.created_at).getTime()) / 3600e3 : null;
  return {
    backups: rows, directory: backupDir(ctx), last_at: last?.created_at ?? null,
    hours_since_last: hours === null ? null : +hours.toFixed(1),
    stale: hours !== null && hours > 48,
    note: 'Backups are written to this machine\u2019s disk. Copy that folder somewhere else, with the uploaded files folder, for a backup that survives losing this machine.',
  };
}

// ---------- monitoring ----------
const started = Date.now();
export function metrics(ctx) {
  const n = (sql, ...a) => get(ctx.db, sql, ...a).n;
  // Every row is stamped from the context clock, so the window that counts
  // them has to read the same clock. Uptime below stays on the wall clock
  // because it measures the process, not stored data.
  const since = new Date(ctx.now().getTime() - 24 * 3600e3).toISOString();
  const mem = process.memoryUsage();
  return {
    uptime_seconds: Math.round((Date.now() - started) / 1000),
    node_version: process.version,
    memory_rss_bytes: mem.rss, memory_heap_used_bytes: mem.heapUsed,
    ventures: n(`SELECT COUNT(*) n FROM ventures WHERE status<>'archived'`),
    tasks: Object.fromEntries(all(ctx.db, 'SELECT status, COUNT(*) n FROM tasks GROUP BY status').map((r) => [r.status, r.n])),
    tasks_failed_24h: n('SELECT COUNT(*) n FROM tasks WHERE status=? AND finished_at>=?', 'failed', since),
    tool_calls_24h: n('SELECT COUNT(*) n FROM tool_calls WHERE started_at>=?', since),
    tool_errors_24h: n('SELECT COUNT(*) n FROM tool_calls WHERE error IS NOT NULL AND started_at>=?', since),
    approvals_pending: n(`SELECT COUNT(*) n FROM approvals WHERE status='pending'`),
    audit_events: n('SELECT COUNT(*) n FROM audit_events'),
    files_bytes: get(ctx.db, 'SELECT COALESCE(SUM(size_bytes),0) n FROM files WHERE deleted_at IS NULL').n,
    policy_uses_24h: n('SELECT COUNT(*) n FROM policy_uses WHERE at>=?', since),
  };
}

/** One structured line per request, for whatever collects stdout. No bodies, no tokens, no query strings. */
export function accessLog(ctx) {
  return (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (ctx.env.VENTURE_OS_LOG === 'off') return;
      process.stdout.write(JSON.stringify({
        at: ctx.iso(), level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        method: req.method, route: req.route?.path ?? req.path.split('?')[0], status: res.statusCode,
        ms: +ms.toFixed(1), user: req.user?.id ?? null,
      }) + '\n');
    });
    next();
  };
}

export const requireNotStale = (ctx) => { if (backupStatus(ctx).stale) throw conflict('stale'); };
