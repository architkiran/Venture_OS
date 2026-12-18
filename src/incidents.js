import { z } from 'zod';
import { all, get, run, id, tx } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';

export const SEVERITIES = ['sev1', 'sev2', 'sev3', 'sev4'];
export const TRANSITIONS = { open: ['mitigated', 'resolved'], mitigated: ['resolved', 'open'], resolved: ['open'] };
const MAJOR = ['sev1', 'sev2'];

export const IncidentInput = z.object({
  title: z.string().min(5).max(200), summary: z.string().max(4000).default(''),
  severity: z.enum(SEVERITIES), detected_at: z.string().datetime().optional(),
  customer_impact: z.string().max(1000).optional(), suspected_release_id: z.string().optional(),
});

const ms = (a, b) => (a && b ? new Date(b) - new Date(a) : null);
const minutes = (v) => (v === null ? null : +(v / 60000).toFixed(1));
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function openIncident(ctx, actor, ventureId, body) {
  const b = IncidentInput.parse(body);
  if (b.suspected_release_id && !get(ctx.db, 'SELECT 1 x FROM releases WHERE id=? AND venture_id=?', b.suspected_release_id, ventureId)) throw bad('Unknown release for this venture');
  const detected = b.detected_at ?? ctx.iso();
  if (detected > ctx.iso()) throw bad('An incident cannot have been detected in the future');
  const iid = id();
  return tx(ctx.db, () => {
    run(ctx.db, 'INSERT INTO incidents (id,venture_id,title,summary,severity,detected_at,customer_impact,suspected_release_id,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      iid, ventureId, b.title, b.summary, b.severity, detected, b.customer_impact ?? null, b.suspected_release_id ?? null, actor.id ?? 'system', ctx.iso(), ctx.iso());
    run(ctx.db, 'INSERT INTO incident_updates (id,incident_id,venture_id,at,note,status_at_time,author_type,author_id) VALUES (?,?,?,?,?,?,?,?)',
      id(), iid, ventureId, ctx.iso(), b.summary || 'Incident opened.', 'open', actor.type ?? 'system', actor.id ?? null);
    audit(ctx, { actor, venture_id: ventureId, action: 'incident.opened', entity_type: 'incident', entity_id: iid, detail: { severity: b.severity, release: b.suspected_release_id ?? null } });
    return { id: iid, status: 'open', severity: b.severity };
  });
}

export function addIncidentUpdate(ctx, actor, ventureId, iid, note) {
  const i = get(ctx.db, 'SELECT * FROM incidents WHERE id=? AND venture_id=?', iid, ventureId);
  if (!i) throw notFound('Incident not found');
  if (!note || note.trim().length < 3) throw bad('An update needs text');
  run(ctx.db, 'INSERT INTO incident_updates (id,incident_id,venture_id,at,note,status_at_time,author_type,author_id) VALUES (?,?,?,?,?,?,?,?)',
    id(), i.id, ventureId, ctx.iso(), note, i.status, actor.type ?? 'system', actor.id ?? null);
  run(ctx.db, 'UPDATE incidents SET updated_at=? WHERE id=?', ctx.iso(), i.id);
  return { ok: true };
}

/**
 * A major incident cannot be closed without a root cause or an explicit statement that none was found.
 * Writing "unknown" is a fact. Closing in silence is how the same outage happens twice.
 */
export function setIncidentStatus(ctx, actor, ventureId, iid, { status, root_cause, note }) {
  const i = get(ctx.db, 'SELECT * FROM incidents WHERE id=? AND venture_id=?', iid, ventureId);
  if (!i) throw notFound('Incident not found');
  if (!(TRANSITIONS[i.status] ?? []).includes(status)) throw conflict(`An incident cannot go from ${i.status} to ${status}`);
  const now = ctx.iso();
  if (status === 'resolved' && MAJOR.includes(i.severity) && !(root_cause && root_cause.trim().length >= 10) && !i.root_cause) {
    throw bad(`A ${i.severity} incident needs a root cause before it is resolved. If none was found, say so in the root cause.`);
  }
  const patch = {
    mitigated: { mitigated_at: i.mitigated_at ?? now, resolved_at: null },
    resolved: { mitigated_at: i.mitigated_at ?? now, resolved_at: now },
    open: { mitigated_at: null, resolved_at: null },
  }[status];
  return tx(ctx.db, () => {
    run(ctx.db, 'UPDATE incidents SET status=?, mitigated_at=?, resolved_at=?, root_cause=COALESCE(?,root_cause), updated_at=? WHERE id=?',
      status, patch.mitigated_at, patch.resolved_at, root_cause ?? null, now, i.id);
    run(ctx.db, 'INSERT INTO incident_updates (id,incident_id,venture_id,at,note,status_at_time,author_type,author_id) VALUES (?,?,?,?,?,?,?,?)',
      id(), i.id, ventureId, now, note || `Status changed to ${status}.`, status, actor.type ?? 'system', actor.id ?? null);
    audit(ctx, { actor, venture_id: ventureId, action: `incident.${status}`, entity_type: 'incident', entity_id: i.id, detail: { from: i.status, severity: i.severity, has_root_cause: !!(root_cause ?? i.root_cause) } });
    return { ok: true, status };
  });
}

export function incidentsOverview(ctx, ventureId) {
  const incidents = all(ctx.db, 'SELECT * FROM incidents WHERE venture_id=? ORDER BY detected_at DESC LIMIT 200', ventureId);
  const updates = all(ctx.db, 'SELECT * FROM incident_updates WHERE venture_id=? ORDER BY at', ventureId);
  for (const i of incidents) {
    i.updates = updates.filter((u) => u.incident_id === i.id);
    i.time_to_mitigate_minutes = minutes(ms(i.detected_at, i.mitigated_at));
    i.time_to_resolve_minutes = minutes(ms(i.detected_at, i.resolved_at));
  }
  const resolved = incidents.filter((i) => i.resolved_at);
  const open = incidents.filter((i) => i.status !== 'resolved');
  const noCause = resolved.filter((i) => MAJOR.includes(i.severity) && !i.root_cause);
  return {
    incidents, open_count: open.length,
    by_severity: SEVERITIES.map((s) => ({ severity: s, open: open.filter((i) => i.severity === s).length, total: incidents.filter((i) => i.severity === s).length })),
    median_time_to_resolve_minutes: { value: minutes(median(resolved.map((i) => ms(i.detected_at, i.resolved_at)))), basis: 'measured', sample: resolved.length, definition: 'Median minutes from the detected time to the resolved mark, over resolved incidents.' },
    median_time_to_mitigate_minutes: { value: minutes(median(incidents.filter((i) => i.mitigated_at).map((i) => ms(i.detected_at, i.mitigated_at)))), basis: 'measured', sample: incidents.filter((i) => i.mitigated_at).length, definition: 'Median minutes from detected to mitigated.' },
    notes: [
      'Times are measured from what was entered. Nothing watches your software, so an incident exists here only once somebody opens one.',
      noCause.length ? `${noCause.length} major incident(s) were resolved with no root cause recorded.` : null,
      open.some((i) => MAJOR.includes(i.severity)) ? 'A major incident is open.' : null,
    ].filter(Boolean),
  };
}
