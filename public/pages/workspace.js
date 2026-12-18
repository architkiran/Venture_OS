import { h, kpi, table, badge, money, moneyMap, ago, label, modal, field, toast, lineChart } from '../ui.js';
import { get, post, patch } from '../api.js';

const TABS = [['overview', 'Overview'], ['strategy', 'Strategy and plan'], ['research', 'Research and evidence'], ['product', 'Product and engineering'], ['customers', 'Customers'], ['finance', 'Finance'], ['tasks', 'Tasks'], ['agents', 'Agents'], ['documents', 'Documents'], ['reports', 'Reports'], ['activity', 'Activity'], ['settings', 'Settings']];
const PLANNED = [['marketing', 'Marketing'], ['sales', 'Sales and CRM pipeline'], ['support', 'Support'], ['operations', 'Operations workflows'], ['analytics', 'Analytics']];

export async function workspace({ id, tab }, state) {
  const v = await get(`/ventures/${id}`);
  const body = h('div', null);
  const view = { overview, strategy, research, product, customers, finance, tasks, agents, documents, reports, activity, settings }[tab];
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
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Recent activity')), activity.length ? h('div', { class: 'stack' }, activity.slice(0, 8).map((a) => h('div', { class: 'row small', style: 'justify-content:space-between' }, h('span', null, a.action, ' ', h('span', { class: 'muted' }, a.actor_type)), h('span', { class: 'muted' }, ago(a.at))))) : h('div', { class: 'muted' }, 'No activity yet.'))));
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
  const ev = await get(`/ventures/${v.id}/evidence`);
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Evidence'), v.caps['evidence.write'] ? h('button', { class: 'btn small', onclick: () => addEvidence(v) }, 'Add evidence') : null),
    h('p', { class: 'muted small' }, 'Primary evidence comes from real customers. Vendor claims cannot be high confidence. Assumptions and hypotheses are labelled as such.'),
    table([{ title: 'Claim', key: 'claim' }, { title: 'Type', render: (e) => badge(e.kind === 'primary' ? 'ok' : e.kind === 'assumption' || e.kind === 'hypothesis' ? 'warn' : '', label(e.kind)) }, { title: 'Confidence', key: 'confidence' }, { title: 'Source', render: (e) => e.source_url ? h('a', { href: e.source_url, target: '_blank', rel: 'noopener noreferrer' }, 'Link') : e.source_note ?? h('span', { class: 'muted' }, 'None') }, { title: 'Observed', render: (e) => e.observed_on ?? '' }], ev, { empty: 'No evidence recorded.' }));
}
function addEvidence(v) {
  const claim = h('textarea'), kind = h('select', null, ['primary', 'secondary', 'vendor_claim', 'assumption', 'hypothesis'].map((k) => h('option', { value: k }, label(k)))), conf = h('select', null, ['low', 'medium', 'high'].map((k) => h('option', { value: k }, k))), url = h('input', { type: 'url', placeholder: 'https://' }), note = h('input', { placeholder: 'e.g. Interview with QA lead' }), date = h('input', { type: 'date' });
  modal('Add evidence', h('div', null, field('Claim', claim), field('Type', kind), field('Confidence', conf), field('Source URL', url), field('Or source note', note), field('Observed on', date)), [{ label: 'Save', run: async () => { await post(`/ventures/${v.id}/evidence`, { claim: claim.value, kind: kind.value, confidence: conf.value, source_url: url.value || undefined, source_note: note.value || undefined, observed_on: date.value || undefined }); rerender(); } }]);
}

const BRIEF_TEMPLATE = { product_purpose: '', user_roles: [''], functional_requirements: [''], user_journeys: [], data_model_expectations: '', integrations: [], security_privacy_requirements: '', design_direction: '', acceptance_criteria: [''], testing_requirements: '', deployment_expectations: '' };
async function product(v) {
  const [jobs, agents] = await Promise.all([get(`/ventures/${v.id}/ai-company/jobs`), get(`/ventures/${v.id}/agents`)]);
  const pm = agents.find((a) => a.tools.includes('aicompany.submit_brief') && a.status !== 'retired');
  return h('div', { class: 'stack' },
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'AI Company builds'), v.caps['tasks.write'] ? h('button', { class: 'btn small primary', disabled: !pm, onclick: () => submitBrief(v, pm), title: pm ? '' : 'Create a Product Manager agent first' }, 'Prepare build brief') : null),
      h('p', { class: 'muted small' }, 'A brief is sent only after you approve it. Status comes from the connected adapter. The local mock adapter simulates progress and builds nothing.'),
      table([{ title: 'Adapter', key: 'adapter' }, { title: 'External id', render: (j) => h('span', { class: 'mono' }, j.external_id) }, { title: 'Status', render: (j) => badge(j.status) }, { title: 'Last polled', render: (j) => ago(j.last_polled_at) }, { title: 'Handover', render: (j) => j.handover_json ? JSON.parse(j.handover_json).notes : '' }], jobs, { empty: 'No builds submitted.' }),
      jobs.some((j) => !['deployed', 'failed'].includes(j.status)) && pm ? h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn', onclick: async () => { await post('/tasks', { venture_id: v.id, title: 'Poll AI Company build status', agent_id: pm.id, tool_name: 'aicompany.poll' }); toast('Poll queued. It runs on the next tick (up to 2s).'); } }, 'Poll status')) : null),
    h('div', { class: 'card' }, h('h2', null, 'Roadmap and requirements'), h('p', { class: 'muted' }, 'Planned. Use Documents for requirements and the brief for hand-off until a roadmap model exists.')));
}
function submitBrief(v, pm) {
  const ta = h('textarea', { style: 'min-height:260px;font-family:var(--mono);font-size:12px' }, JSON.stringify(BRIEF_TEMPLATE, null, 2));
  const why = h('textarea', { placeholder: 'Why now? Cite the validation evidence.' }), ben = h('input'), down = h('input');
  modal('Prepare build brief', h('div', null, h('p', { class: 'muted' }, 'Creates an approval request. Nothing is sent until you approve it in the Approvals inbox.'), field('Brief (JSON)', ta), field('Rationale', why), field('Expected benefit', ben), field('Downside', down)), [{ label: 'Request approval', run: async () => { let brief; try { brief = JSON.parse(ta.value); } catch { throw new Error('Brief is not valid JSON'); } await post('/tasks', { venture_id: v.id, title: 'Submit build brief to AI Company', agent_id: pm.id, tool_name: 'aicompany.submit_brief', tool_input: { brief }, approval: { rationale: why.value, expected_benefit: ben.value, downside: down.value, reversible: false } }); toast('Approval requested'); location.hash = '#/approvals'; } }]);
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
    f.contains_demo_data ? h('div', { class: 'banner' }, 'Contains demo data.') : null,
    h('div', { class: 'row' }, h('select', { onchange: (e) => { sessionStorage.setItem('vos-fdays', e.target.value); rerender(); } }, [30, 90, 365].map((d) => h('option', { value: d, selected: d === days }, `Last ${d} days`))), v.caps['finance.write'] ? [h('button', { class: 'btn', onclick: () => addRecord(v, 'revenue') }, 'Add revenue'), h('button', { class: 'btn', onclick: () => addRecord(v, 'expense') }, 'Add expense'), h('button', { class: 'btn', onclick: () => importCsv(v) }, 'Import CSV')] : null),
    h('div', { class: 'grid g3' }, f.metrics.map((m) => { const val = show(m); return kpi(m.label, val ?? 'Not available', val ? `${m.basis}, ${m.period}${m.converted?.cents != null && Object.keys(m.value).length > 1 ? `, total ${money(m.converted.cents, m.converted.currency)}` : m.converted?.missing_rates?.length ? `, no rate for ${m.converted.missing_rates.join(', ')}` : ''}` : m.unavailable_reason, { na: !val, def: `${m.definition} Source: ${m.source}. Updated: ${m.last_updated ?? 'never'}.` }); })),
    h('p', { class: 'small muted' }, 'Hover a metric name for its definition, source and last update. Only records marked actual feed these figures.'),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Revenue records')), table([{ title: 'Date', key: 'occurred_on' }, { title: 'Kind', key: 'kind' }, { title: 'Amount', num: true, render: (r) => money(r.amount_cents, r.currency) }, { title: 'Basis', render: (r) => badge(r.basis === 'actual' ? 'ok' : 'warn', r.basis) }, { title: 'Source', render: (r) => r.source + (r.is_demo ? ' (demo)' : '') }, { title: 'Description', key: 'description' }], recs.revenue.slice(0, 30), { empty: 'No revenue recorded.' })),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Expense records')), table([{ title: 'Date', key: 'occurred_on' }, { title: 'Category', key: 'category' }, { title: 'Amount', num: true, render: (r) => money(r.amount_cents, r.currency) }, { title: 'Basis', render: (r) => badge(r.basis === 'actual' ? 'ok' : 'warn', r.basis) }, { title: 'Source', render: (r) => r.source + (r.is_demo ? ' (demo)' : '') }], recs.expenses.slice(0, 30), { empty: 'No expenses recorded.' })));
}
function addRecord(v, kind) {
  const cats = ['hosting', 'ai_models', 'marketing', 'software', 'contractors', 'payment_fees', 'other'];
  const k = h('select', null, (kind === 'revenue' ? ['one_time', 'recurring', 'refund', 'fee'] : cats).map((x) => h('option', { value: x }, label(x)))), amt = h('input', { type: 'number', step: '0.01', min: '0' }), cur = h('input', { value: v.base_currency, maxlength: 3 }), d = h('input', { type: 'date' }), desc = h('input'), basis = h('select', null, ['actual', 'estimated', 'forecast'].map((x) => h('option', { value: x }, x)));
  modal(`Add ${kind}`, h('div', null, field(kind === 'revenue' ? 'Kind' : 'Category', k), field('Amount (major units, e.g. 120.50)', amt), field('Currency', cur), field('Date', d), field('Basis', basis, 'Only actual records feed headline metrics.'), field('Description', desc)),
    [{ label: 'Save', run: async () => { const body = { amount_cents: Math.round(Number(amt.value) * 100), currency: cur.value.toUpperCase(), occurred_on: d.value, description: desc.value || undefined, basis: basis.value, [kind === 'revenue' ? 'kind' : 'category']: k.value }; await post(`/ventures/${v.id}/finance/${kind === 'revenue' ? 'revenue' : 'expenses'}`, body); rerender(); } }]);
}
function importCsv(v) {
  const kind = h('select', null, [['revenue', 'Revenue'], ['expense', 'Expenses']].map(([a, b]) => h('option', { value: a }, b))), ta = h('textarea', { style: 'min-height:160px;font-family:var(--mono)', placeholder: 'kind,amount,currency,date,description\none_time,120.00,USD,2026-12-01,Invoice 1042' });
  modal('Import CSV', h('div', null, h('p', { class: 'muted small' }, 'Revenue columns: kind, amount, currency, date, description. Expense columns: category, amount, currency, date, description. The import is all or nothing.'), field('Type', kind), field('CSV', ta)), [{ label: 'Import', run: async () => { const r = await post(`/ventures/${v.id}/finance/import`, { kind: kind.value, csv: ta.value }); toast(`Imported ${r.imported} rows`); rerender(); } }]);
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
  const list = await get(`/ventures/${v.id}/documents`);
  return h('div', { class: 'card' }, h('header', null, h('h2', null, 'Documents'), v.caps['tasks.write'] ? h('button', { class: 'btn small', onclick: () => addDoc(v) }, 'New document') : null),
    list.length ? h('div', { class: 'stack' }, list.map((d) => h('details', null, h('summary', null, d.title, ' ', badge(d.status === 'approved' ? 'ok' : 'warn', d.status), ' ', h('span', { class: 'muted small' }, `${d.kind}, ${ago(d.created_at)}`)), h('div', { class: 'pre' }, d.body)))) : h('div', { class: 'empty' }, 'No documents. Agent drafts land here as drafts, never as approved.'));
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
