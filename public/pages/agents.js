import { h, table, badge, ago, modal, field, toast, money } from '../ui.js';
import { get, post, patch } from '../api.js';

export async function agentsPage(params, state) {
  const founderNow = state.me.role === 'founder';
  const [all, policies] = await Promise.all([get('/agents'), founderNow ? get('/policies') : Promise.resolve([])]);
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
      { title: 'Agent', render: (a) => h('div', { title: a.objective }, h('strong', null, a.name)) },
      { title: 'Scope', render: (a) => (a.venture_name ? h('span', { class: 'nowrap' }, a.venture_name) : badge('info', 'Portfolio')) },
      { title: 'Status', render: (a) => badge(a.status) },
      { title: 'Running', render: (a) => a.current_task ? h('a', { href: `#/tasks?open=${a.current_task.id}` }, a.current_task.title) : h('span', { class: 'muted' }, '\u2014') },
      { title: 'Policies', render: (a) => a.policy.warning ? h('span', { class: 'warn-text small', title: a.policy.warning }, a.policy.effective ? String(a.policy.effective) : 'none') : a.policy.effective ? h('span', { class: 'small', title: a.policy.tools.join(', ') }, String(a.policy.effective)) : h('span', { class: 'muted small', title: 'Policies only change behaviour at level 3 or above.' }, '\u2014') },
      { title: 'Autonomy', render: (a) => founder && a.status !== 'retired' ? h('select', { 'aria-label': 'Autonomy level', onchange: async (e) => { if (Number(e.target.value) > a.autonomy_level && !confirm(`Raise ${a.name} to level ${e.target.value}? ${meta.autonomy_levels[e.target.value]}`)) { e.target.value = a.autonomy_level; return; } await patch(`/agents/${a.id}`, { autonomy_level: Number(e.target.value) }); toast('Autonomy changed and audited'); reload(); } }, lv.map(([k, d]) => h('option', { value: k, selected: Number(k) === a.autonomy_level, title: d }, `L${k}`))) : `L${a.autonomy_level}` },
      { title: 'Tools', render: (a) => h('span', { class: 'small mono', title: a.tools.join('\n') }, a.tools.length > 2 ? `${a.tools.slice(0, 2).join(', ')} +${a.tools.length - 2}` : a.tools.join(', ')) },
      { title: 'Done / failed', render: (a) => h('span', { class: 'small' }, `${a.completed_tasks} / ${a.failed_tasks}`) },
      { title: 'Spend (month)', num: true, render: (a) => a.spend_cents_month ? money(a.spend_cents_month) : h('span', { class: 'muted' }, '$0') },
      { title: 'Last activity', render: (a) => ago(a.last_activity) },
      { title: '', render: (a) => !founder || a.status === 'retired' ? '' : h('div', { class: 'row' },
        a.status === 'paused' ? h('button', { class: 'btn small', onclick: act(a, { status: 'idle' }, 'Resumed'), title: 'Resume' }, 'Resume') : h('button', { class: 'btn small', onclick: act(a, { status: 'paused' }, 'Paused'), title: 'Pause' }, 'Pause'),
        h('button', { class: 'btn small danger', onclick: () => confirm(`Retire ${a.name}? This cannot be undone.`) && act(a, { status: 'retired' }, 'Retired')(), title: 'Retire' }, 'Retire')) },
    ], list, { empty: 'No agents.' })),
    founder ? h('div', { class: 'card' }, h('header', null, h('h2', null, 'Autonomy policies'), h('button', { class: 'btn small primary', onclick: () => newPolicy(state, all) }, 'New policy')),
      h('p', { class: 'note' }, 'A policy is what makes level 3 differ from level 2. It lets one agent run one tool unattended inside explicit limits. High-impact actions can never be covered, every policy expires, and every use is counted below and written to the audit log.'),
      list.some((a) => a.policy.warning) ? h('div', { class: 'banner warn' }, list.filter((a) => a.policy.warning).map((a) => h('div', null, `${a.name}: ${a.policy.warning}`))) : null,
      table([
        { title: 'Policy', render: (p) => h('div', null, h('strong', null, p.name), h('div', { class: 'small muted' }, p.reason)) },
        { title: 'Agent', render: (p) => all.find((a) => a.id === p.agent_id)?.name ?? p.agent_id },
        { title: 'Tool', render: (p) => h('span', { class: 'mono small' }, p.tool_name) },
        { title: 'Limits', render: (p) => h('div', { class: 'small' }, [`${p.max_per_day}/day`, p.max_amount_cents != null ? `max ${money(p.max_amount_cents)} each` : null, p.max_spend_cents_per_month != null ? `${money(p.max_spend_cents_per_month)}/month` : null, p.allowed_values ? Object.entries(p.allowed_values).map(([f, v]) => `${f} in ${v.join('/')}`).join('; ') : null].filter(Boolean).join(' · ')) },
        { title: 'Used', render: (p) => h('div', { class: 'small' }, `${p.used_today} today, ${p.total_uses} total`, p.spent_this_month_cents ? h('div', { class: 'muted' }, `${money(p.spent_this_month_cents)} this month`) : null) },
        { title: 'State', render: (p) => h('div', null, badge(p.state === 'active' ? 'ok' : p.state === 'expired' ? 'warn' : 'muted', p.state), p.days_left != null ? h('div', { class: 'small muted' }, `${p.days_left} day(s) left`) : h('div', { class: 'small muted' }, p.expires_on)) },
        { title: '', render: (p) => p.status === 'active' ? h('button', { class: 'btn small danger', onclick: () => revoke(p) }, 'Revoke') : h('span', { class: 'muted small' }, p.revoke_reason ?? '') },
      ], policies, { empty: 'No policies. Every agent at level 3 therefore behaves as level 2.' })) : null,
    h('div', { class: 'card' }, h('h3', null, 'Autonomy levels'), h('ul', { class: 'muted' }, lv.map(([k, d]) => h('li', null, `L${k}: ${d}`))),
      h('p', { class: 'note' }, 'Level changes are founder-only and audited. Changing a level never approves work already waiting, and reassigning a task re-checks policy against the new agent. Model cost is zero until a model provider is connected.')));
}

function newPolicy(state, agents) {
  const eligible = agents.filter((a) => a.status !== 'retired');
  const ag = h('select', null, eligible.map((a) => h('option', { value: a.id }, `${a.name} (${a.venture_name ?? 'Portfolio'}, L${a.autonomy_level})`)));
  const toolSel = h('select');
  const warn = h('div', { class: 'small muted' });
  const draw = () => {
    const a = eligible.find((x) => x.id === ag.value);
    const usable = a.tools.filter((t) => (state.meta.tools.find((m) => m.name === t)?.impact) !== 'high');
    toolSel.replaceChildren(...usable.map((t) => h('option', { value: t }, `${t} (${state.meta.tools.find((m) => m.name === t)?.impact})`)));
    if (!usable.length) toolSel.replaceChildren(h('option', { value: '' }, 'This agent holds no tool a policy can cover'));
    warn.textContent = a.autonomy_level >= 3 ? '' : `This agent is at level ${a.autonomy_level}. The policy does nothing until you raise it to level 3.`;
  };
  ag.onchange = draw; draw();
  const name = h('input', { placeholder: 'Small builds' }), reason = h('textarea', { placeholder: 'Why this agent may act unattended here' });
  const perDay = h('input', { type: 'number', min: 1, max: 500, value: 2 });
  const perAction = h('input', { type: 'number', min: 0, step: '0.01', placeholder: 'No per-action cap' });
  const perMonth = h('input', { type: 'number', min: 0, step: '0.01', placeholder: 'No monthly cap' });
  const until = h('input', { type: 'date', value: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10) });
  modal('New autonomy policy', h('div', null,
    h('p', { class: 'note' }, 'The agent may run this tool without asking, but only inside these limits. Anything outside them comes back to you as an approval that names the limit it crossed.'),
    field('Agent', ag), warn, field('Tool', toolSel), field('Name', name), field('Reason', reason),
    field('Runs per day', perDay), field('Most per action', perAction, 'Only applies to tools that carry an amount. A tool with no amount can never satisfy this cap.'),
    field('Most per month', perMonth), field('Expires on', until, 'Required. A policy may run for at most 365 days, then you renew it deliberately.')),
    [{ label: 'Create policy', run: async () => {
      const body = { agent_id: ag.value, tool_name: toolSel.value, name: name.value, reason: reason.value, max_per_day: Number(perDay.value), expires_on: until.value };
      if (perAction.value !== '') body.max_amount_cents = Math.round(Number(perAction.value) * 100);
      if (perMonth.value !== '') body.max_spend_cents_per_month = Math.round(Number(perMonth.value) * 100);
      const r = await post('/policies', body);
      toast(r.note ?? 'Policy created and audited');
      location.hash = '#/agents?t=' + Date.now();
    } }]);
}
function revoke(p) {
  const why = h('input', { placeholder: 'Why it is being revoked' });
  modal(`Revoke "${p.name}"`, h('div', null, h('p', { class: 'note' }, 'The agent goes back to asking for approval on this tool at once.'), field('Reason', why)),
    [{ label: 'Revoke', run: async () => { await post(`/policies/${p.id}/revoke`, { reason: why.value }); location.hash = '#/agents?t=' + Date.now(); } }]);
}

function createAgent(state, list) {
  const ventures = [...new Map(list.filter((a) => a.venture_id).map((a) => [a.venture_id, a.venture_name])).entries()];
  const scope = h('select', null, ventures.map(([id, n]) => h('option', { value: id }, n)));
  const roles = Object.entries(state.meta.agent_roles.venture);
  const role = h('select', null, roles.map(([k, r]) => h('option', { value: k }, r.name)));
  modal('New agent', h('div', null, field('Venture', scope), field('Role', role, 'Starts at the role default level. Raise it afterwards if you want.')), [{ label: 'Create', run: async () => { await post(`/ventures/${scope.value}/agents`, { role: role.value }); location.hash = '#/agents?t=' + Date.now(); } }]);
}
