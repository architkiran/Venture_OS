import { h, badge, label, ago, modal, field, toast, actionLabel } from '../ui.js';
import { get, post } from '../api.js';

/**
 * The last few things that happened, as a person would say them. Repeats are
 * collapsed: three supplier records added in a row is one fact, not three, and
 * listing it three times buries whatever else happened.
 */
function recentSummary(entries) {
  if (!entries?.length) return h('span', { class: 'muted' }, 'No activity');
  const runs = [];
  for (const a of entries) {
    const last = runs[runs.length - 1];
    if (last && last.action === a.action) last.n += 1;
    else runs.push({ action: a.action, at: a.at, n: 1 });
  }
  return runs.slice(0, 3).map((r, i) => h('span', null, i ? '; ' : '', actionLabel(r.action), r.n > 1 ? ` x${r.n}` : '', ' ', h('span', { class: 'muted' }, ago(r.at))));
}

export async function venturesPage(params, state) {
  const [list, me] = [await get('/ventures'), state.meta];
  let q = '', status = 'all';
  const grid = h('div', { class: 'grid g3' });
  const draw = () => {
    const rows = list.filter((v) => (status === 'all' || v.status === status) && (v.name + v.description + (v.industry ?? '')).toLowerCase().includes(q.toLowerCase()));
    grid.replaceChildren(...(rows.length ? rows.map(card) : [h('div', { class: 'empty', style: 'grid-column:1/-1' }, list.length ? 'No ventures match.' : 'No ventures yet.')]));
  };
  const card = (v) => h('a', { class: 'card stack', href: `#/v/${v.id}`, style: 'color:inherit;text-decoration:none' },
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('h2', null, v.name), badge(v.status)),
    h('div', { class: 'muted' }, v.description || 'No description yet.'),
    h('dl', { class: 'kv' }, h('dt', null, 'Industry'), h('dd', null, v.industry ?? 'Unknown'), h('dt', null, 'Customer'), h('dd', null, v.target_customer ?? 'Unknown'), h('dt', null, 'Stage'), h('dd', null, label(v.stage)),
      h('dt', null, 'Objective'), h('dd', null, v.primary_objective ?? 'Not set'),
      h('dt', null, 'Health'), h('dd', null, badge(v.health.level), ' ', h('span', { class: 'small muted' }, v.health.reason)),
      h('dt', null, 'Agents'), h('dd', null, v.agents.length ? v.agents.map((a) => a.name).join(', ') : 'None'),
      h('dt', null, 'Recent'), h('dd', null, recentSummary(v.recent_activity))),
    v.unknowns.length ? h('div', { class: 'small muted' }, `Unknowns from intake: ${v.unknowns.map((u) => u.replace(/_/g, ' ')).join(', ')}`) : null);
  draw();
  const founder = state.me.role === 'founder';
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('h1', null, 'Ventures'),
      h('div', { class: 'row' }, h('input', { type: 'search', placeholder: 'Search ventures', 'aria-label': 'Search ventures', oninput: (e) => { q = e.target.value; draw(); } }),
        h('select', { 'aria-label': 'Filter by status', onchange: (e) => { status = e.target.value; draw(); } }, ['all', ...me.statuses].map((s) => h('option', { value: s }, label(s)))),
        founder ? [h('button', { class: 'btn', onclick: () => newVenture(me) }, 'New venture'), h('button', { class: 'btn primary', onclick: intake }, 'Start from an idea')] : null)),
    grid);
}

function newVenture(meta) {
  const name = h('input'), desc = h('textarea'), industry = h('input'), cust = h('input'), obj = h('input');
  const roles = Object.entries(meta.agent_roles.venture);
  const checks = roles.map(([k, r]) => ({ k, box: h('input', { type: 'checkbox', checked: ['general_manager'].includes(k) }), r }));
  modal('New venture', h('div', null, field('Name', name), field('Description', desc), field('Industry', industry), field('Target customer', cust), field('Primary objective', obj),
    field('Agents to create', h('div', { class: 'stack' }, checks.map(({ box, r }) => h('label', { class: 'row' }, box, h('span', null, r.name, h('span', { class: 'muted small' }, `  level ${r.level}`)))), ), 'Autonomy levels start low and are changed only by you.')),
  [{ label: 'Create venture', run: async () => { const v = await post('/ventures', { name: name.value, description: desc.value, industry: industry.value || undefined, target_customer: cust.value || undefined, primary_objective: obj.value || undefined, agent_roles: checks.filter((c) => c.box.checked).map((c) => c.k) }); toast('Venture created'); location.hash = `#/v/${v.id}`; } }]);
}

function intake() {
  const fields = [['name', 'Working name', 'input'], ['problem', 'Problem statement', 'textarea'], ['customer', 'Intended customer', 'input'], ['industry', 'Industry', 'input'], ['geography', 'Geography', 'input'], ['constraints', 'Founder constraints', 'textarea'], ['budget', 'Initial budget', 'input'], ['business_model', 'Preferred business model', 'input'], ['existing_research', 'Existing research or customer access', 'textarea'], ['legal_constraints', 'Legal or operational constraints', 'textarea']];
  const els = Object.fromEntries(fields.map(([k, , t]) => [k, h(t)]));
  modal('Start from an idea', h('div', null, h('p', { class: 'muted' }, 'Only the name is required. Anything left blank is recorded as an unknown and becomes a task. Nothing is guessed.'), fields.map(([k, l]) => field(l, els[k]))),
    [{ label: 'Create venture', run: async () => { const body = Object.fromEntries(fields.map(([k]) => [k, els[k].value.trim()]).filter(([, v]) => v)); const r = await post('/ventures/intake', body); toast(`Created with ${r.unknowns.length} unknowns`); location.hash = `#/v/${r.venture.id}`; } }]);
}
