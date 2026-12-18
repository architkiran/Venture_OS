import { z } from 'zod';
import { all, get, run, id } from './db.js';
import { audit } from './audit.js';
import { bad, notFound } from './context.js';
import { dayOf } from './reports.js';

export const SOURCE_KINDS = ['interview', 'survey', 'report', 'dataset', 'article', 'vendor_doc', 'regulation', 'internal', 'other'];
export const CREDIBILITY = ['high', 'medium', 'low', 'unknown'];
// What a source is worth depends on who is talking about whom.
const SELF_INTERESTED = ['vendor_doc'];

export const SourceInput = z.object({
  title: z.string().min(3).max(240), kind: z.enum(SOURCE_KINDS),
  url: z.string().url().optional(), publisher: z.string().max(200).optional(),
  published_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accessed_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  credibility: z.enum(CREDIBILITY).default('unknown'),
  paywalled: z.boolean().default(false), notes: z.string().max(2000).optional(),
});

export function addSource(ctx, actor, ventureId, body) {
  const b = SourceInput.parse(body);
  const today = dayOf(ctx.iso());
  if (b.published_on && b.published_on > today) throw bad('A source cannot have been published in the future');
  if (b.kind === 'interview' && b.url) throw bad('An interview is not a link. Record who you spoke to in the notes instead.');
  if (SELF_INTERESTED.includes(b.kind) && b.credibility === 'high') throw bad('A vendor document describes its own product. Record it as medium at best, and keep the claim it supports marked as a vendor claim.');
  const sid = id();
  run(ctx.db, 'INSERT INTO knowledge_sources (id,venture_id,title,kind,url,publisher,published_on,accessed_on,credibility,paywalled,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    sid, ventureId, b.title, b.kind, b.url ?? null, b.publisher ?? null, b.published_on ?? null, b.accessed_on ?? today, b.credibility, b.paywalled ? 1 : 0, b.notes ?? null, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'knowledge_source.added', entity_type: 'knowledge_source', entity_id: sid, detail: { kind: b.kind, credibility: b.credibility } });
  return { id: sid };
}

export function citeSource(ctx, actor, ventureId, evidenceId, sourceId) {
  const e = get(ctx.db, 'SELECT * FROM evidence WHERE id=? AND venture_id=?', evidenceId, ventureId);
  if (!e) throw notFound('Evidence not found');
  if (sourceId && !get(ctx.db, 'SELECT 1 x FROM knowledge_sources WHERE id=? AND venture_id=?', sourceId, ventureId)) throw bad('Unknown source for this venture');
  run(ctx.db, 'UPDATE evidence SET source_id=? WHERE id=?', sourceId ?? null, e.id);
  audit(ctx, { actor, venture_id: ventureId, action: 'evidence.source_cited', entity_type: 'evidence', entity_id: e.id, detail: { source_id: sourceId ?? null } });
  return { ok: true };
}

export function knowledgeOverview(ctx, ventureId) {
  const sources = all(ctx.db, 'SELECT * FROM knowledge_sources WHERE venture_id=? ORDER BY created_at DESC', ventureId);
  const evidence = all(ctx.db, 'SELECT id, claim, kind, confidence, source_id FROM evidence WHERE venture_id=?', ventureId);
  for (const s of sources) { s.paywalled = !!s.paywalled; s.cited_by = evidence.filter((e) => e.source_id === s.id).length; }
  const uncited = evidence.filter((e) => ['primary', 'secondary'].includes(e.kind) && !e.source_id);
  const weak = evidence.filter((e) => e.source_id && ['low', 'unknown'].includes(sources.find((s) => s.id === e.source_id)?.credibility));
  return {
    sources, evidence_count: evidence.length,
    uncited_evidence: uncited.map((e) => ({ id: e.id, claim: e.claim, kind: e.kind })),
    weakly_sourced_evidence: weak.map((e) => ({ id: e.id, claim: e.claim, credibility: sources.find((s) => s.id === e.source_id).credibility })),
    by_credibility: CREDIBILITY.map((c) => ({ credibility: c, sources: sources.filter((s) => s.credibility === c).length })),
    notes: [
      'A source is where a claim came from. Recording one does not make the claim true, and credibility is your judgement, not a score.',
      uncited.length ? `${uncited.length} piece(s) of primary or secondary evidence name no source.` : null,
      sources.some((s) => s.paywalled) ? 'Some sources are paywalled, so a colleague may not be able to check them.' : null,
    ].filter(Boolean),
  };
}
