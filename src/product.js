import { z } from 'zod';
import { all, get, run, id, json, parse, tx } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';
import { dayOf } from './reports.js';

export const REQUIREMENT_TRANSITIONS = { proposed: ['accepted', 'dropped'], accepted: ['built', 'dropped'], built: [], dropped: ['proposed'] };
export const ROADMAP_TRANSITIONS = { idea: ['planned', 'dropped'], planned: ['in_build', 'dropped'], in_build: ['shipped', 'planned', 'dropped'], shipped: [], dropped: ['idea'] };
export const RELEASE_TRANSITIONS = { planned: ['building', 'released'], building: ['released'], released: ['rolled_back'], rolled_back: [] };

export const ProductInput = z.object({ name: z.string().min(2).max(120), summary: z.string().max(2000).default('') });
export const RequirementInput = z.object({
  product_id: z.string().min(1), title: z.string().min(3).max(200), detail: z.string().max(4000).default(''),
  kind: z.enum(['functional', 'non_functional', 'constraint']), priority: z.enum(['must', 'should', 'could', 'wont']),
  acceptance_criteria: z.string().max(2000).optional(), evidence_id: z.string().optional(),
});
export const RoadmapInput = z.object({
  product_id: z.string().min(1), title: z.string().min(3).max(200), detail: z.string().max(4000).default(''),
  horizon: z.enum(['now', 'next', 'later']), target_quarter: z.string().regex(/^\d{4}-Q[1-4]$/).optional(),
  requirement_ids: z.array(z.string()).max(50).default([]),
});
export const ReleaseInput = z.object({
  product_id: z.string().optional(), version: z.string().min(1).max(40), title: z.string().min(3).max(200),
  notes: z.string().max(8000).default(''),
});
export const DeploymentInput = z.object({
  environment: z.enum(['staging', 'production']), status: z.enum(['pending', 'live', 'failed', 'rolled_back']),
  url: z.string().url().optional(), note: z.string().max(1000).optional(),
});

const productOf = (ctx, ventureId, pid) => {
  const p = get(ctx.db, 'SELECT * FROM products WHERE id=? AND venture_id=?', pid, ventureId);
  if (!p) throw notFound('Product not found in this venture');
  return p;
};

export function createProduct(ctx, actor, ventureId, body) {
  const b = ProductInput.parse(body);
  const pid = id();
  run(ctx.db, 'INSERT INTO products (id,venture_id,name,summary,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', pid, ventureId, b.name, b.summary, actor.id ?? 'system', ctx.iso(), ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'product.created', entity_type: 'product', entity_id: pid, detail: { name: b.name } });
  return get(ctx.db, 'SELECT * FROM products WHERE id=?', pid);
}

export function setProductStatus(ctx, actor, ventureId, pid, status) {
  const p = productOf(ctx, ventureId, pid);
  run(ctx.db, 'UPDATE products SET status=?, updated_at=? WHERE id=?', status, ctx.iso(), p.id);
  audit(ctx, { actor, venture_id: ventureId, action: 'product.status_changed', entity_type: 'product', entity_id: p.id, detail: { from: p.status, to: status } });
  return { ok: true };
}

export function addRequirement(ctx, actor, ventureId, body, source = 'founder') {
  const b = RequirementInput.parse(body);
  productOf(ctx, ventureId, b.product_id);
  if (b.evidence_id && !get(ctx.db, 'SELECT 1 x FROM evidence WHERE id=? AND venture_id=?', b.evidence_id, ventureId)) throw bad('Unknown evidence for this venture');
  const rid = id();
  run(ctx.db, 'INSERT INTO requirements (id,venture_id,product_id,title,detail,kind,priority,evidence_id,acceptance_criteria,source,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    rid, ventureId, b.product_id, b.title, b.detail, b.kind, b.priority, b.evidence_id ?? null, b.acceptance_criteria ?? null, source, actor.id ?? 'system', ctx.iso(), ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'requirement.proposed', entity_type: 'requirement', entity_id: rid, detail: { priority: b.priority, has_evidence: !!b.evidence_id, source } });
  return { id: rid, status: 'proposed' };
}

export function setRequirementStatus(ctx, actor, ventureId, rid, status) {
  const r = get(ctx.db, 'SELECT * FROM requirements WHERE id=? AND venture_id=?', rid, ventureId);
  if (!r) throw notFound('Requirement not found');
  if (!(REQUIREMENT_TRANSITIONS[r.status] ?? []).includes(status)) throw conflict(`A requirement cannot go from ${r.status} to ${status}`);
  run(ctx.db, 'UPDATE requirements SET status=?, updated_at=? WHERE id=?', status, ctx.iso(), r.id);
  audit(ctx, { actor, venture_id: ventureId, action: `requirement.${status}`, entity_type: 'requirement', entity_id: r.id, detail: { from: r.status } });
  return { ok: true, status };
}

export function createRoadmapItem(ctx, actor, ventureId, body) {
  const b = RoadmapInput.parse(body);
  productOf(ctx, ventureId, b.product_id);
  return tx(ctx.db, () => {
    const iid = id();
    run(ctx.db, 'INSERT INTO roadmap_items (id,venture_id,product_id,title,detail,horizon,target_quarter,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      iid, ventureId, b.product_id, b.title, b.detail, b.horizon, b.target_quarter ?? null, actor.id ?? 'system', ctx.iso(), ctx.iso());
    for (const reqId of new Set(b.requirement_ids)) {
      const r = get(ctx.db, 'SELECT id, product_id FROM requirements WHERE id=? AND venture_id=?', reqId, ventureId);
      if (!r) throw bad(`Unknown requirement ${reqId}`);
      if (r.product_id !== b.product_id) throw bad('A roadmap item can only link requirements of its own product');
      run(ctx.db, 'INSERT INTO roadmap_requirements (roadmap_item_id,requirement_id) VALUES (?,?)', iid, reqId);
    }
    audit(ctx, { actor, venture_id: ventureId, action: 'roadmap_item.created', entity_type: 'roadmap_item', entity_id: iid, detail: { horizon: b.horizon, requirements: b.requirement_ids.length } });
    return { id: iid, status: 'idea' };
  });
}

export function setRoadmapStatus(ctx, actor, ventureId, iid, status, releaseId = null) {
  const it = get(ctx.db, 'SELECT * FROM roadmap_items WHERE id=? AND venture_id=?', iid, ventureId);
  if (!it) throw notFound('Roadmap item not found');
  if (!(ROADMAP_TRANSITIONS[it.status] ?? []).includes(status)) throw conflict(`A roadmap item cannot go from ${it.status} to ${status}`);
  const linked = all(ctx.db, 'SELECT r.id, r.title, r.status FROM roadmap_requirements m JOIN requirements r ON r.id=m.requirement_id WHERE m.roadmap_item_id=?', iid);
  if (status === 'in_build') {
    const open = linked.filter((r) => r.status === 'proposed');
    if (open.length) throw conflict(`Accept or drop these requirements first: ${open.map((r) => r.title).join(', ')}`);
    if (!linked.length) throw conflict('Link at least one accepted requirement before building');
  }
  let rel = null;
  if (status === 'shipped') {
    if (!releaseId) throw bad('Shipping needs the release it shipped in');
    rel = get(ctx.db, 'SELECT * FROM releases WHERE id=? AND venture_id=?', releaseId, ventureId);
    if (!rel) throw notFound('Release not found');
    if (rel.status !== 'released') throw conflict('That release is not marked released yet');
  }
  return tx(ctx.db, () => {
    run(ctx.db, 'UPDATE roadmap_items SET status=?, release_id=?, updated_at=? WHERE id=?', status, rel?.id ?? it.release_id, ctx.iso(), it.id);
    if (status === 'shipped') for (const r of linked) if (r.status === 'accepted') run(ctx.db, `UPDATE requirements SET status='built', updated_at=? WHERE id=?`, ctx.iso(), r.id);
    audit(ctx, { actor, venture_id: ventureId, action: `roadmap_item.${status}`, entity_type: 'roadmap_item', entity_id: it.id, detail: { from: it.status, release_id: rel?.id ?? null } });
    return { ok: true, status };
  });
}

export function createRelease(ctx, actor, ventureId, body) {
  const b = ReleaseInput.parse(body);
  if (b.product_id) productOf(ctx, ventureId, b.product_id);
  const rid = id();
  run(ctx.db, 'INSERT INTO releases (id,venture_id,product_id,version,title,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)', rid, ventureId, b.product_id ?? null, b.version, b.title, b.notes, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'release.created', entity_type: 'release', entity_id: rid, detail: { version: b.version } });
  return { id: rid, status: 'planned' };
}

export function setReleaseStatus(ctx, actor, ventureId, rid, status) {
  const r = get(ctx.db, 'SELECT * FROM releases WHERE id=? AND venture_id=?', rid, ventureId);
  if (!r) throw notFound('Release not found');
  if (!(RELEASE_TRANSITIONS[r.status] ?? []).includes(status)) throw conflict(`A release cannot go from ${r.status} to ${status}`);
  run(ctx.db, 'UPDATE releases SET status=?, released_at=? WHERE id=?', status, status === 'released' ? ctx.iso() : r.released_at, r.id);
  audit(ctx, { actor, venture_id: ventureId, action: `release.${status}`, entity_type: 'release', entity_id: r.id, detail: { from: r.status, version: r.version } });
  return { ok: true, status };
}

export function recordDeployment(ctx, actor, ventureId, releaseId, body, source = 'manual', detail = null) {
  const b = DeploymentInput.parse(body);
  const rel = get(ctx.db, 'SELECT * FROM releases WHERE id=? AND venture_id=?', releaseId, ventureId);
  if (!rel) throw notFound('Release not found');
  if (b.status === 'live' && !b.url) throw bad('A live deployment needs the URL it is live at');
  const did = id();
  run(ctx.db, 'INSERT INTO deployments (id,venture_id,release_id,environment,url,status,source,note,detail_json,deployed_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    did, ventureId, rel.id, b.environment, b.url ?? null, b.status, source, b.note ?? null, detail ? json(detail) : null, b.status === 'live' ? ctx.iso() : null, ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'deployment.recorded', entity_type: 'deployment', entity_id: did, detail: { environment: b.environment, status: b.status, source, url: b.url ?? null } });
  return { id: did };
}

// Called when an AI Company job reports deployed. The handover is the adapter's word, not a verified fact,
// so the deployment is only marked live when the adapter actually returns a URL.
export function releaseFromAiCompany(ctx, actor, job, handover) {
  if (get(ctx.db, 'SELECT 1 x FROM releases WHERE ai_company_job_id=?', job.id)) return null;
  const ventureId = job.venture_id;
  const productId = job.product_id ?? get(ctx.db, 'SELECT id FROM products WHERE venture_id=? ORDER BY created_at LIMIT 1', ventureId)?.id ?? null;
  const several = all(ctx.db, 'SELECT id FROM products WHERE venture_id=?', ventureId).length > 1;
  const n = get(ctx.db, 'SELECT COUNT(*) n FROM releases WHERE venture_id=?', ventureId).n + 1;
  const rid = id();
  const url = typeof handover?.url === 'string' && /^https?:\/\//.test(handover.url) ? handover.url : null;
  const mocked = handover?.mocked === true;
  const notes = [
    `Created from AI Company job ${job.external_id} on adapter ${job.adapter}.`,
    mocked ? 'The mock adapter reported this. No software was built.' : 'Reported by the connected adapter. Verify before telling customers.',
    url ? `Adapter URL: ${url}` : 'The adapter returned no URL, so no deployment is marked live.',
  ].join(' ');
  return tx(ctx.db, () => {
    run(ctx.db, 'INSERT INTO releases (id,venture_id,product_id,version,title,notes,status,ai_company_job_id,released_at,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      rid, ventureId, several && !job.product_id ? null : productId, `v${n}`, 'AI Company build', notes, 'released', job.id, ctx.iso(), actor.id ?? 'system', ctx.iso());
    const did = id();
    run(ctx.db, 'INSERT INTO deployments (id,venture_id,release_id,environment,url,status,source,note,detail_json,deployed_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      did, ventureId, rid, 'production', url, url ? 'live' : 'pending', 'ai_company',
      url ? null : 'The adapter reported deployed without a URL. Confirm where it is running before relying on this.', json(handover ?? null), url ? ctx.iso() : null, ctx.iso());
    audit(ctx, { actor, venture_id: ventureId, action: 'release.from_ai_company', entity_type: 'release', entity_id: rid, detail: { job_id: job.id, version: `v${n}`, url, mocked } });
    return { release_id: rid, deployment_id: did, version: `v${n}`, url };
  });
}

export function productOverview(ctx, ventureId) {
  const products = all(ctx.db, 'SELECT * FROM products WHERE venture_id=? ORDER BY created_at', ventureId);
  const requirements = all(ctx.db, `SELECT r.*, e.claim evidence_claim, e.kind evidence_kind FROM requirements r LEFT JOIN evidence e ON e.id=r.evidence_id WHERE r.venture_id=? ORDER BY CASE r.priority WHEN 'must' THEN 0 WHEN 'should' THEN 1 WHEN 'could' THEN 2 ELSE 3 END, r.created_at`, ventureId);
  const items = all(ctx.db, 'SELECT * FROM roadmap_items WHERE venture_id=? ORDER BY CASE horizon WHEN \'now\' THEN 0 WHEN \'next\' THEN 1 ELSE 2 END, created_at', ventureId);
  const links = all(ctx.db, 'SELECT * FROM roadmap_requirements WHERE roadmap_item_id IN (SELECT id FROM roadmap_items WHERE venture_id=?)', ventureId);
  for (const it of items) it.requirement_ids = links.filter((l) => l.roadmap_item_id === it.id).map((l) => l.requirement_id);
  const releases = all(ctx.db, 'SELECT * FROM releases WHERE venture_id=? ORDER BY created_at DESC', ventureId);
  const deployments = all(ctx.db, 'SELECT * FROM deployments WHERE venture_id=? ORDER BY created_at DESC', ventureId);
  for (const d of deployments) d.detail = parse(d.detail_json, null);
  const unevidenced = requirements.filter((r) => r.status !== 'dropped' && !r.evidence_id).length;
  return {
    products, requirements, roadmap: items, releases, deployments,
    counts: { requirements: requirements.length, accepted: requirements.filter((r) => r.status === 'accepted').length, built: requirements.filter((r) => r.status === 'built').length, unevidenced },
    notes: [
      unevidenced ? `${unevidenced} open requirement(s) cite no recorded evidence. They are scope decisions, not validated needs.` : null,
      deployments.some((d) => d.source === 'ai_company' && d.status === 'pending') ? 'One or more AI Company deployments have no URL, so they are not marked live.' : null,
    ].filter(Boolean),
    today: dayOf(ctx.iso()),
  };
}
