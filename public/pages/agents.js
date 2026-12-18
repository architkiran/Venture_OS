import { h, table, badge, ago, modal, field, toast, money } from '../ui.js';
import { get, post, patch } from '../api.js';

export async function agentsPage(params, state) {
  const all = await get('/agents');
  const scopes = [...new Set(all.map((a) => a.venture_name ?? 'Portfolio'))];
  const list = params.scope ? all.filter((a) => (a.venture_name ?? 'Portfolio') === params.scope) : all;
  const meta = state.meta;
  const founder = state.me.role === 'founder';
  const lv = Object.entries(meta.autonomy_levels);
  const reload = () => { location.hash = '#/agents?t=' + Date.now(); };
  const act = (a, body, msg) => async () => { await patch(`/agents/${a.id}`, body); toast(msg); reload(); };
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Agent Control Room'), h('div', { class: 'muted' }, 'Agents are service identities with a scope, a tool allow-list and an autonomy level. They act only on tasks, and only while the server is running.')),
      h('div', { class: 'row' }, h('select', { 'aria-label': 'Filter by scope', onchange: (e) => { location.hash = '#/agents' + (e.target.value ? '?scope=' + encodeURIComponent(e.target.value) : ''); } }, [h('option', { value: '' }, 'All scopes'), ...scopes.map((s) => h('option', { value: s, selected: s === params.scope }, s))]), founder ? h('button', { class: 'btn primary', onclick: () => createAgent(state, all) }, 'New agent') : null)),
    h('div', { class: 'card' }, table([
      { title: 'Agent', render: (a) => h('div', null, h('strong', null, a.name), h('div', { class: 'small muted' }, a.objective)) },
      { title: 'Scope', render: (a) => a.venture_name ?? h('span', null, badge('info', 'Portfolio')) },
      { title: 'Status', render: (a) => badge(a.status) },
      { title: 'Current task', render: (a) => a.current_task ? h('a', { href: `#/tasks?open=${a.current_task.id}` }, a.current_task.title) : h('span', { class: 'muted' }, 'None running') },
      { title: 'Autonomy', render: (a) => founder && a.status !== 'retired' ? h('select', { 'aria-label': 'Autonomy level', onchange: async (e) => { if (Number(e.target.value) > a.autonomy_level && !confirm(`Raise ${a.name} to level ${e.target.value}? ${meta.autonomy_levels[e.target.value]}`)) { e.target.value = a.autonomy_level; return; } await patch(`/agents/${a.id}`, { autonomy_level: Number(e.target.value) }); toast('Autonomy changed and audited'); reload(); } }, lv.map(([k, d]) => h('option', { value: k, selected: Number(k) === a.autonomy_level, title: d }, `L${k}`))) : `L${a.autonomy_level}` },
      { title: 'Tools', render: (a) => h('span', { class: 'small' }, a.tools.join(', ')) },
      { title: 'Done / failed', render: (a) => `${a.completed_tasks} / ${a.failed_tasks}` },
      { title: 'Spend (month)', num: true, render: (a) => a.spend_cents_month ? money(a.spend_cents_month) : h('span', { class: 'muted' }, '$0') },
      { title: 'Last activity', render: (a) => ago(a.last_activity) },
      { title: '', render: (a) => !founder || a.status === 'retired' ? '' : h('div', { class: 'row' },
        a.status === 'paused' ? h('button', { class: 'btn small', onclick: act(a, { status: 'idle' }, 'Resumed') }, 'Resume') : h('button', { class: 'btn small', onclick: act(a, { status: 'paused' }, 'Paused') }, 'Pause'),
        h('button', { class: 'btn small danger', onclick: () => confirm(`Retire ${a.name}? This cannot be undone.`) && act(a, { status: 'retired' }, 'Retired')() }, 'Retire')) },
    ], list, { empty: 'No agents.' })),
    h('div', { class: 'card' }, h('h3', null, 'Autonomy levels'), h('ul', { class: 'muted' }, lv.map(([k, d]) => h('li', null, `L${k}: ${d}`))),
      h('p', { class: 'small muted' }, 'Level changes are founder-only and audited. Changing a level never approves work already waiting, and reassigning a task re-checks policy against the new agent. Model cost is zero until a model provider is connected.')));
}

function createAgent(state, list) {
  const ventures = [...new Map(list.filter((a) => a.venture_id).map((a) => [a.venture_id, a.venture_name])).entries()];
  const scope = h('select', null, ventures.map(([id, n]) => h('option', { value: id }, n)));
  const roles = Object.entries(state.meta.agent_roles.venture);
  const role = h('select', null, roles.map(([k, r]) => h('option', { value: k }, r.name)));
  modal('New agent', h('div', null, field('Venture', scope), field('Role', role, 'Starts at the role default level. Raise it afterwards if you want.')), [{ label: 'Create', run: async () => { await post(`/ventures/${scope.value}/agents`, { role: role.value }); location.hash = '#/agents?t=' + Date.now(); } }]);
}
