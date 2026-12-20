import { h, kpi, table, badge, money, moneyMap, ago, label, modal, field, toast, lineChart, actionLabel } from '../ui.js';
import { get, post, patch, del } from '../api.js';

const TABS = [['overview', 'Overview'], ['gate', 'Gate and decisions'], ['strategy', 'Strategy and plan'], ['research', 'Research and evidence'], ['product', 'Product and engineering'], ['marketing', 'Marketing'], ['sales', 'Sales pipeline'], ['support', 'Support'], ['operations', 'Operations'], ['customers', 'Customers'], ['finance', 'Finance'], ['capital', 'Capital'], ['tasks', 'Tasks'], ['agents', 'Agents'], ['documents', 'Documents'], ['reports', 'Reports'], ['activity', 'Activity'], ['settings', 'Settings']];
const PLANNED = [['analytics', 'Product analytics']];

export async function workspace({ id, tab }, state) {
  const v = await get(`/ventures/${id}`);
  const body = h('div', null);
  const view = { overview, gate, capital, strategy, research, product, marketing, sales, support, operations, customers, finance, tasks, agents, documents, reports, activity, settings }[tab];
  if (view) body.append(await view(v, state));
  else if (PLANNED.some(([k]) => k === tab)) body.append(h('div', { class: 'card' }, h('h2', null, PLANNED.find(([k]) => k === tab)[1]), h('p', { class: 'muted' }, 'Planned. This section has no backend yet, so it is not shown as working. Related work can already be tracked in Tasks and Documents.')));
  else body.append(h('div', { class: 'empty' }, 'Unknown section'));
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumbs' }, h('a', { href: '#/ventures' }, 'Ventures'), ' / ', v.name), h('h1', null, v.name), h('div', { class: 'row' }, badge(v.status), h('span', { class: 'muted' }, `Stage: ${label(v.stage)}`), v.is_demo ? badge('warn', 'Demo data') : null))),
    h('nav', { class: 'tabs' }, [...TABS.map(([k, l]) => h('a', { href: `#/v/${id}/${k}`, class: k === tab ? 'active' : '' }, l)), ...PLANNED.map(([k, l]) => h('a', { href: `#/v/${id}/${k}`, class: `planned ${k === tab ? 'active' : ''}` }, l))]), body);
}

const dl = (pairs) => h('dl', { class: 'kv' }, pairs.flatMap(([k, val]) => [h('dt', null, k), h('dd', null, val ?? h('span', { class: 'muted' }, 'Unknown'))]));

async function overview(v) {
  const [tasks, agents, activity] = await Promise.all([get(`/ventures/${v.id}/tasks`), get(`/ventures/${v.id}/agents`), get(`/ventures/${v.id}/activity`)]);
  const fin = v.caps['finance.read'] ? await get(`/ventures/${v.id}/finance?days=30`) : null;
  const m = (k) => fin?.metrics.find((x) => x.key === k);
  const open = tasks.filter((t) => ['awaiting_approval', 'queued', 'running', 'planned'].includes(t.status)).length;
  return h('div', { class: 'stack' },
    v.unknowns.length ? h('div', { class: 'banner info' }, `Unknown from intake: ${v.unknowns.map((u) => u.replace(/_/g, ' ')).join(', ')}. Each has a task.`) : null,
    h('div', { class: 'grid g4' },
      fin ? kpi('Revenue (30d)', moneyMap(m('revenue').value), m('revenue').definition, { def: m('revenue').definition }) : kpi('Revenue', 'No access', 'Finance needs a finance role', { na: true }),
      fin ? kpi('MRR', moneyMap(m('mrr').value), 'Active subscriptions') : kpi('MRR', 'No access', '', { na: true }),
      kpi('Open tasks', String(open), `${tasks.filter((t) => t.status === 'failed').length} failed`),
      kpi('Agents', String(agents.filter((a) => a.status !== 'retired').length), 'Run only while the server is up and tasks are queued')),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Venture')), dl([['Description', v.description || null], ['Industry', v.industry], ['Target customer', v.target_customer], ['Geography', v.geography], ['Objective', v.primary_objective], ['Base currency', v.base_currency], ['Your role', label(v.my_role)]])),
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Recent activity')), activity.length ? h('div', { class: 'stack' }, activity.slice(0, 8).map((a) => h('div', { class: 'row small', style: 'justify-content:space-between' }, h('span', null, actionLabel(a.action), ' ', h('span', { class: 'muted' }, a.actor_type)), h('span', { class: 'muted' }, ago(a.at))))) : h('div', { class: 'muted' }, 'No activity yet.'))));
}

async function strategy(v) {
  const [objs, krs, risks, exps] = await Promise.all([get(`/ventures/${v.id}/objectives`), get(`/ventures/${v.id}/key-results`), get(`/ventures/${v.id}/risks`), get(`/ventures/${v.id}/experiments`)]);
  return h('div', { class: 'stack' },
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Objectives and key results'), v.caps.manage ? h('button', { class: 'btn small', onclick: () => newObjective(v) }, 'Add objective') : null),
      objs.length ? objs.map((o) => h('div', { class: 'stack', style: 'margin-bottom:16px' }, h('h3', null, `${o.title} (${o.quarter}, owner ${o.owner})`),
        table([{ title: 'Key result', key: 'title' }, { title: 'Baseline', num: true, key: 'baseline' }, { title: 'Current', num: true, render: (k) => h('strong', null, k.current) }, { title: 'Target', num: true, key: 'target' }, { title: 'Deadline', key: 'deadline' }, { title: 'Source', key: 'measurement_source' },
          { title: '', render: (k) => v.caps.manage ? h('button', { class: 'btn small', onclick: () => updateKr(k) }, 'Update') : null }], krs.filter((k) => k.objective_id === o.id)))) : h('div', { class: 'empty' }, 'No objectives yet. Each needs an owner, baseline, target, deadline and measurement source.')),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Risk register'), v.caps['evidence.write'] ? h('button', { class: 'btn small', onclick: () => newRisk(v) }, 'Add risk') : null),
      table([{ title: 'Risk', key: 'title' }, { title: 'Category', key: 'category' }, { title: 'Severity', render: (r) => badge(r.severity) }, { title: 'Status', render: (r) => badge(r.status) }, { title: 'Professional review', render: (r) => r.needs_professional_review ? badge('warn', 'Needed') : '' }], risks, { empty: 'No risks registered. That is not evidence of no risk.' })),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Experiments'), v.caps['tasks.write'] ? h('button', { class: 'btn small', onclick: () => newExperiment(v) }, 'Add experiment') : null),
      table([{ title: 'Hypothesis', key: 'hypothesis' }, { title: 'Intervention', key: 'intervention' }, { title: 'Success metric', key: 'success_metric' }, { title: 'Status', render: (e) => badge(e.status === 'concluded' ? 'completed' : e.status, label(e.status)) }, { title: 'Decision', render: (e) => e.decision ? label(e.decision) : '' },
        { title: '', render: (e) => e.status !== 'concluded' && v.caps['tasks.write'] ? h('button', { class: 'btn small', onclick: () => conclude(v, e) }, 'Record result') : null }], exps, { empty: 'No experiments. A result needs a measured value before it can be called a success.' })));
}
const rerender = () => { const l = location.hash; location.hash = '#/'; setTimeout(() => (location.hash = l), 0); };
function newObjective(v) {
  const title = h('input'), q = h('input', { placeholder: '2026-Q1' }), owner = h('input'), kt = h('input'), base = h('input', { type: 'number' }), tgt = h('input', { type: 'number' }), dl = h('input', { type: 'date' }), src = h('input', { placeholder: 'e.g. Stripe export, CRM, manual count' });
  modal('New objective', h('div', null, field('Objective', title), field('Quarter', q), field('Owner', owner), h('h3', null, 'First key result'), field('Key result', kt), field('Baseline', base), field('Target', tgt), field('Deadline', dl), field('Measurement source', src)), [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/objectives`, { title: title.value, quarter: q.value, owner: owner.value, key_results: [{ title: kt.value, baseline: Number(base.value), target: Number(tgt.value), deadline: dl.value, measurement_source: src.value }] }); rerender(); } }]);
}
function updateKr(k) { const c = h('input', { type: 'number', value: k.current }); modal('Update key result', field(k.title, c, 'Record only a measured value from the stated source.'), [{ label: 'Save', run: async () => { await patch(`/ventures/${k.venture_id}/key-results/${k.id}`, { current: Number(c.value) }); rerender(); } }]); }
function newRisk(v) {
  const t = h('input'), c = h('input', { placeholder: 'privacy, security, market, legal...' }), s = h('select', null, ['low', 'medium', 'high', 'critical'].map((x) => h('option', { value: x }, x))), p = h('input', { type: 'checkbox' });
  modal('Register risk', h('div', null, field('Risk', t), field('Category', c), field('Severity', s), h('label', { class: 'row' }, p, 'Needs review by a qualified professional (legal, tax, security, regulatory)')), [{ label: 'Add', run: async () => { await post(`/ventures/${v.id}/risks`, { title: t.value, category: c.value, severity: s.value, needs_professional_review: p.checked }); rerender(); } }]);
}
function newExperiment(v) {
  const hy = h('textarea'), seg = h('input'), iv = h('input'), mt = h('input'), bud = h('input', { type: 'number', placeholder: 'cents' }), dur = h('input', { type: 'number', placeholder: 'days' });
  modal('New experiment', h('div', null, field('Hypothesis', hy), field('Target segment', seg), field('Intervention', iv), field('Success metric', mt), field('Budget (cents)', bud), field('Duration (days)', dur)), [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/experiments`, { hypothesis: hy.value, target_segment: seg.value || undefined, intervention: iv.value, success_metric: mt.value, budget_cents: Number(bud.value) || 0, duration_days: Number(dur.value) || undefined }); rerender(); } }]);
}
function conclude(v, e) {
  const val = h('input', { type: 'number' }), unit = h('input'), obs = h('textarea'), dec = h('select', null, ['continue', 'change', 'scale', 'stop'].map((x) => h('option', { value: x }, x)));
  modal('Record experiment result', h('div', null, h('p', { class: 'muted' }, e.success_metric), field('Measured value', val), field('Unit', unit), field('What you observed', obs), field('Decision', dec)), [{ label: 'Save result', run: async () => { await post(`/ventures/${v.id}/experiments/${e.id}/conclude`, { measured_value: Number(val.value), measured_unit: unit.value, observation: obs.value, decision: dec.value }); rerender(); } }]);
}

async function research(v) {
  const [ev, k] = await Promise.all([get(`/ventures/${v.id}/evidence`), get(`/ventures/${v.id}/knowledge`)]);
  const w = v.caps['evidence.write'];
  const src = (id) => k.sources.find((s) => s.id === id);
  return h('div', { class: 'stack' },
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Evidence'), w ? h('button', { class: 'btn small', onclick: () => addEvidence(v) }, 'Add evidence') : null),
      h('p', { class: 'note' }, 'Primary evidence comes from real customers. Vendor claims cannot be high confidence. Assumptions and hypotheses are labelled as such.'),
      table([{ title: 'Claim', key: 'claim' },
        { title: 'Type', render: (e) => badge(e.kind === 'primary' ? 'ok' : e.kind === 'assumption' || e.kind === 'hypothesis' ? 'warn' : '', label(e.kind)) },
        { title: 'Confidence', key: 'confidence' },
        { title: 'Source', render: (e) => {
          if (!w) return src(e.source_id)?.title ?? e.source_note ?? h('span', { class: 'muted' }, 'None recorded');
          return h('select', { 'aria-label': 'Source', onchange: async (ev2) => { await post(`/ventures/${v.id}/evidence/${e.id}/source`, { source_id: ev2.target.value || null }); rerender(); } },
            [h('option', { value: '' }, 'None recorded'), ...k.sources.map((s) => h('option', { value: s.id, selected: s.id === e.source_id }, `${s.title} (${s.credibility})`))]);
        } },
        { title: 'Observed', render: (e) => e.observed_on ?? '' }], ev, { empty: 'No evidence recorded.' })),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Knowledge sources'), w ? h('button', { class: 'btn small', onclick: () => addSource(v) }, 'Add source') : null),
      h('div', { class: 'banner info' }, k.notes.join(' ')),
      k.weakly_sourced_evidence.length ? h('div', { class: 'banner warn' }, `${k.weakly_sourced_evidence.length} claim(s) rest on a source you rated low or unknown.`) : null,
      table([{ title: 'Source', render: (s) => h('div', null, s.url ? h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title) : h('strong', null, s.title), s.notes ? h('div', { class: 'small muted' }, s.notes) : null) },
        { title: 'Kind', render: (s) => label(s.kind) },
        { title: 'Publisher', render: (s) => s.publisher ?? '' },
        { title: 'Published', render: (s) => s.published_on ?? h('span', { class: 'muted' }, 'Unknown') },
        { title: 'Credibility', render: (s) => badge(s.credibility === 'high' ? 'ok' : s.credibility === 'low' ? 'warn' : s.credibility === 'unknown' ? 'warn' : '', s.credibility) },
        { title: 'Access', render: (s) => s.paywalled ? badge('warn', 'Paywalled') : h('span', { class: 'muted small' }, 'Open') },
        { title: 'Cited by', num: true, render: (s) => String(s.cited_by) }], k.sources, { empty: 'No sources. A source is where a claim came from, so a colleague can check it.' }),
      k.uncited_evidence.length ? h('details', null, h('summary', { class: 'small' }, `Evidence naming no source (${k.uncited_evidence.length})`),
        h('ul', { class: 'small tight' }, k.uncited_evidence.map((e) => h('li', null, e.claim, ' ', h('span', { class: 'muted' }, `(${e.kind})`))))) : null));
}
function addEvidence(v) {
  const claim = h('textarea'), kind = h('select', null, ['primary', 'secondary', 'vendor_claim', 'assumption', 'hypothesis'].map((k) => h('option', { value: k }, label(k)))), conf = h('select', null, ['low', 'medium', 'high'].map((k) => h('option', { value: k }, k))), url = h('input', { type: 'url', placeholder: 'https://' }), note = h('input', { placeholder: 'e.g. Interview with QA lead' }), date = h('input', { type: 'date' });
  modal('Add evidence', h('div', null, field('Claim', claim), field('Type', kind), field('Confidence', conf), field('Source URL', url), field('Or source note', note), field('Observed on', date)), [{ label: 'Save', run: async () => { await post(`/ventures/${v.id}/evidence`, { claim: claim.value, kind: kind.value, confidence: conf.value, source_url: url.value || undefined, source_note: note.value || undefined, observed_on: date.value || undefined }); rerender(); } }]);
}
function addSource(v) {
  const t = h('input'), kind = h('select', null, ['interview', 'survey', 'report', 'dataset', 'article', 'vendor_doc', 'regulation', 'internal', 'other'].map((x) => h('option', { value: x }, label(x))));
  const url = h('input', { type: 'url', placeholder: 'https://' }), pub = h('input'), on = h('input', { type: 'date' });
  const cred = h('select', null, ['high', 'medium', 'low', 'unknown'].map((x) => h('option', { value: x, selected: x === 'unknown' }, label(x))));
  const pay = h('input', { type: 'checkbox' }), notes = h('textarea', { placeholder: 'Who you spoke to, what it covers, what it does not' });
  modal('Add knowledge source', h('div', null,
    h('p', { class: 'note' }, 'Recording a source does not make its claim true. Credibility is your judgement, and a vendor describing its own product cannot be rated high.'),
    field('Title', t), field('Kind', kind), field('URL', url, 'Leave empty for an interview; put who you spoke to in the notes.'), field('Publisher', pub), field('Published on', on), field('Credibility', cred),
    h('label', { class: 'row' }, pay, 'Paywalled'), field('Notes', notes)),
    [{ label: 'Add', run: async () => { await post(`/ventures/${v.id}/knowledge`, { title: t.value, kind: kind.value, url: url.value || undefined, publisher: pub.value || undefined, published_on: on.value || undefined, credibility: cred.value, paywalled: pay.checked, notes: notes.value || undefined }); rerender(); } }]);
}

const BRIEF_TEMPLATE = { product_purpose: '', user_roles: [''], functional_requirements: [''], user_journeys: [], data_model_expectations: '', integrations: [], security_privacy_requirements: '', design_direction: '', acceptance_criteria: [''], testing_requirements: '', deployment_expectations: '' };
const HORIZONS = [['now', 'Now'], ['next', 'Next'], ['later', 'Later']];

async function product(v) {
  const [p, jobs, agents, evidence, inc] = await Promise.all([get(`/ventures/${v.id}/product`), get(`/ventures/${v.id}/ai-company/jobs`), get(`/ventures/${v.id}/agents`), get(`/ventures/${v.id}/evidence`), get(`/ventures/${v.id}/incidents`)]);
  const pm = agents.find((a) => a.tools.includes('aicompany.submit_brief') && a.status !== 'retired');
  const w = v.caps['product.write'];
  const reqById = Object.fromEntries(p.requirements.map((r) => [r.id, r]));
  const prod = (pid) => p.products.find((x) => x.id === pid);
  const released = p.releases.filter((r) => r.status === 'released');

  const card = (it) => h('div', { class: 'tile' },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start;gap:8px' }, h('strong', null, it.title), badge(it.status === 'shipped' ? 'ok' : it.status === 'dropped' ? 'muted' : it.status === 'in_build' ? 'warn' : '', label(it.status))),
    it.detail ? h('p', { class: 'note' }, it.detail) : null,
    h('div', { class: 'small muted' }, `${prod(it.product_id)?.name ?? 'No product'}${it.target_quarter ? ` · ${it.target_quarter}` : ''} · ${it.requirement_ids.length} requirement(s)`),
    it.requirement_ids.length ? h('ul', { class: 'small tight' }, it.requirement_ids.map((rid) => h('li', null, reqById[rid]?.title ?? rid, ' ', h('span', { class: 'muted' }, label(reqById[rid]?.status ?? ''))))) : null,
    w && it.status !== 'shipped' && it.status !== 'dropped' ? h('div', { class: 'row', style: 'margin-top:8px' },
      ...nextStatuses(it.status).map((st) => h('button', { class: 'btn small', onclick: () => moveItem(v, it, st, released) }, st === 'in_build' ? 'Start build' : st === 'shipped' ? 'Mark shipped' : label(st)))) : null);

  return h('div', { class: 'stack' },
    p.notes.length ? h('div', { class: 'banner info' }, p.notes.join(' ')) : null,
    h('div', { class: 'grid g4' },
      kpi('Products', String(p.products.length), p.products.map((x) => x.name).join(', ') || 'None yet'),
      kpi('Requirements', String(p.counts.requirements), `${p.counts.accepted} accepted, ${p.counts.built} built`),
      kpi('Unevidenced', String(p.counts.unevidenced), 'Open requirements with no recorded evidence', { na: p.counts.unevidenced > 0 }),
      kpi('Releases', String(released.length), `${p.deployments.filter((d) => d.status === 'live').length} live deployment(s)`)),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Products'), w ? h('button', { class: 'btn small', onclick: () => newProduct(v) }, 'New product') : null),
      table([{ title: 'Product', key: 'name' }, { title: 'Summary', key: 'summary' }, { title: 'Status', render: (x) => badge(x.status === 'live' ? 'ok' : x.status, label(x.status)) },
        { title: '', render: (x) => w ? h('select', { onchange: async (e) => { await post(`/ventures/${v.id}/products/${x.id}/status`, { status: e.target.value }); rerender(); } }, ['concept', 'building', 'live', 'sunset'].map((st) => h('option', { value: st, selected: st === x.status }, label(st)))) : null }],
        p.products, { empty: 'No product defined yet. A product holds the requirements, roadmap and releases.' })),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Roadmap'), w && p.products.length ? h('button', { class: 'btn small', onclick: () => newRoadmapItem(v, p) }, 'Add roadmap item') : null),
      h('p', { class: 'note' }, 'An item can only start building once every linked requirement is accepted, and can only be marked shipped against a release.'),
      p.roadmap.length ? h('div', { class: 'grid g3' }, HORIZONS.map(([k, lbl]) => h('div', { class: 'stack' }, h('h3', { class: 'col-head' }, lbl), ...(p.roadmap.filter((it) => it.horizon === k).map(card)), p.roadmap.some((it) => it.horizon === k) ? null : h('div', { class: 'empty small' }, 'Nothing here')))) : h('div', { class: 'empty' }, 'No roadmap items.')),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Requirements'), w && p.products.length ? h('button', { class: 'btn small', onclick: () => newRequirement(v, p, evidence) }, 'Add requirement') : null),
      table([{ title: 'Requirement', render: (x) => h('div', null, h('strong', null, x.title), x.detail ? h('div', { class: 'small muted' }, x.detail) : null) },
        { title: 'Product', render: (x) => prod(x.product_id)?.name ?? '' }, { title: 'Type', render: (x) => label(x.kind) },
        { title: 'Priority', render: (x) => badge(x.priority === 'must' ? 'warn' : '', x.priority) },
        { title: 'Evidence', render: (x) => x.evidence_id ? h('span', { title: x.evidence_claim }, badge('ok', label(x.evidence_kind))) : h('span', { class: 'muted small' }, 'None cited') },
        { title: 'Source', render: (x) => label(x.source) },
        { title: 'Status', render: (x) => badge(x.status === 'built' ? 'ok' : x.status === 'dropped' ? 'muted' : x.status === 'accepted' ? '' : 'warn', label(x.status)) },
        { title: '', render: (x) => w ? h('div', { class: 'row' }, ...nextReq(x.status).map((st) => h('button', { class: 'btn small', onclick: async () => { await post(`/ventures/${v.id}/requirements/${x.id}/status`, { status: st }); rerender(); } }, label(st)))) : null }],
        p.requirements, { empty: 'No requirements. Agents can propose them; they land as proposed, never accepted.' })),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Releases and deployments'), v.caps.manage && p.products.length ? h('button', { class: 'btn small', onclick: () => newRelease(v, p) }, 'New release') : null),
      p.releases.length ? h('div', { class: 'stack' }, p.releases.map((rel) => h('details', { class: 'tile' },
        h('summary', null, h('strong', null, `${rel.version} ${rel.title}`), ' ', badge(rel.status === 'released' ? 'ok' : rel.status === 'rolled_back' ? 'warn' : '', label(rel.status)), ' ',
          h('span', { class: 'muted small' }, rel.ai_company_job_id ? 'from AI Company' : prod(rel.product_id)?.name ?? 'No product')),
        h('div', { class: 'stack', style: 'margin-top:10px' },
          rel.notes ? h('p', { class: 'small' }, rel.notes) : null,
          table([{ title: 'Environment', key: 'environment' }, { title: 'Status', render: (d) => badge(d.status === 'live' ? 'ok' : d.status === 'pending' ? 'warn' : d.status, label(d.status)) },
            { title: 'URL', render: (d) => d.url ? h('a', { href: d.url, target: '_blank', rel: 'noopener noreferrer' }, d.url) : h('span', { class: 'muted' }, 'None reported') },
            { title: 'Source', render: (d) => label(d.source) }, { title: 'Note', render: (d) => d.note ?? '' }], p.deployments.filter((d) => d.release_id === rel.id), { empty: 'No deployment recorded.' }),
          v.caps.manage ? h('div', { class: 'row' },
            ...nextRelease(rel.status).map((st) => h('button', { class: 'btn small', onclick: async () => { await post(`/ventures/${v.id}/releases/${rel.id}/status`, { status: st }); rerender(); } }, st === 'released' ? 'Mark released' : label(st))),
            h('button', { class: 'btn small', onclick: () => newDeployment(v, rel) }, 'Record deployment')) : null)))) : h('div', { class: 'empty' }, 'No releases. A deployed AI Company build also creates one here.')),

    incidentsCard(v, inc, p.releases),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'AI Company builds'), v.caps['tasks.write'] ? h('button', { class: 'btn small primary', disabled: !pm, onclick: () => submitBrief(v, pm), title: pm ? '' : 'Create a Product Manager agent first' }, 'Prepare build brief') : null),
      h('p', { class: 'note' }, 'A brief is sent only after you approve it. Status comes from the connected adapter. The local mock adapter simulates progress and builds nothing.'),
      table([{ title: 'Adapter', key: 'adapter' }, { title: 'External id', render: (j) => h('span', { class: 'mono' }, j.external_id) }, { title: 'Status', render: (j) => badge(j.status === 'deployed' ? 'ok' : j.status) }, { title: 'Last polled', render: (j) => ago(j.last_polled_at) }, { title: 'Handover', render: (j) => j.handover_json ? JSON.parse(j.handover_json).notes ?? '' : '' }], jobs, { empty: 'No builds submitted.' }),
      jobs.some((j) => !['deployed', 'failed'].includes(j.status)) && pm ? h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn', onclick: async () => { await post('/tasks', { venture_id: v.id, title: 'Poll AI Company build status', agent_id: pm.id, tool_name: 'aicompany.poll' }); toast('Poll queued. It runs on the next tick (up to 2s).'); } }, 'Poll status')) : null));
}
function incidentsCard(v, inc, releases) {
  const w = v.caps['product.write'];
  const nextInc = { open: ['mitigated', 'resolved'], mitigated: ['resolved', 'open'], resolved: ['open'] };
  const mins = (x) => x == null ? h('span', { class: 'muted' }, '\u2014') : x < 90 ? `${Math.round(x)} min` : `${(x / 60).toFixed(1)} h`;
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Incidents'), w ? h('button', { class: 'btn small', onclick: () => newIncident(v, releases) }, 'Open incident') : null),
    inc.notes.length ? h('div', { class: 'banner info' }, inc.notes.join(' ')) : null,
    h('div', { class: 'grid g4' },
      kpi('Open', String(inc.open_count), inc.by_severity.filter((s) => s.open).map((s) => `${s.open} ${s.severity}`).join(', ') || 'None open', { na: inc.open_count > 0 }),
      kpi('Recorded', String(inc.incidents.length), 'All time'),
      kpi('Median to mitigate', mins(inc.median_time_to_mitigate_minutes.value), `Sample of ${inc.median_time_to_mitigate_minutes.sample}`, { na: inc.median_time_to_mitigate_minutes.value == null, def: inc.median_time_to_mitigate_minutes.definition }),
      kpi('Median to resolve', mins(inc.median_time_to_resolve_minutes.value), `Sample of ${inc.median_time_to_resolve_minutes.sample}`, { na: inc.median_time_to_resolve_minutes.value == null, def: inc.median_time_to_resolve_minutes.definition })),
    inc.incidents.length ? h('div', { class: 'stack' }, inc.incidents.map((i) => h('details', { class: 'tile', open: i.status !== 'resolved' },
      h('summary', null, badge(i.severity === 'sev1' ? 'bad' : i.severity === 'sev2' ? 'warn' : '', i.severity), ' ', h('strong', null, i.title), ' ',
        badge(i.status === 'resolved' ? 'ok' : i.status === 'mitigated' ? 'warn' : 'bad', label(i.status)), ' ',
        h('span', { class: 'muted small' }, `detected ${ago(i.detected_at)}${i.time_to_resolve_minutes != null ? `, resolved in ${i.time_to_resolve_minutes} min` : ''}`)),
      h('div', { class: 'stack', style: 'margin-top:10px' },
        i.customer_impact ? h('p', { class: 'small' }, h('strong', null, 'Customer impact: '), i.customer_impact) : null,
        i.root_cause ? h('p', { class: 'small' }, h('strong', null, 'Root cause: '), i.root_cause) : h('p', { class: 'note' }, 'No root cause recorded.'),
        i.suspected_release_id ? h('p', { class: 'note' }, 'Suspected release: ', releases.find((r) => r.id === i.suspected_release_id)?.version ?? i.suspected_release_id) : null,
        h('ol', { class: 'small tight' }, i.updates.map((u) => h('li', null, h('span', { class: 'muted' }, `${ago(u.at)} (${u.status_at_time}): `), u.note))),
        w && i.status !== 'resolved' ? h('div', { class: 'row' },
          h('button', { class: 'btn small', onclick: () => incidentNote(v, i) }, 'Add update'),
          ...(nextInc[i.status] ?? []).map((st) => h('button', { class: 'btn small', onclick: () => moveIncident(v, i, st) }, label(st)))) : null))))
      : h('div', { class: 'empty' }, 'No incidents. Nothing watches your software, so one exists here only when somebody opens it.'));
}
function newIncident(v, releases) {
  const t = h('input'), sum = h('textarea'), sev = h('select', null, ['sev1', 'sev2', 'sev3', 'sev4'].map((x) => h('option', { value: x, selected: x === 'sev3' }, x)));
  const imp = h('input', { placeholder: 'Who is affected and how' });
  const rel = h('select', null, [h('option', { value: '' }, 'Not known'), ...releases.map((r) => h('option', { value: r.id }, `${r.version} ${r.title}`))]);
  modal('Open incident', h('div', null, field('Title', t), field('What is happening', sum), field('Severity', sev, 'sev1 and sev2 cannot be resolved without a root cause.'), field('Customer impact', imp), field('Suspected release', rel)),
    [{ label: 'Open', run: async () => { await post(`/ventures/${v.id}/incidents`, { title: t.value, summary: sum.value, severity: sev.value, customer_impact: imp.value || undefined, suspected_release_id: rel.value || undefined }); rerender(); } }]);
}
function incidentNote(v, i) {
  const n = h('textarea');
  modal(`Update on ${i.title}`, field('What changed', n), [{ label: 'Add', run: async () => { await post(`/ventures/${v.id}/incidents/${i.id}/updates`, { note: n.value }); rerender(); } }]);
}
function moveIncident(v, i, status) {
  if (status !== 'resolved') return post(`/ventures/${v.id}/incidents/${i.id}/status`, { status }).then(rerender);
  const rc = h('textarea', { placeholder: 'What caused it. If you never found out, say that.' }, i.root_cause ?? '');
  const n = h('input');
  modal(`Resolve ${i.title}`, h('div', null, ['sev1', 'sev2'].includes(i.severity) ? h('p', { class: 'note' }, 'A major incident needs a root cause. Recording that none was established is a valid answer.') : null, field('Root cause', rc), field('Closing note', n)),
    [{ label: 'Resolve', run: async () => { await post(`/ventures/${v.id}/incidents/${i.id}/status`, { status: 'resolved', root_cause: rc.value || undefined, note: n.value || undefined }); rerender(); } }]);
}

const nextStatuses = (s) => ({ idea: ['planned', 'dropped'], planned: ['in_build', 'dropped'], in_build: ['shipped', 'planned'], shipped: [], dropped: [] })[s] ?? [];
const nextReq = (s) => ({ proposed: ['accepted', 'dropped'], accepted: ['built', 'dropped'], built: [], dropped: ['proposed'] })[s] ?? [];
const nextRelease = (s) => ({ planned: ['building', 'released'], building: ['released'], released: ['rolled_back'], rolled_back: [] })[s] ?? [];

function newProduct(v) {
  const n = h('input'), s = h('textarea', { placeholder: 'What it is and who it serves' });
  modal('New product', h('div', null, field('Name', n), field('Summary', s)), [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/products`, { name: n.value, summary: s.value }); rerender(); } }]);
}
function newRequirement(v, p, evidence) {
  const prod = h('select', null, p.products.map((x) => h('option', { value: x.id }, x.name)));
  const t = h('input'), d = h('textarea'), k = h('select', null, ['functional', 'non_functional', 'constraint'].map((x) => h('option', { value: x }, label(x))));
  const pr = h('select', null, ['must', 'should', 'could', 'wont'].map((x) => h('option', { value: x }, x)));
  const ac = h('textarea', { placeholder: 'How you will know it is done' });
  const ev = h('select', null, [h('option', { value: '' }, 'None (this is a scope decision, not a validated need)'), ...evidence.map((e) => h('option', { value: e.id }, `${e.kind}: ${e.claim.slice(0, 70)}`))]);
  modal('Add requirement', h('div', null, field('Product', prod), field('Title', t), field('Detail', d), field('Type', k), field('Priority', pr), field('Acceptance criteria', ac), field('Evidence', ev, 'Link the recorded evidence this requirement rests on, if any.')),
    [{ label: 'Add', run: async () => { await post(`/ventures/${v.id}/requirements`, { product_id: prod.value, title: t.value, detail: d.value, kind: k.value, priority: pr.value, acceptance_criteria: ac.value || undefined, evidence_id: ev.value || undefined }); rerender(); } }]);
}
function newRoadmapItem(v, p) {
  const prod = h('select', null, p.products.map((x) => h('option', { value: x.id }, x.name)));
  const t = h('input'), d = h('textarea'), hz = h('select', null, HORIZONS.map(([k, l]) => h('option', { value: k }, l))), q = h('input', { placeholder: '2027-Q1' });
  const box = h('div', { class: 'stack small', style: 'max-height:180px;overflow:auto' });
  const draw = () => { box.replaceChildren(...p.requirements.filter((r) => r.product_id === prod.value && r.status !== 'dropped').map((r) => h('label', { class: 'row' }, h('input', { type: 'checkbox', value: r.id, 'data-req': '1' }), `${r.title} (${r.status})`))); if (!box.children.length) box.append(h('span', { class: 'muted' }, 'No requirements for this product yet.')); };
  prod.onchange = draw; draw();
  modal('Add roadmap item', h('div', null, field('Product', prod), field('Title', t), field('Detail', d), field('Horizon', hz), field('Target quarter', q), field('Requirements', box)),
    [{ label: 'Add', run: async () => { const ids = [...box.querySelectorAll('input[data-req]')].filter((x) => x.checked).map((x) => x.value); await post(`/ventures/${v.id}/roadmap`, { product_id: prod.value, title: t.value, detail: d.value, horizon: hz.value, target_quarter: q.value || undefined, requirement_ids: ids }); rerender(); } }]);
}
function moveItem(v, it, status, released) {
  if (status !== 'shipped') return post(`/ventures/${v.id}/roadmap/${it.id}/status`, { status }).then(rerender);
  if (!released.length) { toast('Mark a release released first. Shipping is recorded against a release.'); return; }
  const sel = h('select', null, released.map((r) => h('option', { value: r.id }, `${r.version} ${r.title}`)));
  modal('Mark shipped', h('div', null, h('p', { class: 'muted' }, 'Linked accepted requirements are marked built.'), field('Shipped in release', sel)), [{ label: 'Confirm', run: async () => { await post(`/ventures/${v.id}/roadmap/${it.id}/status`, { status: 'shipped', release_id: sel.value }); rerender(); } }]);
}
function newRelease(v, p) {
  const prod = h('select', null, [h('option', { value: '' }, 'No single product'), ...p.products.map((x) => h('option', { value: x.id }, x.name))]);
  const ver = h('input', { placeholder: 'v1.2.0' }), t = h('input'), n = h('textarea');
  modal('New release', h('div', null, field('Product', prod), field('Version', ver), field('Title', t), field('Notes', n)), [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/releases`, { product_id: prod.value || undefined, version: ver.value, title: t.value, notes: n.value }); rerender(); } }]);
}
function newDeployment(v, rel) {
  const env = h('select', null, ['staging', 'production'].map((x) => h('option', { value: x }, x)));
  const st = h('select', null, ['pending', 'live', 'failed', 'rolled_back'].map((x) => h('option', { value: x }, label(x))));
  const url = h('input', { type: 'url', placeholder: 'https://' }), note = h('input');
  modal(`Record deployment for ${rel.version}`, h('div', null, field('Environment', env), field('Status', st), field('URL', url, 'A live deployment needs the URL it is live at.'), field('Note', note)),
    [{ label: 'Record', run: async () => { await post(`/ventures/${v.id}/releases/${rel.id}/deployments`, { environment: env.value, status: st.value, url: url.value || undefined, note: note.value || undefined }); rerender(); } }]);
}
function submitBrief(v, pm) {
  const ta = h('textarea', { style: 'min-height:260px;font-family:var(--mono);font-size:12px' }, JSON.stringify(BRIEF_TEMPLATE, null, 2));
  const why = h('textarea', { placeholder: 'Why now? Cite the validation evidence.' }), ben = h('input'), down = h('input');
  modal('Prepare build brief', h('div', null, h('p', { class: 'muted' }, 'Creates an approval request. Nothing is sent until you approve it in the Approvals inbox.'), field('Brief (JSON)', ta), field('Rationale', why), field('Expected benefit', ben), field('Downside', down)), [{ label: 'Request approval', run: async () => { let brief; try { brief = JSON.parse(ta.value); } catch { throw new Error('Brief is not valid JSON'); } await post('/tasks', { venture_id: v.id, title: 'Submit build brief to AI Company', agent_id: pm.id, tool_name: 'aicompany.submit_brief', tool_input: { brief }, approval: { rationale: why.value, expected_benefit: ben.value, downside: down.value, reversible: false } }); toast('Approval requested'); location.hash = '#/approvals'; } }]);
}

const DEAL_STAGES = [['new', 'New'], ['qualified', 'Qualified'], ['evaluating', 'Evaluating'], ['proposal', 'Proposal']];
const CHANNEL_LABELS = [['content', 'Content'], ['search_ads', 'Search ads'], ['social_ads', 'Social ads'], ['social_organic', 'Social, organic'], ['events', 'Events'], ['partnerships', 'Partnerships'], ['direct_outreach', 'Direct outreach'], ['other', 'Other']];
const METRIC_LABELS = [['reach', 'Reach'], ['clicks', 'Clicks'], ['signups', 'Signups'], ['replies', 'Replies'], ['meetings', 'Meetings'], ['other', 'Other']];
const nextCampaign = (s) => ({ planned: ['running', 'finished'], running: ['paused', 'finished'], paused: ['running', 'finished'], finished: [] })[s] ?? [];

async function marketing(v) {
  if (!v.caps['customers.read']) return h('div', { class: 'card muted' }, 'Your role does not include marketing.');
  const [m, pipe] = await Promise.all([get(`/ventures/${v.id}/marketing`), get(`/ventures/${v.id}/pipeline`).catch(() => ({ contacts: [] }))]);
  const w = v.caps['marketing.write'];
  const perUnit = (x) => x.value == null ? 'Not available' : money(x.value, undefined);
  const live = m.campaigns.filter((c) => c.status !== 'finished');
  const totalSpend = m.campaigns.reduce((s, c) => s + c.spend_cents, 0);
  const totalWon = m.campaigns.reduce((s, c) => s + c.attributed.won, 0);

  return h('div', { class: 'stack' },
    h('div', { class: 'banner info' }, m.notes.join(' ')),
    h('div', { class: 'grid g4' },
      kpi('Campaigns', String(m.campaigns.length), `${live.length} not finished`),
      kpi('Tagged spend', money(totalSpend), 'Marketing expenses tagged to a campaign', { def: m.definitions.spend }),
      kpi('Attributed customers', String(totalWon), 'Won deals traced to a campaign', { def: m.definitions.attribution }),
      kpi('Unattributed contacts', String(m.unattributed_contacts), 'No campaign recorded on them')),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Campaigns'), w ? h('button', { class: 'btn small primary', onclick: () => newCampaign(v) }, 'New campaign') : null),
      m.campaigns.length ? h('div', { class: 'stack' }, m.campaigns.map((c) => h('details', { class: 'tile', open: c.status === 'running' },
        h('summary', null, h('strong', null, c.name), ' ', badge(c.status === 'running' ? 'ok' : c.status === 'finished' ? 'muted' : c.status === 'paused' ? 'warn' : '', label(c.status)), ' ',
          h('span', { class: 'muted small' }, `${label(c.channel)} · ${money(c.spend_cents, c.currency)} of ${money(c.budget_cents, c.currency)}${c.over_budget ? ' · over budget' : ''}`)),
        h('div', { class: 'stack', style: 'margin-top:10px' },
          c.objective ? h('p', { class: 'small' }, c.objective) : null,
          c.spend_note ? h('div', { class: 'banner warn' }, c.spend_note) : null,
          h('div', { class: 'grid g4' },
            kpi('Spend', money(c.spend_cents, c.currency), c.budget_used_pct == null ? 'No budget set' : `${c.budget_used_pct}% of budget`, { na: c.over_budget }),
            kpi('Contacts', String(c.attributed.contacts), `${c.attributed.deals} deal(s), ${c.attributed.won} won`),
            kpi('Cost per contact', perUnit(c.cost_per_contact), c.cost_per_contact.unavailable_reason ?? 'Tagged spend over attributed contacts', { na: c.cost_per_contact.value == null }),
            kpi('Cost per won deal', perUnit(c.cost_per_won_deal), c.cost_per_won_deal.unavailable_reason ?? 'Tagged spend over won deals', { na: c.cost_per_won_deal.value == null })),
          c.totals_by_metric.length ? h('p', { class: 'small' }, 'Recorded: ', c.totals_by_metric.map((x) => `${label(x.metric)} ${x.value}`).join(', ')) : null,
          table([{ title: 'Measured', key: 'measured_on' }, { title: 'Metric', render: (r) => label(r.metric) }, { title: 'Value', num: true, render: (r) => String(r.value) }, { title: 'Where it came from', key: 'source_note' }],
            c.results, { empty: 'No results recorded. Nothing is read from an analytics platform.' }),
          w ? h('div', { class: 'row' },
            h('button', { class: 'btn small', onclick: () => newResult(v, c) }, 'Record a result'),
            ...nextCampaign(c.status).map((st) => h('button', { class: 'btn small', onclick: () => moveCampaign(v, c, st) }, st === 'running' ? 'Start' : label(st)))) : null))))
        : h('div', { class: 'empty' }, 'No campaigns yet.')),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Where contacts came from')),
      h('p', { class: 'note' }, m.definitions.attribution),
      table([{ title: 'Contact', key: 'name' }, { title: 'Company', render: (x) => x.company ?? '' }, { title: 'Source', render: (x) => label(x.source) },
        { title: 'Campaign', render: (x) => {
          const cur = m.campaigns.find((c) => c.id === x.campaign_id);
          if (!w) return cur ? cur.name : h('span', { class: 'muted' }, 'None recorded');
          return h('select', { 'aria-label': `Campaign for ${x.name}`, onchange: async (e) => { await post(`/ventures/${v.id}/contacts/${x.id}/campaign`, { campaign_id: e.target.value || null }); rerender(); } },
            [h('option', { value: '' }, 'None recorded'), ...m.campaigns.map((c) => h('option', { value: c.id, selected: c.id === x.campaign_id }, c.name))]);
        } }], pipe.contacts, { empty: 'No contacts yet. Add them in the Sales pipeline.' })));
}
function newCampaign(v) {
  const n = h('input'), o = h('textarea', { placeholder: 'What this is for' });
  const ch = h('select', null, CHANNEL_LABELS.map(([k, l]) => h('option', { value: k }, l)));
  const bud = h('input', { type: 'number', min: 0, step: '0.01', value: '0' }), cur = h('input', { value: v.base_currency, maxlength: 3 });
  const from = h('input', { type: 'date' }), to = h('input', { type: 'date' });
  modal('New campaign', h('div', null,
    h('p', { class: 'note' }, 'Spend is counted from marketing expenses you tag to this campaign in Finance. Nothing is pulled from an ad platform.'),
    field('Name', n), field('Objective', o), field('Channel', ch), field('Budget', bud), field('Currency', cur), field('Starts', from), field('Ends', to)),
    [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/campaigns`, { name: n.value, objective: o.value, channel: ch.value, currency: cur.value.toUpperCase(), budget_cents: Math.round(Number(bud.value || 0) * 100), starts_on: from.value || undefined, ends_on: to.value || undefined }); rerender(); } }]);
}
function newResult(v, c) {
  const met = h('select', null, METRIC_LABELS.map(([k, l]) => h('option', { value: k }, l)));
  const val = h('input', { type: 'number', min: 0, step: 'any' });
  const on = h('input', { type: 'date', value: new Date().toISOString().slice(0, 10) });
  const src = h('input', { placeholder: 'Counted from the sign-up sheet' });
  modal(`Record a result for ${c.name}`, h('div', null, field('Metric', met), field('Value', val), field('Measured on', on), field('Where it came from', src, 'Required. A figure with no source is not a measurement.')),
    [{ label: 'Record', run: async () => { await post(`/ventures/${v.id}/campaigns/${c.id}/results`, { metric: met.value, value: Number(val.value), measured_on: on.value, source_note: src.value }); rerender(); } }]);
}
function moveCampaign(v, c, status) {
  if (status !== 'finished') return post(`/ventures/${v.id}/campaigns/${c.id}/status`, { status }).then(rerender);
  const on = h('input', { type: 'date', value: c.ends_on ?? new Date().toISOString().slice(0, 10) });
  modal(`Finish ${c.name}`, h('div', null, h('p', { class: 'note' }, 'A finished campaign needs the date it ended, so its spend and results have a period.'), field('Ended on', on)),
    [{ label: 'Finish', run: async () => { await post(`/ventures/${v.id}/campaigns/${c.id}/status`, { status: 'finished', ends_on: on.value }); rerender(); } }]);
}

async function sales(v) {
  if (!v.caps['customers.read']) return h('div', { class: 'card muted' }, 'Your role does not include the sales pipeline.');
  const p = await get(`/ventures/${v.id}/pipeline`);
  const w = v.caps['sales.write'];
  const open = p.deals.filter((d) => d.status === 'open');
  const closed = p.deals.filter((d) => d.status !== 'open');
  const dealCard = (d) => h('div', { class: 'tile' },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start;gap:8px' }, h('strong', null, d.title), h('span', { class: 'mono small' }, money(d.amount_cents, d.currency))),
    h('div', { class: 'small muted' }, [d.contact?.name, d.contact?.company].filter(Boolean).join(', ') || 'No contact linked'),
    h('div', { class: 'small muted' }, `${d.probability}% typed${d.expected_close_on ? ` · expects ${d.expected_close_on}` : ''}`),
    w ? h('div', { class: 'row', style: 'margin-top:8px;flex-wrap:wrap' },
      h('select', { 'aria-label': 'Stage', onchange: async (e) => { await post(`/ventures/${v.id}/deals/${d.id}/stage`, { stage: e.target.value }); rerender(); } }, DEAL_STAGES.map(([k, l]) => h('option', { value: k, selected: k === d.stage }, l))),
      h('button', { class: 'btn small', onclick: () => logEvent(v, d) }, 'Log'),
      h('button', { class: 'btn small', onclick: () => closeDeal(v, d) }, 'Close')) : null);

  return h('div', { class: 'stack' },
    h('div', { class: 'banner info' }, p.notes.join(' ')),
    h('div', { class: 'grid g4' },
      kpi('Open pipeline', moneyMap(p.open_value.by_currency) || '0', p.open_value.definition, { def: p.open_value.definition }),
      kpi('Weighted', moneyMap(p.weighted_value.by_currency) || '0', 'Estimate, typed probabilities', { def: p.weighted_value.definition }),
      kpi('Win rate', p.win_rate_pct == null ? 'Not available' : p.win_rate_pct + '%', p.win_rate_note, { na: p.win_rate_pct == null }),
      kpi('Won (entered)', moneyMap(p.won_value.by_currency) || '0', 'Not revenue', { def: p.won_value.definition })),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Pipeline'), w ? h('button', { class: 'btn small primary', onclick: () => newDeal(v, p) }, 'New deal') : null),
      open.length ? h('div', { class: 'grid g4' }, DEAL_STAGES.map(([k, l]) => h('div', { class: 'stack' },
        h('h3', { class: 'col-head' }, `${l} (${open.filter((d) => d.stage === k).length})`),
        ...open.filter((d) => d.stage === k).map(dealCard),
        open.some((d) => d.stage === k) ? null : h('div', { class: 'empty small' }, 'Empty')))) : h('div', { class: 'empty' }, 'No open deals.')),
    closed.length ? h('div', { class: 'card' }, h('header', null, h('h2', null, 'Closed deals')),
      table([{ title: 'Deal', key: 'title' }, { title: 'Outcome', render: (d) => badge(d.status === 'won' ? 'ok' : 'warn', d.status) }, { title: 'Amount', num: true, render: (d) => money(d.amount_cents, d.currency) }, { title: 'Closed', key: 'closed_on' }, { title: 'Reason', render: (d) => d.lost_reason ?? '' }], closed),
      p.lost_reasons.length ? h('p', { class: 'note' }, 'Lost for: ', p.lost_reasons.map((x) => `${x.reason} (${x.count})`).join(', ')) : null) : null,
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Contacts'), w ? h('button', { class: 'btn small', onclick: () => newContact(v) }, 'Add contact') : null),
      table([{ title: 'Name', key: 'name' }, { title: 'Company', render: (c) => c.company ?? '' }, { title: 'Email', render: (c) => c.email ?? '' }, { title: 'Source', render: (c) => label(c.source) },
        { title: 'Basis for contact', render: (c) => c.consent_basis === 'none_recorded' ? badge('warn', 'None recorded') : badge('ok', label(c.consent_basis)) }], p.contacts, { empty: 'No contacts.' })));
}
function newDeal(v, p) {
  const t = h('input'), amt = h('input', { type: 'number', step: '0.01', min: '0' }), cur = h('input', { value: v.base_currency, maxlength: 3 }), pr = h('input', { type: 'number', min: 0, max: 100, value: 10 }), dt = h('input', { type: 'date' });
  const c = h('select', null, [h('option', { value: '' }, 'No contact'), ...p.contacts.map((x) => h('option', { value: x.id }, `${x.name}${x.company ? ` (${x.company})` : ''}`))]);
  const note = h('input', { placeholder: 'Where this came from' });
  modal('New deal', h('div', null, field('Title', t), field('Contact', c), field('Amount', amt), field('Currency', cur), field('Probability %', pr, 'Your own estimate. It is labelled as one.'), field('Expected close', dt), field('Opening note', note)),
    [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/deals`, { title: t.value, contact_id: c.value || undefined, amount_cents: Math.round(Number(amt.value || 0) * 100), currency: cur.value.toUpperCase(), probability: Number(pr.value || 0), expected_close_on: dt.value || undefined, note: note.value || undefined }); rerender(); } }]);
}
function newContact(v) {
  const n = h('input'), e = h('input', { type: 'email' }), co = h('input'), rt = h('input'), src = h('select', null, ['inbound', 'referral', 'event', 'outbound', 'existing_customer', 'other'].map((x) => h('option', { value: x }, label(x))));
  const cb = h('select', null, [['inbound_request', 'They contacted us'], ['explicit_opt_in', 'Explicit opt-in'], ['existing_customer', 'Existing customer'], ['public_business_contact', 'Public business contact'], ['none_recorded', 'None recorded']].map(([k, l]) => h('option', { value: k }, l)));
  modal('Add contact', h('div', null, field('Name', n), field('Email', e), field('Company', co), field('Role', rt), field('Source', src), field('Basis for contacting them', cb, 'Recorded so outreach is never sent on an assumption.')),
    [{ label: 'Add', run: async () => { await post(`/ventures/${v.id}/contacts`, { name: n.value, email: e.value || undefined, company: co.value || undefined, role_title: rt.value || undefined, source: src.value, consent_basis: cb.value }); rerender(); } }]);
}
function logEvent(v, d) {
  const k = h('select', null, [['note', 'Note'], ['meeting', 'Meeting'], ['proposal_sent', 'Proposal sent']].map(([a, b]) => h('option', { value: a }, b))), n = h('textarea');
  modal(`Log on ${d.title}`, h('div', null, field('Kind', k), field('What happened', n)), [{ label: 'Save', run: async () => { await post(`/ventures/${v.id}/deals/${d.id}/events`, { kind: k.value, note: n.value }); rerender(); } }]);
}
function closeDeal(v, d) {
  const out = h('select', null, [['won', 'Won'], ['lost', 'Lost']].map(([a, b]) => h('option', { value: a }, b)));
  const reason = h('textarea', { placeholder: 'Required when lost' }), cust = h('input', { type: 'checkbox', checked: true });
  modal(`Close ${d.title}`, h('div', null, h('p', { class: 'note' }, 'A won deal is not revenue. Record the payment in Finance when it arrives.'), field('Outcome', out), field('Reason', reason), h('label', { class: 'row' }, cust, 'Create a customer record if won')),
    [{ label: 'Close deal', run: async () => { const r = await post(`/ventures/${v.id}/deals/${d.id}/close`, { outcome: out.value, reason: reason.value || undefined, create_customer: cust.checked }); if (r.note) toast(r.note); rerender(); } }]);
}

async function support(v) {
  if (!v.caps['customers.read']) return h('div', { class: 'card muted' }, 'Your role does not include support.');
  const s = await get(`/ventures/${v.id}/support`);
  const w = v.caps['support.write'];
  const nextT = { new: ['open', 'resolved'], open: ['waiting', 'resolved'], waiting: ['open', 'resolved'], resolved: ['open', 'closed'], closed: ['open'] };
  return h('div', { class: 'stack' },
    s.notes.length ? h('div', { class: 'banner info' }, s.notes.join(' ')) : null,
    h('div', { class: 'grid g4' },
      kpi('Open tickets', String(s.open_count), `${s.counts.new} new, ${s.counts.waiting} waiting`),
      kpi('Awaiting first reply', String(s.awaiting_first_reply), 'Nobody has answered these yet', { na: s.awaiting_first_reply > 0 }),
      kpi('Median first reply', s.median_first_response_hours.value == null ? 'Not available' : `${s.median_first_response_hours.value} h`, `Sample of ${s.median_first_response_hours.sample}`, { na: s.median_first_response_hours.value == null, def: s.median_first_response_hours.definition }),
      kpi('Median resolution', s.median_resolution_hours.value == null ? 'Not available' : `${s.median_resolution_hours.value} h`, `Sample of ${s.median_resolution_hours.sample}`, { na: s.median_resolution_hours.value == null, def: s.median_resolution_hours.definition })),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Tickets'), w ? h('button', { class: 'btn small primary', onclick: () => newTicket(v) }, 'New ticket') : null),
      s.tickets.length ? h('div', { class: 'stack' }, s.tickets.map((t) => h('details', { class: 'tile' },
        h('summary', null, h('strong', null, t.subject), ' ', badge(t.status === 'resolved' || t.status === 'closed' ? 'ok' : t.status === 'new' ? 'warn' : '', label(t.status)), ' ',
          t.priority === 'urgent' || t.priority === 'high' ? badge('warn', t.priority) : null, ' ',
          h('span', { class: 'muted small' }, `${label(t.channel)} · ${ago(t.created_at)}${t.messages.some((m) => m.is_draft) ? ' · draft waiting' : ''}`)),
        h('div', { class: 'stack', style: 'margin-top:10px' },
          ...t.messages.map((m) => h('div', { class: 'msg ' + m.author }, h('div', { class: 'small muted' }, `${label(m.author)}${m.is_draft ? ' (draft, not sent)' : m.sent_by_hand_at ? ' (sent by hand)' : ''} · ${ago(m.at)}`), h('div', { class: 'pre' }, m.body),
            m.is_draft && w ? h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: async () => { await navigator.clipboard?.writeText(m.body).catch(() => {}); toast('Copied. Send it from your own mail client.'); } }, 'Copy'), h('button', { class: 'btn small', onclick: async () => { await post(`/ventures/${v.id}/messages/${m.id}/sent-by-hand`, {}); rerender(); } }, 'Mark sent by hand')) : null)),
          w ? h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => reply(v, t) }, 'Reply'),
            ...(nextT[t.status] ?? []).map((st) => h('button', { class: 'btn small', onclick: async () => { await post(`/ventures/${v.id}/tickets/${t.id}/status`, { status: st }); rerender(); } }, label(st)))) : null)))) : h('div', { class: 'empty' }, 'No tickets.')));
}
function newTicket(v) {
  const s = h('input'), b = h('textarea', { style: 'min-height:120px' }), ch = h('select', null, ['email', 'form', 'call', 'chat', 'other'].map((x) => h('option', { value: x }, label(x)))), pr = h('select', null, ['low', 'normal', 'high', 'urgent'].map((x) => h('option', { value: x, selected: x === 'normal' }, label(x))));
  modal('New ticket', h('div', null, h('p', { class: 'note' }, 'No inbox is connected. Tickets are entered here.'), field('Subject', s), field('What the customer said', b), field('Channel', ch), field('Priority', pr)),
    [{ label: 'Create', run: async () => { await post(`/ventures/${v.id}/tickets`, { subject: s.value, body: b.value, channel: ch.value, priority: pr.value }); rerender(); } }]);
}
function reply(v, t) {
  const b = h('textarea', { style: 'min-height:140px' });
  modal(`Reply to ${t.subject}`, h('div', null, h('p', { class: 'note' }, 'This records what you sent. The build cannot send it for you.'), field('Reply', b)),
    [{ label: 'Record reply', run: async () => { await post(`/ventures/${v.id}/tickets/${t.id}/messages`, { body: b.value, author: 'team' }); rerender(); } }]);
}

const CADENCE_LABELS = [['manual', 'Manual only'], ['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['monthly', 'Monthly']];
async function operations(v) {
  const [w, agents, members, vend] = await Promise.all([
    get(`/ventures/${v.id}/workflows`), get(`/ventures/${v.id}/agents`), get(`/ventures/${v.id}/members`).catch(() => []),
    v.caps['finance.read'] ? get(`/ventures/${v.id}/vendors`) : Promise.resolve(null),
  ]);
  const canEdit = v.caps.manage, canRun = v.caps['tasks.write'];
  const runBadge = (r) => badge(r.status === 'completed' ? 'ok' : r.status === 'incomplete' ? 'warn' : '', label(r.status));
  return h('div', { class: 'stack' },
    h('div', { class: 'banner info' }, w.notes.join(' ')),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Recurring workflows'), canEdit ? h('button', { class: 'btn small primary', onclick: () => newWorkflow(v, agents, members) }, 'New workflow') : null),
      w.workflows.length ? h('div', { class: 'stack' }, w.workflows.map((wf) => h('details', { class: 'tile', open: wf.status === 'active' && wf.overdue },
        h('summary', null, h('strong', null, wf.name), ' ', badge(wf.status === 'archived' ? 'muted' : wf.overdue ? 'warn' : 'ok', wf.status === 'archived' ? 'archived' : wf.overdue ? 'due' : 'active'), ' ',
          h('span', { class: 'muted small' }, `${wf.steps.length} step(s) · ${label(wf.cadence)}${wf.next_due_on ? ` · next ${wf.next_due_on}` : ''}${wf.auto_start ? ' · starts itself' : ''}`)),
        h('div', { class: 'stack', style: 'margin-top:10px' },
          wf.description ? h('p', { class: 'small' }, wf.description) : null,
          h('ol', { class: 'small tight' }, wf.steps.map((s) => h('li', null, s.title,
            h('span', { class: 'muted' }, ' ', s.tool_name ? `${agents.find((a) => a.id === s.agent_id)?.name ?? 'agent'} runs ${s.tool_name}` : s.agent_id ? agents.find((a) => a.id === s.agent_id)?.name ?? 'agent' : 'a person',
              s.waits_for_previous && s.position > 0 ? ', after the step above' : '', s.due_days != null ? `, due in ${s.due_days} day(s)` : '')))),
          wf.runs.length ? table([{ title: 'Started', render: (r) => ago(r.started_at) }, { title: 'Trigger', render: (r) => label(r.trigger) },
            { title: 'Progress', render: (r) => `${r.steps_done} / ${r.steps_total}` }, { title: 'Status', render: runBadge },
            { title: 'Note', render: (r) => r.note_on_status ?? '' },
            { title: 'Steps', render: (r) => h('div', { class: 'small' }, r.tasks.map((x) => h('div', null, h('a', { href: `#/tasks?open=${x.id}` }, x.title), ' ', badge(x.status === 'completed' ? 'ok' : ['failed', 'cancelled'].includes(x.status) ? 'warn' : '', x.status)))) }], wf.runs)
            : h('div', { class: 'empty small' }, 'Never run.'),
          h('div', { class: 'row' },
            canRun && wf.status === 'active' ? h('button', { class: 'btn small primary', onclick: async () => { try { const r = await post(`/ventures/${v.id}/workflows/${wf.id}/runs`, {}); toast(`Started ${r.task_ids.length} task(s)`); } catch (e) { toast(e.message); } rerender(); } }, 'Run now') : null,
            canEdit && wf.cadence !== 'manual' ? h('button', { class: 'btn small', onclick: async () => { await patch(`/ventures/${v.id}/workflows/${wf.id}`, { auto_start: !wf.auto_start }); rerender(); } }, wf.auto_start ? 'Stop starting itself' : 'Let it start itself') : null,
            canEdit ? h('button', { class: 'btn small', onclick: async () => { await patch(`/ventures/${v.id}/workflows/${wf.id}`, { status: wf.status === 'active' ? 'archived' : 'active' }); rerender(); } }, wf.status === 'active' ? 'Archive' : 'Reactivate') : null)))))
        : h('div', { class: 'empty' }, 'No workflows. A workflow is a checklist whose steps become real tasks, in order.')),
    vend ? vendorsCard(v, vend) : null);
}

const VENDOR_CATEGORIES = ['ai_model', 'hosting', 'data', 'analytics', 'payments', 'crm', 'support', 'email', 'storage', 'design', 'security', 'accounting', 'other'];
const VENDOR_BILLING = ['monthly', 'annual', 'usage', 'free'];

/**
 * What this venture pays for. The portfolio reads these records to answer which
 * suppliers are bought twice, so the card says plainly that the list is only
 * what people entered.
 */
function vendorsCard(v, vend) {
  const canEdit = v.caps['finance.write'];
  const totals = Object.entries(vend.recorded_monthly_by_currency);
  return h('div', { class: 'card' },
    h('header', null, h('h2', null, 'Tools and subscriptions'),
      canEdit ? h('button', { class: 'btn small primary', onclick: () => newVendor(v) }, 'Add supplier') : null),
    totals.length
      ? h('p', { class: 'note' }, 'Recorded monthly: ', totals.map(([c, cents]) => money(cents, c)).join(' + '), '.')
      : null,
    vend.vendors.length
      ? table([
        { title: 'Supplier', render: (r) => h('span', null, h('strong', null, r.name), r.purpose ? h('div', { class: 'muted small' }, r.purpose) : null) },
        { title: 'Category', render: (r) => label(r.category) },
        { title: 'Billing', render: (r) => label(r.billing) },
        { title: 'Monthly', num: true, render: (r) => (r.monthly_cents == null ? h('span', { class: 'na-rule', title: r.billing === 'usage' ? 'Usage-priced, so there is no fixed monthly figure' : r.billing === 'free' ? 'No cost recorded' : 'No cost entered' }, '\u2014') : money(r.monthly_cents, r.currency)) },
        { title: 'Renews', render: (r) => r.renews_on ?? h('span', { class: 'na-rule' }, '\u2014') },
        { title: 'Status', render: (r) => badge(r.status === 'active' ? 'ok' : r.status === 'trial' ? 'warn' : 'muted', label(r.status)) },
        { title: '', render: (r) => (canEdit && r.status !== 'cancelled'
          ? h('button', { class: 'btn small', onclick: async () => { await patch(`/ventures/${v.id}/vendors/${r.id}`, { status: 'cancelled' }); rerender(); } }, 'Mark cancelled')
          : null) },
      ], vend.vendors)
      : h('div', { class: 'empty' }, 'Nothing recorded. The portfolio cannot tell which tools are bought twice until these are filled in.'),
    h('ul', { class: 'notes' }, vend.notes.map((n, i) => h('li', null, h('span', { class: 'marker' }, String(i + 1)), n))));
}

function newVendor(v) {
  const name = h('input', { placeholder: 'Stripe' });
  const purpose = h('input', { placeholder: 'What it is used for' });
  const category = h('select', null, VENDOR_CATEGORIES.map((c) => h('option', { value: c }, label(c))));
  const billing = h('select', null, VENDOR_BILLING.map((b) => h('option', { value: b }, label(b))));
  const cost = h('input', { type: 'number', min: '0', step: '0.01', placeholder: 'Leave empty if not known' });
  const currency = h('input', { value: v.currency ?? 'USD', maxlength: '3' });
  const renews = h('input', { type: 'date' });
  modal('Add a supplier', h('div', null,
    field('Name', name, 'Spell it the same way in every venture, or the portfolio will not see it as the same supplier.'),
    field('What it does', purpose),
    field('Category', category),
    field('Billing', billing, 'Usage-priced and free tools carry no monthly figure and are left out of totals.'),
    field('Cost', cost, 'Per month, or per year if billing is annual.'),
    field('Currency', currency),
    field('Renews on', renews)),
  [{ label: 'Add', run: async () => {
    const amount = cost.value === '' ? undefined : Math.round(Number(cost.value) * 100);
    await post(`/ventures/${v.id}/vendors`, {
      name: name.value.trim(), purpose: purpose.value.trim() || undefined, category: category.value, billing: billing.value,
      cost_cents: amount, currency: amount == null ? undefined : currency.value.trim().toUpperCase(),
      renews_on: renews.value || undefined,
    });
    toast('Supplier added'); rerender();
  } }]);
}
function newWorkflow(v, agents, members) {
  const name = h('input'), desc = h('textarea');
  const cad = h('select', null, CADENCE_LABELS.map(([k, l]) => h('option', { value: k }, l)));
  const auto = h('input', { type: 'checkbox' });
  const live = agents.filter((a) => a.status !== 'retired');
  const rows = h('div', { class: 'stack' });
  const addRow = () => {
    const title = h('input', { placeholder: 'What happens in this step' });
    const owner = h('select', null, [h('option', { value: '' }, 'A person'), ...live.map((a) => h('option', { value: a.id }, a.name))]);
    const toolSel = h('select');
    const person = h('select', null, members.length ? members.map((m) => h('option', { value: m.id }, m.name ?? m.email)) : [h('option', { value: '' }, 'Assign later')]);
    const due = h('input', { type: 'number', min: 0, max: 90, placeholder: 'Due in days' });
    const wait = h('input', { type: 'checkbox', checked: true });
    const drawTools = () => {
      const a = live.find((x) => x.id === owner.value);
      toolSel.replaceChildren(h('option', { value: '' }, a ? 'No tool, the agent is just the owner' : 'Not applicable'), ...(a ? a.tools.map((t) => h('option', { value: t }, t)) : []));
      person.style.display = owner.value ? 'none' : '';
    };
    owner.onchange = drawTools; drawTools();
    const row = h('div', { class: 'tile', 'data-step': '1' }, h('div', { class: 'grid g3' }, field('Step', title), field('Owner', owner), field('Tool', toolSel)),
      h('div', { class: 'grid g3' }, field('Person', person), field('Due in days', due), h('label', { class: 'row' }, wait, 'Wait for the step above')),
      h('button', { class: 'btn small danger', onclick: () => row.remove() }, 'Remove step'));
    row._read = () => ({ title: title.value, agent_id: owner.value || undefined, tool_name: toolSel.value || undefined, assignee_user_id: owner.value ? undefined : (person.value || undefined), due_days: due.value === '' ? undefined : Number(due.value), waits_for_previous: wait.checked });
    rows.append(row);
  };
  addRow();
  modal('New workflow', h('div', null,
    h('p', { class: 'note' }, 'Each step becomes a task when the workflow runs. Steps that need approval still stop at the Approvals inbox, and an agent only runs a tool it already holds.'),
    field('Name', name), field('Description', desc), field('Cadence', cad),
    h('label', { class: 'row' }, auto, 'Let it start itself when due'),
    h('p', { class: 'note' }, 'Automatic runs happen only while the server is up. If it was down when one came due, it starts once at the next start. Missed occurrences are not backfilled.'),
    h('h3', null, 'Steps'), rows, h('button', { class: 'btn small', onclick: addRow }, 'Add step')),
    [{ label: 'Create', run: async () => {
      const steps = [...rows.querySelectorAll('[data-step]')].map((r) => r._read()).filter((s) => s.title.trim());
      if (!steps.length) throw new Error('Add at least one step');
      await post(`/ventures/${v.id}/workflows`, { name: name.value, description: desc.value, cadence: cad.value, auto_start: auto.checked, steps });
      rerender();
    } }]);
}

async function customers(v) {
  if (!v.caps['customers.read']) return h('div', { class: 'card muted' }, 'Your role does not include customer records.');
  const list = await get(`/ventures/${v.id}/customers`);
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Customers'), v.caps['customers.write'] ? h('button', { class: 'btn small', onclick: () => addCustomer(v) }, 'Add customer') : null),
    table([{ title: 'Name', key: 'name' }, { title: 'Status', render: (c) => badge(c.status) }, { title: 'Started', render: (c) => c.started_at ?? '' }, { title: 'Churned', render: (c) => c.churned_at ?? '' }, { title: '', render: (c) => c.status === 'active' && v.caps['customers.write'] ? h('button', { class: 'btn small', onclick: async () => { await post(`/ventures/${v.id}/customers/${c.id}/churn`, {}); rerender(); } }, 'Mark churned') : null }], list, { empty: 'No customers recorded. Lead pipeline and support are planned.' }));
}
function addCustomer(v) { const n = h('input'), e = h('input', { type: 'email' }), d = h('input', { type: 'date' }); modal('Add customer', h('div', null, field('Name', n), field('Email', e), field('Start date', d)), [{ label: 'Add', run: async () => { await post(`/ventures/${v.id}/customers`, { name: n.value, email: e.value || undefined, started_at: d.value || undefined }); rerender(); } }]); }

async function finance(v) {
  if (!v.caps['finance.read']) return h('div', { class: 'card muted' }, 'Your role does not include finance.');
  const days = Number(sessionStorage.getItem('vos-fdays') ?? 30);
  const [f, recs] = await Promise.all([get(`/ventures/${v.id}/finance?days=${days}`), get(`/ventures/${v.id}/finance/records`)]);
  const show = (m) => m.kind === 'percent' ? (m.value == null ? null : typeof m.value === 'number' ? m.value + '%' : Object.entries(m.value).map(([c, x]) => `${x}% (${c})`).join(', ')) : m.value == null ? null : moneyMap(m.value);
  return h('div', { class: 'stack' },
    f.contains_demo_data ? h('div', { class: 'banner warn' }, 'These figures include demo data.') : null,
    h('div', { class: 'row' }, h('select', { onchange: (e) => { sessionStorage.setItem('vos-fdays', e.target.value); rerender(); } }, [30, 90, 365].map((d) => h('option', { value: d, selected: d === days }, `Last ${d} days`))), v.caps['finance.write'] ? [h('button', { class: 'btn', onclick: () => addRecord(v, 'revenue') }, 'Add revenue'), h('button', { class: 'btn', onclick: () => addRecord(v, 'expense') }, 'Add expense'), h('button', { class: 'btn', onclick: () => importCsv(v) }, 'Import CSV')] : null),
    h('div', { class: 'grid g3' }, f.metrics.map((m) => { const val = show(m); return kpi(m.label, val ?? 'Not available', val ? `${m.basis}, ${m.period}${m.converted?.cents != null && Object.keys(m.value).length > 1 ? `, total ${money(m.converted.cents, m.converted.currency)}` : m.converted?.missing_rates?.length ? `, no rate for ${m.converted.missing_rates.join(', ')}` : ''}` : m.unavailable_reason, { na: !val, def: `${m.definition} Source: ${m.source}. Updated ${m.last_updated ? ago(m.last_updated) : 'never'}.` }); })),
    h('p', { class: 'note' }, 'Hover a metric name for its definition, source and last update. Only records marked actual feed these figures.'),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Revenue records')), table([{ title: 'Date', key: 'occurred_on' }, { title: 'Kind', key: 'kind' }, { title: 'Amount', num: true, render: (r) => money(r.amount_cents, r.currency) }, { title: 'Basis', render: (r) => badge(r.basis === 'actual' ? 'ok' : 'warn', r.basis) }, { title: 'Source', render: (r) => r.source + (r.is_demo ? ' (demo)' : '') }, { title: 'Description', key: 'description' }], recs.revenue.slice(0, 30), { empty: 'No revenue recorded.' })),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Expense records'), v.caps['finance.read'] ? h('div', { class: 'row' }, h('a', { class: 'btn small', href: `/api/ventures/${v.id}/export/revenue.csv` }, 'Revenue CSV'), h('a', { class: 'btn small', href: `/api/ventures/${v.id}/export/expenses.csv` }, 'Expenses CSV')) : null), table([{ title: 'Date', key: 'occurred_on' }, { title: 'Category', key: 'category' }, { title: 'Amount', num: true, render: (r) => money(r.amount_cents, r.currency) }, { title: 'Basis', render: (r) => badge(r.basis === 'actual' ? 'ok' : 'warn', r.basis) }, { title: 'Source', render: (r) => r.source + (r.is_demo ? ' (demo)' : '') }], recs.expenses.slice(0, 30), { empty: 'No expenses recorded.' })));
}
async function addRecord(v, kind) {
  const cats = ['hosting', 'ai_models', 'marketing', 'software', 'contractors', 'payment_fees', 'other'];
  const k = h('select', null, (kind === 'revenue' ? ['one_time', 'recurring', 'refund', 'fee'] : cats).map((x) => h('option', { value: x }, label(x)))), amt = h('input', { type: 'number', step: '0.01', min: '0' }), cur = h('input', { value: v.base_currency, maxlength: 3 }), d = h('input', { type: 'date' }), desc = h('input'), basis = h('select', null, ['actual', 'estimated', 'forecast'].map((x) => h('option', { value: x }, x)));
  const campaigns = kind === 'revenue' ? [] : (await get(`/ventures/${v.id}/marketing`).catch(() => ({ campaigns: [] }))).campaigns;
  const camp = h('select', null, [h('option', { value: '' }, 'Not tagged to a campaign'), ...campaigns.map((c) => h('option', { value: c.id }, c.name))]);
  const campField = field('Campaign', camp, 'Only a marketing expense can be tagged. Tagged spend is what the Marketing tab counts.');
  campField.style.display = 'none';
  const sync = () => { campField.style.display = kind !== 'revenue' && k.value === 'marketing' ? '' : 'none'; };
  k.onchange = sync; sync();
  modal(`Add ${kind}`, h('div', null, field(kind === 'revenue' ? 'Kind' : 'Category', k), field('Amount (major units, e.g. 120.50)', amt), field('Currency', cur), field('Date', d), field('Basis', basis, 'Only actual records feed headline metrics.'), field('Description', desc), campField),
    [{ label: 'Save', run: async () => { const body = { amount_cents: Math.round(Number(amt.value) * 100), currency: cur.value.toUpperCase(), occurred_on: d.value, description: desc.value || undefined, basis: basis.value, [kind === 'revenue' ? 'kind' : 'category']: k.value }; if (kind !== 'revenue' && k.value === 'marketing' && camp.value) body.campaign_id = camp.value; await post(`/ventures/${v.id}/finance/${kind === 'revenue' ? 'revenue' : 'expenses'}`, body); rerender(); } }]);
}
function importCsv(v) {
  const kind = h('select', null, [['revenue', 'Revenue'], ['expense', 'Expenses']].map(([a, b]) => h('option', { value: a }, b))), ta = h('textarea', { style: 'min-height:160px;font-family:var(--mono)', placeholder: 'kind,amount,currency,date,description\none_time,120.00,USD,2026-12-01,Invoice 1042' });
  modal('Import CSV', h('div', null, h('p', { class: 'note' }, 'Revenue columns: kind, amount, currency, date, description. Expense columns: category, amount, currency, date, description. The import is all or nothing.'), field('Type', kind), field('CSV', ta)), [{ label: 'Import', run: async () => { const r = await post(`/ventures/${v.id}/finance/import`, { kind: kind.value, csv: ta.value }); toast(`Imported ${r.imported} rows`); rerender(); } }]);
}

async function tasks(v) {
  const list = await get(`/ventures/${v.id}/tasks`);
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Tasks'), h('a', { class: 'btn small', href: `#/tasks?venture_id=${v.id}` }, 'Open in Task Centre')), table([{ title: 'Task', render: (t) => h('a', { href: `#/tasks?open=${t.id}` }, t.title) }, { title: 'Status', render: (t) => badge(t.status) }, { title: 'Priority', key: 'priority' }, { title: 'Tool', render: (t) => t.tool_name ?? 'manual' }, { title: 'Updated', render: (t) => ago(t.updated_at) }], list, { empty: 'No tasks.' }));
}
async function agents(v) {
  const list = await get(`/ventures/${v.id}/agents`);
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Agents'), h('a', { class: 'btn small', href: '#/agents' }, 'Open Control Room')), table([{ title: 'Agent', key: 'name' }, { title: 'Level', render: (a) => `L${a.autonomy_level}` }, { title: 'Status', render: (a) => badge(a.status) }, { title: 'Tools', render: (a) => a.tools.join(', ') }, { title: 'Done / failed', render: (a) => `${a.completed_tasks} / ${a.failed_tasks}` }], list, { empty: 'No agents.' }));
}
async function documents(v) {
  const [list, files] = await Promise.all([get(`/ventures/${v.id}/documents`), get(`/ventures/${v.id}/files`)]);
  const w = v.caps['documents.write'];
  const mb = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  return h('div', { class: 'stack' },
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Documents'), v.caps['tasks.write'] ? h('button', { class: 'btn small', onclick: () => addDoc(v) }, 'New document') : null),
      list.length ? h('div', { class: 'stack' }, list.map((d) => h('details', null, h('summary', null, d.title, ' ', badge(d.status === 'approved' ? 'ok' : 'warn', d.status), ' ', h('span', { class: 'muted small' }, `${d.kind}, ${ago(d.created_at)}`)), h('div', { class: 'pre' }, d.body)))) : h('div', { class: 'empty' }, 'No documents. Agent drafts land here as drafts, never as approved.')),

    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Files'),
      w ? h('label', { class: 'btn small' }, 'Upload', h('input', { type: 'file', style: 'display:none', multiple: true, onchange: (e) => uploadFiles(v, [...e.target.files], list) })) : null),
      h('p', { class: 'note' }, files.note),
      files.missing_on_disk ? h('div', { class: 'banner warn' }, `${files.missing_on_disk} file(s) are recorded but missing from disk.`) : null,
      h('p', { class: 'note' }, `${files.count} file(s), ${mb(files.total_bytes)} stored. Up to ${mb(files.max_upload_bytes)} per upload.`),
      table([
        { title: 'File', render: (f) => f.deleted ? h('span', { class: 'muted' }, f.filename) : h('a', { href: `/api/ventures/${v.id}/files/${f.id}/content` }, f.filename) },
        { title: 'Type', render: (f) => h('span', { class: 'small' }, f.content_type) },
        { title: 'Size', num: true, render: (f) => mb(f.size_bytes) },
        { title: 'Document', render: (f) => list.find((d) => d.id === f.document_id)?.title ?? '' },
        { title: 'Checksum', render: (f) => h('span', { class: 'mono small', title: f.sha256 }, f.sha256.slice(0, 12)) },
        { title: 'Added', render: (f) => ago(f.created_at) },
        { title: '', render: (f) => f.deleted ? badge('muted', 'deleted') : w ? h('button', { class: 'btn small danger', onclick: () => removeFile(v, f) }, 'Delete') : null },
      ], files.files, { empty: 'No files.' })));
}
async function uploadFiles(v, chosen, docs) {
  if (!chosen.length) return;
  let ok = 0;
  for (const file of chosen) {
    try {
      const csrf = document.cookie.match(/(?:^|;\s*)vos_csrf=([^;]*)/)?.[1] ?? '';
      const res = await fetch(`/api/ventures/${v.id}/files`, { method: 'POST', credentials: 'same-origin', body: file,
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-csrf-token': csrf, 'x-filename': encodeURIComponent(file.name).replace(/%20/g, ' ') } });
      if (!res.ok) { const b = await res.json().catch(() => null); toast(`${file.name}: ${b?.error ?? res.statusText}`, true); continue; }
      const out = await res.json();
      if (out.duplicate_of) toast(`${out.filename} is identical to ${out.duplicate_of.filename}, which is already here.`);
      ok++;
    } catch (e) { toast(`${file.name}: ${e.message}`, true); }
  }
  if (ok) toast(`Uploaded ${ok} file(s)`);
  void docs;
  rerender();
}
function removeFile(v, f) {
  const why = h('input', { placeholder: 'Why it is being removed' });
  modal(`Delete ${f.filename}`, h('div', null, h('p', { class: 'note' }, 'The bytes go from disk and cannot be recovered. The record of the file and its checksum stay, so the history still makes sense.'), field('Reason', why)),
    [{ label: 'Delete', run: async () => { await del(`/ventures/${v.id}/files/${f.id}`, { reason: why.value || undefined }); rerender(); } }]);
}
function addDoc(v) { const t = h('input'), k = h('input', { placeholder: 'memo, plan, script...' }), b = h('textarea', { style: 'min-height:200px' }); modal('New document', h('div', null, field('Title', t), field('Kind', k), field('Body', b)), [{ label: 'Save draft', run: async () => { await post(`/ventures/${v.id}/documents`, { title: t.value, kind: k.value, body: b.value }); rerender(); } }]); }

async function reports(v) {
  const list = await get(`/ventures/${v.id}/reports`);
  return h('div', { class: 'stack' }, v.caps['finance.read'] ? h('div', null, h('button', { class: 'btn primary', onclick: async () => { await post(`/ventures/${v.id}/reports/weekly`, {}); toast('Report generated from stored records'); rerender(); } }, 'Generate weekly review')) : null,
    list.length ? list.map((r) => h('details', { class: 'card', open: r === list[0] }, h('summary', null, `${r.kind} ${r.period_start} to ${r.period_end}`, h('span', { class: 'muted small' }, `  generated ${ago(r.created_at)} by ${r.generated_by.slice(0, 8)}`)), h('div', { class: 'pre', style: 'margin-top:8px' }, r.markdown))) : h('div', { class: 'empty' }, 'No reports yet.'));
}
async function activity(v) {
  const list = await get(`/ventures/${v.id}/activity`);
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Activity')), table([{ title: 'When', render: (a) => ago(a.at) }, { title: 'Actor', render: (a) => `${a.actor_type}` }, { title: 'Action', key: 'action' }, { title: 'Detail', render: (a) => h('span', { class: 'mono' }, JSON.stringify(a.detail).slice(0, 140)) }], list));
}
async function settings(v) {
  const members = v.caps.manage ? await get(`/ventures/${v.id}/members`) : [];
  return h('div', { class: 'stack' },
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Venture settings')), dl([['Stage', label(v.stage)], ['Status', label(v.status)], ['Monthly budget (cents)', String(v.monthly_budget_cents)], ['Open task limit', String(v.max_open_tasks)]]),
      v.caps.manage ? h('div', { class: 'row', style: 'margin-top:12px' }, h('select', { id: 'st' }, ['research', 'validation', 'building', 'launch', 'operating', 'paused', 'archived'].map((s) => h('option', { value: s, selected: s === v.status }, label(s)))), h('button', { class: 'btn', onclick: async () => { const s = document.getElementById('st').value; if (s === 'archived' && !confirm('Archive this venture? Open tasks that have not started will be cancelled. It cannot be reopened in this version.')) return; await patch(`/ventures/${v.id}`, { status: s }); rerender(); } }, 'Change status')) : null),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Members')), table([{ title: 'Name', key: 'name' }, { title: 'Email', key: 'email' }, { title: 'Role', render: (m) => label(m.role) }], members, { empty: 'Founder only. Add collaborators from Integrations and settings.' })));
}

/* ---------- Gate and decisions ---------- */

const STATE_TONE = { met: 'ok', not_met: 'bad', awaiting_judgement: 'warn' };
const STATE_WORD = { met: 'Met', not_met: 'Not met', awaiting_judgement: 'Needs a person' };

/**
 * What stands between this venture and the next stage, and what was decided
 * last time. The point of the page is that the targets were written before the
 * result, so the comparison means something.
 */
async function gate(v) {
  const [g, measures] = await Promise.all([get(`/ventures/${v.id}/gate`), get('/measures')]);
  const canManage = v.caps.manage;
  const target = (c) => {
    if (c.measure === 'judgement') return h('span', { class: 'na-rule', title: 'A person decides this one' }, '\u2014');
    const n = c.currency ? money(c.target_value, c.currency) : String(c.target_value);
    return `${c.comparator === 'at_most' ? 'at most' : 'at least'} ${n}`;
  };
  const actual = (c) => {
    if (c.actual_value == null) return h('span', { class: 'na-rule', title: c.basis }, '\u2014');
    return c.currency ? money(c.actual_value, c.currency) : String(c.actual_value);
  };

  return h('div', { class: 'stack' },
    h('div', { class: 'grid g4' },
      kpi('Stage', label(v.stage), g.next_stage ? `Next is ${label(g.next_stage)}` : 'The last stage'),
      kpi('Criteria met', g.criteria.length ? `${g.met_count} of ${g.criteria.length}` : 'None recorded',
        g.criteria.length ? 'For this stage only' : 'Nothing here can say whether this stage worked', { na: !g.criteria.length }),
      kpi('Can advance cleanly', g.can_advance_cleanly ? 'Yes' : 'No',
        g.can_advance_cleanly ? 'Every criterion for this stage is met' : 'You can still advance, but it has to be acknowledged'),
      kpi('Last decision', g.last_decision ? label(g.last_decision.decision) : 'Never',
        g.last_decision ? ago(g.last_decision.decided_at) : 'Nothing has been decided about this venture', { na: !g.last_decision })),

    h('div', { class: 'card' },
      h('header', null, h('h2', null, `Criteria for ${label(v.stage)}`),
        canManage ? h('button', { class: 'btn small primary', onclick: () => newCriterion(v, measures) }, 'Add criterion') : null),
      h('p', { class: 'note' }, 'Written before the stage is attempted. Measured ones are counted from stored records at the moment you load this page; a judgement needs a named person to record what they saw.'),
      g.criteria.length
        ? table([
          { title: 'Criterion', render: (c) => h('span', null, h('strong', null, c.title), h('div', { class: 'muted small' }, c.describes)) },
          { title: 'Measure', render: (c) => c.measure_label },
          { title: 'Target', num: true, render: target },
          { title: 'Actual', num: true, render: actual },
          { title: 'Due', render: (c) => (c.due_on ? h('span', { class: c.overdue && c.state !== 'met' ? 'warn-text' : '' }, c.due_on) : h('span', { class: 'na-rule' }, '\u2014')) },
          { title: 'State', render: (c) => h('span', null, badge(STATE_TONE[c.state], STATE_WORD[c.state]), c.judged_note ? h('div', { class: 'muted small' }, c.judged_note) : null) },
          { title: '', render: (c) => (canManage
            ? h('div', { class: 'row' },
              c.measure === 'judgement' ? h('button', { class: 'btn small', onclick: () => judge(v, c) }, 'Record a view') : null,
              h('button', { class: 'btn small danger', onclick: async () => { await del(`/ventures/${v.id}/criteria/${c.id}`); toast('Removed'); rerender(); } }, 'Remove'))
            : null) },
        ], g.criteria)
        : h('div', { class: 'empty' }, `Nothing is recorded for ${label(v.stage)}. Write down now what would prove this stage worked, before you find out.`),
      g.notes.length ? h('ul', { class: 'notes' }, g.notes.map((n, i) => h('li', null, h('span', { class: 'marker' }, String(i + 1)), n))) : null),

    h('div', { class: 'card' },
      h('header', null, h('h2', null, 'Decisions'),
        canManage ? h('div', { class: 'row' },
          g.next_stage ? h('button', { class: 'btn small', onclick: () => recordDecision(v, g, 'stage_gate') }, 'Stage decision') : null,
          h('button', { class: 'btn small primary', onclick: () => recordDecision(v, g, 'portfolio_review') }, 'Portfolio review')) : null),
      h('p', { class: 'note' }, 'Each one keeps the evidence as it stood when it was taken, so a later reader sees what the decider saw rather than what the numbers became.'),
      g.decisions.length
        ? h('div', null, g.decisions.map((d) => h('details', { class: 'tile' },
          h('summary', null,
            badge(d.decision === 'stop' ? 'bad' : d.decision === 'pause' ? 'warn' : d.decision === 'scale' || d.decision === 'advance' ? 'ok' : 'muted', label(d.decision)),
            h('strong', null, d.kind === 'stage_gate' ? `${label(d.from_stage)}${d.to_stage ? ` \u2192 ${label(d.to_stage)}` : ''}` : 'Portfolio review'),
            h('span', { class: 'muted small' }, ago(d.decided_at)),
            d.unmet_acknowledged ? badge('warn', 'Unmet acknowledged') : null),
          h('p', null, d.rationale),
          d.evidence?.criteria?.length
            ? h('div', null, h('div', { class: 'col-head' }, 'What the records said at the time'),
              table([
                { title: 'Criterion', key: 'title' },
                { title: 'Target', num: true, render: (c) => (c.target == null ? h('span', { class: 'na-rule' }, '\u2014') : String(c.target)) },
                { title: 'Actual', num: true, render: (c) => (c.actual == null ? h('span', { class: 'na-rule' }, '\u2014') : String(c.actual)) },
                { title: 'State', render: (c) => badge(STATE_TONE[c.state], STATE_WORD[c.state]) },
              ], d.evidence.criteria))
            : h('p', { class: 'note' }, 'No criteria existed when this was decided.'))))
        : h('div', { class: 'empty' }, 'Nothing has been decided about this venture yet.')));
}

function newCriterion(v, measures) {
  const title = h('input', { placeholder: 'Ten paying customers' });
  const measure = h('select', null, measures.map((m) => h('option', { value: m.key }, m.label)));
  const comparator = h('select', null, h('option', { value: 'at_least' }, 'At least'), h('option', { value: 'at_most' }, 'At most'));
  const value = h('input', { type: 'number', min: '0', placeholder: '10' });
  const due = h('input', { type: 'date' });
  const hint = h('div', { class: 'hint' }, measures[0].describes);
  const money_ = () => measures.find((m) => m.key === measure.value)?.money;
  const sync = () => {
    const m = measures.find((x) => x.key === measure.value);
    hint.textContent = m.describes;
    value.parentElement.style.display = measure.value === 'judgement' ? 'none' : '';
    comparator.parentElement.style.display = measure.value === 'judgement' ? 'none' : '';
  };
  measure.onchange = sync;
  modal(`Criterion for ${label(v.stage)}`, h('div', null,
    h('p', { class: 'note' }, 'This is recorded against the stage the venture is in now, and cannot be written for a stage it has already left.'),
    field('What has to be true', title),
    field('Measured by', h('div', null, measure, hint)),
    field('Comparator', comparator),
    field('Target', value, 'A money target is in whole units of the venture currency.'),
    field('Due by', due, 'Optional. A date that passes with the target unmet shows up in the data checks.')),
  [{ label: 'Add', run: async () => {
    const raw = value.value === '' ? undefined : Number(value.value);
    await post(`/ventures/${v.id}/criteria`, {
      stage: v.stage, title: title.value.trim(), measure: measure.value,
      comparator: measure.value === 'judgement' ? undefined : comparator.value,
      target_value: measure.value === 'judgement' ? undefined : (money_() ? Math.round((raw ?? 0) * 100) : raw),
      due_on: due.value || undefined,
    });
    toast('Criterion recorded'); rerender();
  } }]);
  setTimeout(sync, 0);
}

function judge(v, c) {
  const verdict = h('select', null, h('option', { value: 'met' }, 'Met'), h('option', { value: 'not_met' }, 'Not met'));
  const note = h('textarea', { placeholder: 'What did you actually see?' });
  modal(c.title, h('div', null,
    h('p', { class: 'note' }, 'Nothing stored can settle this one, so your name goes on it along with the reason.'),
    field('Verdict', verdict), field('What you saw', note)),
  [{ label: 'Record', run: async () => {
    await post(`/ventures/${v.id}/criteria/${c.id}/judge`, { judged: verdict.value, note: note.value.trim() });
    toast('Recorded'); rerender();
  } }]);
}

function recordDecision(v, g, kind) {
  const options = kind === 'stage_gate'
    ? [['advance', `Advance to ${label(g.next_stage ?? '')}`], ['revise', 'Revise and stay here'], ['hold', 'Hold'], ['stop', 'Stop the venture']]
    : [['scale', 'Scale it up'], ['hold', 'Hold as is'], ['pause', 'Pause it'], ['stop', 'Close it']];
  const decision = h('select', null, options.map(([k, lbl]) => h('option', { value: k }, lbl)));
  const rationale = h('textarea', { placeholder: 'Why this, now, given what the records say' });
  const ack = h('input', { type: 'checkbox' });
  const unmetBlock = g.unmet.length
    ? h('div', { class: 'banner warn' },
      h('strong', null, `${g.unmet.length} criteria are not met: `), g.unmet.map((c) => c.title).join('; '),
      h('div', { class: 'row', style: 'margin-top:8px' }, ack, h('span', null, 'I am deciding past these deliberately')))
    : null;
  modal(kind === 'stage_gate' ? 'Stage decision' : 'Portfolio review', h('div', null,
    h('p', { class: 'note' }, 'The evidence as it stands right now is written into this record. Pausing or closing takes effect immediately and cancels work in flight.'),
    unmetBlock,
    field('Decision', decision),
    field('Why', rationale, 'At least a sentence. This is the part a reader comes back for.')),
  [{ label: 'Record decision', run: async () => {
    await post(`/ventures/${v.id}/decisions`, { kind, decision: decision.value, rationale: rationale.value.trim(), acknowledge_unmet: ack.checked });
    toast('Decision recorded'); rerender();
  } }]);
}

/* ---------- Capital ---------- */

/** What was put behind this venture and what it has drawn against that. Not cash. */
async function capital(v) {
  const c = await get(`/ventures/${v.id}/capital`);
  const canEdit = v.caps['finance.write'];
  const live = c.allocations.filter((a) => a.live);
  const totals = Object.entries(c.current_by_currency);
  const unalloc = Object.entries(c.unallocated_spend_by_currency);

  return h('div', { class: 'stack' },
    h('div', { class: 'grid g4' },
      kpi('Allocated now', totals.length ? totals.map(([k, x]) => money(x.allocated_cents, k)).join(' + ') : 'Not available',
        totals.length ? 'Across allocations covering today' : 'No allocation covers today', { na: !totals.length }),
      kpi('Spent against it', totals.length ? totals.map(([k, x]) => money(x.spent_cents, k)).join(' + ') : 'Not available',
        'Expenses recorded inside the period', { na: !totals.length }),
      kpi('Remaining', totals.length ? totals.map(([k, x]) => money(x.remaining_cents, k)).join(' + ') : 'Not available',
        'Against the decision, not a bank balance', { na: !totals.length }),
      kpi('Months of allocation left', live.map((a) => a.months_of_allocation_left).filter((n) => n != null)[0] ?? 'Not available',
        live.find((a) => a.months_of_allocation_left != null)?.months_basis ?? live[0]?.months_basis ?? 'Needs an allocation covering today.',
        { na: !live.some((a) => a.months_of_allocation_left != null) })),

    h('div', { class: 'card' },
      h('header', null, h('h2', null, 'Allocations'),
        canEdit ? h('button', { class: 'btn small primary', onclick: () => newAllocation(v) }, 'Allocate capital') : null),
      c.allocations.length
        ? table([
          { title: 'Period', render: (a) => h('span', { class: 'nowrap' }, `${a.period_start} to ${a.period_end}`, a.live ? badge('ok', 'Current') : null) },
          { title: 'Allocated', num: true, render: (a) => money(a.amount_cents, a.currency) },
          { title: 'Spent', num: true, render: (a) => h('span', { class: a.overspent ? 'warn-text' : '' }, money(a.spent_cents, a.currency)) },
          { title: 'Used', num: true, render: (a) => (a.used_pct == null ? h('span', { class: 'na-rule' }, '\u2014') : `${a.used_pct}%`) },
          { title: 'Remaining', num: true, render: (a) => money(a.remaining_cents, a.currency) },
          { title: 'Burn / month', num: true, render: (a) => (a.monthly_burn_cents == null ? h('span', { class: 'na-rule', title: a.burn_basis }, '\u2014') : money(a.monthly_burn_cents, a.currency)) },
          { title: 'Note', render: (a) => a.note || h('span', { class: 'na-rule' }, '\u2014') },
          { title: '', render: (a) => (canEdit ? h('button', { class: 'btn small danger', onclick: async () => { await del(`/ventures/${v.id}/capital/${a.id}`); toast('Removed'); rerender(); } }, 'Remove') : null) },
        ], c.allocations)
        : h('div', { class: 'empty' }, 'Nothing allocated. Spend is still recorded, but nothing says how much this venture was meant to cost.'),
      unalloc.length
        ? h('div', { class: 'banner warn' }, 'Outside every allocation period: ', unalloc.map(([k, n]) => money(n, k)).join(' + '), '. Real money that no allocation covers.')
        : null,
      h('ul', { class: 'notes' }, c.notes.map((n, i) => h('li', null, h('span', { class: 'marker' }, String(i + 1)), n)))));
}

function newAllocation(v) {
  const amount = h('input', { type: 'number', min: '1', step: '0.01', placeholder: '50000' });
  const currency = h('input', { value: v.base_currency ?? 'USD', maxlength: '3' });
  const start = h('input', { type: 'date' });
  const end = h('input', { type: 'date' });
  const note = h('input', { placeholder: 'What this is meant to buy' });
  modal('Allocate capital', h('div', null,
    h('p', { class: 'note' }, 'This records a decision about money, not a transfer. Nothing here is connected to a bank.'),
    field('Amount', amount), field('Currency', currency),
    field('From', start), field('To', end),
    field('Note', note)),
  [{ label: 'Allocate', run: async () => {
    await post(`/ventures/${v.id}/capital`, {
      amount_cents: Math.round(Number(amount.value) * 100), currency: currency.value.trim().toUpperCase(),
      period_start: start.value, period_end: end.value, note: note.value.trim() || undefined,
    });
    toast('Allocated'); rerender();
  } }]);
}
