import { z } from 'zod';
import { all, get, run, id, json } from './db.js';
import { audit } from './audit.js';
import { bad, conflict } from './context.js';
import { STAGES } from './domain.js';
import { monthlyEquivalent } from './finance.js';

/*
  Stage gates, criteria and the decision to keep going.

  A venture studio's real work is not running one business. It is deciding,
  repeatedly and under uncertainty, which businesses deserve the next month of
  attention and money. Everything in this module exists so that decision leaves
  a record a person can be held to.

  Three rules shape it:

  1. Criteria are written down BEFORE the stage is attempted. A target invented
     after the result is not a target, and a studio that moves its own goalposts
     learns nothing from eight ventures.

  2. Whether a criterion is met is read from stored records, not asserted. The
     spec's instruction is blunt about this: an idea is not validated because an
     agent likes it. Where no record can settle it, the criterion is marked as a
     judgement and a named person has to say so and why.

  3. A venture can still advance with criteria unmet, because sometimes the
     target was wrong and the business is fine. But it cannot do so quietly: the
     decision records which criteria were unmet and the person has to
     acknowledge them in writing.
*/

/**
 * What a criterion can be measured against. Each one reads records this system
 * already holds. Anything that cannot be counted from records is a judgement,
 * and a judgement needs a person.
 */
export const MEASURES = {
  paying_customers: {
    label: 'Paying customers',
    describes: 'Customers with an active subscription recorded against them.',
    read: (ctx, v) => get(ctx.db, `SELECT COUNT(DISTINCT c.id) n FROM customers c
      JOIN subscriptions s ON s.customer_id = c.id AND s.status='active'
      WHERE c.venture_id=? AND c.status='active'`, v.id).n,
  },
  active_subscriptions: {
    label: 'Active subscriptions',
    describes: 'Subscription records in the active state.',
    read: (ctx, v) => get(ctx.db, `SELECT COUNT(*) n FROM subscriptions WHERE venture_id=? AND status='active'`, v.id).n,
  },
  mrr_cents: {
    label: 'MRR',
    money: true,
    describes: 'Monthly-equivalent amount of active subscriptions, in the base currency only.',
    read: (ctx, v) => all(ctx.db, `SELECT amount_cents, interval FROM subscriptions WHERE venture_id=? AND status='active' AND currency=?`, v.id, v.base_currency)
      .reduce((n, s) => n + Math.round(monthlyEquivalent(s)), 0),
  },
  revenue_cents: {
    label: 'Revenue recorded',
    money: true,
    describes: 'Every revenue record ever dated against this venture, in the base currency only.',
    read: (ctx, v) => get(ctx.db, `SELECT COALESCE(SUM(amount_cents),0) n FROM revenue_records WHERE venture_id=? AND currency=?`, v.id, v.base_currency).n,
  },
  won_deals: {
    label: 'Deals won',
    describes: 'Deals closed with a won outcome.',
    read: (ctx, v) => get(ctx.db, `SELECT COUNT(*) n FROM deals WHERE venture_id=? AND status='won'`, v.id).n,
  },
  customer_interviews: {
    label: 'Customer interviews',
    describes: 'Knowledge sources recorded as interviews. This is the evidence a validation stage rests on.',
    read: (ctx, v) => get(ctx.db, `SELECT COUNT(*) n FROM knowledge_sources WHERE venture_id=? AND kind='interview'`, v.id).n,
  },
  shipped_releases: {
    label: 'Releases shipped',
    describes: 'Releases recorded as shipped.',
    read: (ctx, v) => get(ctx.db, `SELECT COUNT(*) n FROM releases WHERE venture_id=? AND status='shipped'`, v.id).n,
  },
  judgement: {
    label: 'A person decides',
    describes: 'Nothing stored can settle this. A named person records met or not met, and why.',
    read: () => null,
  },
};

const Criterion = z.object({
  stage: z.enum(STAGES),
  title: z.string().min(4).max(200),
  measure: z.enum(Object.keys(MEASURES)),
  comparator: z.enum(['at_least', 'at_most']).optional(),
  target_value: z.number().int().min(0).optional(),
  due_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export function createCriterion(ctx, actor, ventureId, input) {
  const d = Criterion.parse(input);
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw bad('No such venture');
  if (v.status === 'archived') throw conflict('This venture is closed. Writing new criteria for it would record an intention nobody holds.');
  if (d.measure === 'judgement') {
    if (d.target_value != null) throw bad('A judgement has no target to count against. Describe what you will look for in the title.');
  } else if (d.target_value == null) {
    throw bad(`${MEASURES[d.measure].label} needs a target value. Without one there is nothing to meet.`);
  }
  if (STAGES.indexOf(d.stage) < STAGES.indexOf(v.stage)) {
    throw bad(`This venture is already past ${d.stage}. A criterion written after the fact is not a criterion.`);
  }
  const cid = id();
  const now = ctx.iso();
  run(ctx.db, `INSERT INTO criteria (id,venture_id,stage,title,measure,comparator,target_value,currency,due_on,is_demo,created_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)`,
  cid, ventureId, d.stage, d.title, d.measure, d.comparator ?? 'at_least', d.target_value ?? null,
  MEASURES[d.measure].money ? v.base_currency : null, d.due_on ?? null, actor.id, now, now);
  audit(ctx, { actor, venture_id: ventureId, action: 'criterion.created', entity_type: 'criterion', entity_id: cid, detail: { stage: d.stage, measure: d.measure, target: d.target_value ?? null } });
  return evaluateOne(ctx, v, get(ctx.db, 'SELECT * FROM criteria WHERE id=?', cid));
}

/** A judgement criterion is settled by a named person, with a reason, and can be changed later. */
export function judgeCriterion(ctx, actor, criterionId, { judged, note }) {
  const c = get(ctx.db, 'SELECT * FROM criteria WHERE id=?', criterionId);
  if (!c) throw bad('No such criterion');
  if (c.measure !== 'judgement') throw conflict(`${MEASURES[c.measure].label} is read from records. It cannot be marked met by hand.`);
  if (!['met', 'not_met'].includes(judged)) throw bad('judged must be met or not_met');
  if (!note || note.trim().length < 10) throw bad('Say what you saw. A judgement with no reason is not evidence.');
  run(ctx.db, 'UPDATE criteria SET judged=?, judged_note=?, judged_by=?, judged_at=?, updated_at=? WHERE id=?',
    judged, note.trim(), actor.id, ctx.iso(), ctx.iso(), criterionId);
  audit(ctx, { actor, venture_id: c.venture_id, action: 'criterion.judged', entity_type: 'criterion', entity_id: criterionId, detail: { judged, note: note.trim() } });
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', c.venture_id);
  return evaluateOne(ctx, v, get(ctx.db, 'SELECT * FROM criteria WHERE id=?', criterionId));
}

export function deleteCriterion(ctx, actor, criterionId) {
  const c = get(ctx.db, 'SELECT * FROM criteria WHERE id=?', criterionId);
  if (!c) throw bad('No such criterion');
  const v = get(ctx.db, 'SELECT stage FROM ventures WHERE id=?', c.venture_id);
  if (STAGES.indexOf(c.stage) < STAGES.indexOf(v.stage)) throw conflict('That stage is already decided. Its criteria are part of the record.');
  run(ctx.db, 'DELETE FROM criteria WHERE id=?', criterionId);
  audit(ctx, { actor, venture_id: c.venture_id, action: 'criterion.removed', entity_type: 'criterion', entity_id: criterionId, detail: { title: c.title } });
  return { removed: true };
}

function evaluateOne(ctx, v, c, today = null) {
  const now = today ?? ctx.now().toISOString().slice(0, 10);
  const spec = MEASURES[c.measure];
  const base = {
    id: c.id, venture_id: c.venture_id, stage: c.stage, title: c.title, measure: c.measure,
    measure_label: spec.label, describes: spec.describes, comparator: c.comparator,
    target_value: c.target_value, currency: c.currency, due_on: c.due_on, is_demo: !!c.is_demo,
    overdue: !!(c.due_on && c.due_on < now),
  };
  if (c.measure === 'judgement') {
    return {
      ...base,
      actual_value: null,
      state: c.judged === 'met' ? 'met' : c.judged === 'not_met' ? 'not_met' : 'awaiting_judgement',
      judged_note: c.judged_note, judged_at: c.judged_at,
      basis: c.judged ? 'Recorded by a person.' : 'Nobody has recorded a view yet.',
    };
  }
  const actual = spec.read(ctx, v);
  const met = c.comparator === 'at_most' ? actual <= c.target_value : actual >= c.target_value;
  return { ...base, actual_value: actual, state: met ? 'met' : 'not_met', basis: 'Counted from stored records at request time.' };
}

/** Every criterion for a venture, evaluated now. */
export function criteriaFor(ctx, ventureId, stage = null) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw bad('No such venture');
  const rows = stage
    ? all(ctx.db, 'SELECT * FROM criteria WHERE venture_id=? AND stage=? ORDER BY created_at', ventureId, stage)
    : all(ctx.db, 'SELECT * FROM criteria WHERE venture_id=? ORDER BY stage, created_at', ventureId);
  return rows.map((c) => evaluateOne(ctx, v, c));
}

/** What stands between this venture and the next stage. */
export function gateFor(ctx, ventureId) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw bad('No such venture');
  const i = STAGES.indexOf(v.stage);
  const next = STAGES[i + 1] ?? null;
  const criteria = criteriaFor(ctx, ventureId, v.stage);
  const unmet = criteria.filter((c) => c.state !== 'met');
  const decisions = all(ctx.db, 'SELECT * FROM venture_decisions WHERE venture_id=? ORDER BY decided_at DESC LIMIT 10', ventureId)
    .map((d) => ({ ...d, is_demo: !!d.is_demo, unmet_acknowledged: !!d.unmet_acknowledged, evidence: JSON.parse(d.evidence_json) }));
  return {
    venture_id: ventureId,
    stage: v.stage,
    next_stage: next,
    status: v.status,
    criteria,
    met_count: criteria.length - unmet.length,
    unmet,
    can_advance_cleanly: !!next && criteria.length > 0 && unmet.length === 0,
    notes: [
      criteria.length ? null : `No criteria are recorded for ${v.stage}. Nothing here can tell you whether this stage worked.`,
      next ? null : 'This venture is at the last stage. From here the decision is a portfolio review, not a gate.',
      unmet.some((c) => c.state === 'awaiting_judgement') ? 'Some criteria need a person to look and record what they saw.' : null,
    ].filter(Boolean),
    last_decision: decisions[0] ?? null,
    decisions,
  };
}

const Decision = z.object({
  kind: z.enum(['stage_gate', 'portfolio_review']),
  decision: z.enum(['advance', 'revise', 'hold', 'scale', 'pause', 'stop']),
  rationale: z.string().min(20).max(4000),
  acknowledge_unmet: z.boolean().optional(),
});

const ALLOWED = {
  stage_gate: ['advance', 'revise', 'hold', 'stop'],
  portfolio_review: ['scale', 'hold', 'pause', 'stop'],
};

/**
 * Record what was decided and why, and let the decision take effect.
 *
 * The evidence as it stood is written into the record, so a later reader sees
 * what the decider saw rather than what the numbers became.
 */
export function decide(ctx, actor, ventureId, input) {
  const d = Decision.parse(input);
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) throw bad('No such venture');
  if (v.status === 'archived') throw conflict('This venture is closed. There is nothing left to decide.');
  if (!ALLOWED[d.kind].includes(d.decision)) throw bad(`A ${d.kind.replace('_', ' ')} can be ${ALLOWED[d.kind].join(', ')}.`);

  const gate = gateFor(ctx, ventureId);
  const unmet = gate.unmet;

  if (d.decision === 'advance') {
    if (!gate.next_stage) throw conflict('This venture is already at the last stage.');
    if (!gate.criteria.length) throw conflict(`Nothing is recorded for ${v.stage}, so there is nothing to advance on. Write the criteria first, even now.`);
    if (unmet.length && !d.acknowledge_unmet) {
      throw conflict(`${unmet.length} criteria for ${v.stage} are not met: ${unmet.map((c) => c.title).join('; ')}. You can still advance, but you have to acknowledge them.`);
    }
  }
  if (d.decision === 'scale' && unmet.length && !d.acknowledge_unmet) {
    throw conflict(`${unmet.length} criteria are not met. Scaling past them has to be acknowledged.`);
  }

  const did = id();
  const now = ctx.iso();
  const toStage = d.decision === 'advance' ? gate.next_stage : null;
  const evidence = {
    criteria: gate.criteria.map((c) => ({ title: c.title, measure: c.measure, target: c.target_value, actual: c.actual_value, state: c.state })),
    unmet_titles: unmet.map((c) => c.title),
    captured_at: now,
  };
  run(ctx.db, `INSERT INTO venture_decisions (id,venture_id,kind,from_stage,to_stage,decision,rationale,unmet_acknowledged,evidence_json,is_demo,decided_by,decided_at)
    VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`,
  did, ventureId, d.kind, v.stage, toStage, d.decision, d.rationale.trim(), unmet.length && d.acknowledge_unmet ? 1 : 0, json(evidence), actor.id, now);

  // The decision is the thing that moves a venture. Nothing else may.
  if (toStage) run(ctx.db, 'UPDATE ventures SET stage=?, updated_at=? WHERE id=?', toStage, now, ventureId);
  if (d.decision === 'pause') run(ctx.db, "UPDATE ventures SET status='paused', updated_at=? WHERE id=?", now, ventureId);
  if (d.decision === 'stop') {
    run(ctx.db, "UPDATE ventures SET status='archived', updated_at=? WHERE id=?", now, ventureId);
    for (const t of all(ctx.db, `SELECT id FROM tasks WHERE venture_id=? AND status IN ('created','planned','awaiting_approval','queued')`, ventureId)) {
      run(ctx.db, "UPDATE tasks SET status='cancelled', updated_at=?, finished_at=? WHERE id=?", now, now, t.id);
    }
  }

  audit(ctx, { actor, venture_id: ventureId, action: 'venture.decided', entity_type: 'venture_decision', entity_id: did,
    detail: { kind: d.kind, decision: d.decision, from: v.stage, to: toStage, unmet: evidence.unmet_titles } });
  return { ...get(ctx.db, 'SELECT * FROM venture_decisions WHERE id=?', did), evidence, unmet_acknowledged: !!(unmet.length && d.acknowledge_unmet) };
}

export function decisionsFor(ctx, ventureId) {
  return all(ctx.db, 'SELECT * FROM venture_decisions WHERE venture_id=? ORDER BY decided_at DESC', ventureId)
    .map((d) => ({ ...d, is_demo: !!d.is_demo, unmet_acknowledged: !!d.unmet_acknowledged, evidence: JSON.parse(d.evidence_json) }));
}

/** Days since the last decision of any kind, or null if there has never been one. */
export function daysSinceDecision(ctx, ventureId) {
  const last = get(ctx.db, 'SELECT decided_at FROM venture_decisions WHERE venture_id=? ORDER BY decided_at DESC LIMIT 1', ventureId);
  if (!last) return null;
  return Math.floor((ctx.now().getTime() - new Date(last.decided_at).getTime()) / 864e5);
}

/**
 * A stage the build engine moved, not a person.
 *
 * Submitting a brief and seeing a deployment come back are real events, and
 * they genuinely do move a venture along. They are still stage changes, so
 * they leave the same record a person's decision leaves, attributed to the
 * system and carrying what actually happened as its evidence. Criteria are not
 * checked here: the deployment is the evidence, and blocking the integration
 * on a gate nobody wrote would only teach people to stop recording criteria.
 */
export function advanceFromSystem(ctx, ventureId, toStage, rationale, evidence = {}) {
  const v = get(ctx.db, 'SELECT * FROM ventures WHERE id=?', ventureId);
  if (!v) return null;
  if (v.stage === toStage) return null;
  const did = id();
  const now = ctx.iso();
  run(ctx.db, `INSERT INTO venture_decisions (id,venture_id,kind,from_stage,to_stage,decision,rationale,unmet_acknowledged,evidence_json,is_demo,decided_by,decided_at)
    VALUES (?,?,'stage_gate',?,?,'advance',?,0,?,?,'system',?)`,
  did, ventureId, v.stage, toStage, rationale, json({ ...evidence, captured_at: now, by: 'system' }), v.is_demo ?? 0, now);
  run(ctx.db, 'UPDATE ventures SET stage=?, updated_at=? WHERE id=?', toStage, now, ventureId);
  return did;
}
