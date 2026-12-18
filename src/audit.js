import { createHash } from 'node:crypto';
import { all, get, run, id, json, parse } from './db.js';

const SECRET_KEY = /token|secret|password|api[_-]?key|authorization|credential(?!_ref)/i;

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(v)]),
    );
  }
  return value;
}

const digest = (prev, e) =>
  createHash('sha256')
    .update([prev, e.id, e.at, e.actor_type, e.actor_id, e.venture_id, e.action, e.entity_type, e.entity_id, e.detail_json].join('|'))
    .digest('hex');

const GENESIS = '0'.repeat(64);

export function audit(ctx, { actor, venture_id = null, action, entity_type = null, entity_id = null, detail = {} }) {
  const last = get(ctx.db, 'SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1');
  const e = {
    id: id(), at: ctx.iso(), actor_type: actor.type, actor_id: actor.id ?? null, venture_id, action,
    entity_type, entity_id, detail_json: json(redact(detail)),
  };
  const prev_hash = last?.hash ?? GENESIS;
  const hash = digest(prev_hash, e);
  run(
    ctx.db,
    `INSERT INTO audit_events (id, at, actor_type, actor_id, venture_id, action, entity_type, entity_id, detail_json, prev_hash, hash)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    e.id, e.at, e.actor_type, e.actor_id, e.venture_id, e.action, e.entity_type, e.entity_id, e.detail_json, prev_hash, hash,
  );
  return e.id;
}

export function verifyChain(ctx) {
  let prev = GENESIS;
  for (const r of all(ctx.db, 'SELECT * FROM audit_events ORDER BY seq')) {
    if (r.prev_hash !== prev || digest(prev, r) !== r.hash) return { ok: false, broken_at_seq: r.seq };
    prev = r.hash;
  }
  return { ok: true, broken_at_seq: null };
}

export function listAudit(ctx, { ventureIds, ventureId, entityId, limit = 100 } = {}) {
  const where = [];
  const p = [];
  if (ventureId) { where.push('venture_id = ?'); p.push(ventureId); }
  else if (ventureIds) {
    where.push(`(venture_id IN (${ventureIds.map(() => '?').join(',') || "''"}))`);
    p.push(...ventureIds);
  }
  if (entityId) { where.push('entity_id = ?'); p.push(entityId); }
  const rows = all(
    ctx.db,
    `SELECT * FROM audit_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY seq DESC LIMIT ?`,
    ...p, Math.min(limit, 500),
  );
  return rows.map((r) => ({ ...r, detail: parse(r.detail_json, {}), detail_json: undefined }));
}
