import { h, table, badge, ago, label, modal, field, toast } from '../ui.js';
import { get, post } from '../api.js';

const STATUSES = ['created', 'planned', 'awaiting_approval', 'queued', 'running', 'completed', 'failed', 'cancelled'];

export async function tasksPage(params, state) {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.venture_id) qs.set('venture_id', params.venture_id);
  const [list, ventures, agents] = await Promise.all([get('/tasks?' + qs), get('/ventures'), state.me.role === 'founder' ? get('/agents') : Promise.resolve([])]);
  const vname = Object.fromEntries(ventures.map((v) => [v.id, v.name]));
  const byId = Object.fromEntries(list.map((t) => [t.id, t]));
  const agentName = Object.fromEntries(agents.map((a) => [a.id, a.name]));
  const reload = () => { location.hash = `#/tasks?${qs}${qs.size ? '&' : ''}t=${Date.now()}`; };
  const filter = (k, v) => { const p = new URLSearchParams(location.hash.split('?')[1] ?? ''); v ? p.set(k, v) : p.delete(k); p.delete('open'); location.hash = '#/tasks?' + p; };
  const page = h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Tasks and workflows'), h('div', { class: 'muted' }, 'One queue for founder, agent and manual work. Tool tasks run on a 2 second tick while the server is up.')),
      h('div', { class: 'row' }, h('select', { 'aria-label': 'Status filter', onchange: (e) => filter('status', e.target.value) }, [h('option', { value: '' }, 'All statuses'), ...STATUSES.map((s) => h('option', { value: s, selected: s === params.status }, label(s)))]),
        h('select', { 'aria-label': 'Venture filter', onchange: (e) => filter('venture_id', e.target.value) }, [h('option', { value: '' }, 'All ventures'), ...ventures.map((v) => h('option', { value: v.id, selected: v.id === params.venture_id }, v.name))]),
        state.me.role === 'founder' ? h('button', { class: 'btn', onclick: async () => { const r = await post('/runtime/tick'); toast(`Ran ${r.ran.length} task(s), ${r.skipped.length} waiting`); reload(); } }, 'Run queue now') : null,
        h('button', { class: 'btn primary', onclick: () => newTask(ventures, agents, reload) }, 'New task'))),
    h('div', { class: 'card' }, table([
      { title: 'Task', render: (t) => h('div', null, h('a', { href: `#/tasks?open=${t.id}${qs.size ? '&' + qs : ''}`, onclick: (e) => { e.preventDefault(); open(t.id); } }, t.title), t.parent_task_id ? h('div', { class: 'small muted' }, `Subtask of ${byId[t.parent_task_id]?.title ?? 'another task'}`) : null) },
      { title: 'Venture', render: (t) => vname[t.venture_id] ?? 'Portfolio' },
      { title: 'Owner', render: (t) => agentName[t.agent_id] ?? (t.assigned_user_id ? 'Founder (manual)' : h('span', { class: 'muted' }, 'Unassigned')) },
      { title: 'Pri', key: 'priority', num: true },
      { title: 'Status', render: (t) => badge(t.status) },
      { title: 'Depends on', render: (t) => t.depends_on.length ? t.depends_on.map((d) => byId[d]?.title ?? d.slice(0, 6)).join(', ') : '' },
      { title: 'Due', render: (t) => t.due_at ? t.due_at.slice(0, 10) : '' },
      { title: 'Updated', render: (t) => ago(t.updated_at) },
    ], list, { empty: 'No tasks match.' })));
  const open = async (id) => {
    const t = await get(`/tasks/${id}`);
    const founder = state.me.role === 'founder';
    const reassign = h('select', null, [h('option', { value: '' }, 'Reassign to agent...'), ...agents.filter((a) => a.status !== 'retired' && (!a.venture_id || a.venture_id === t.venture_id)).map((a) => h('option', { value: a.id }, a.name))]);
    const body = h('div', { class: 'stack' },
      h('div', { class: 'row' }, badge(t.status), h('span', { class: 'muted small' }, `Attempt ${t.attempt}/${t.max_attempts}, depth ${t.depth}, timeout ${t.timeout_ms}ms`)),
      t.description ? h('div', { class: 'pre' }, t.description) : null,
      t.tool_name ? h('div', null, h('h3', null, `Tool: ${t.tool_name}`), h('div', { class: 'pre mono' }, JSON.stringify(t.tool_input, null, 2))) : null,
      t.output ? h('div', null, h('h3', null, 'Output'), h('div', { class: 'pre mono' }, JSON.stringify(t.output, null, 2).slice(0, 3000))) : null,
      t.error ? h('div', { class: 'banner' }, t.error) : null,
      t.approvals.length ? h('div', null, h('h3', null, 'Approvals'), t.approvals.map((a) => h('div', null, badge(a.status), ' ', a.action_summary, a.decided_by ? h('span', { class: 'muted small' }, ` decided ${ago(a.decided_at)}${a.decision_note ? ': ' + a.decision_note : ''}`) : h('a', { href: '#/approvals' }, '  Review')))) : null,
      t.children.length ? h('div', null, h('h3', null, 'Subtasks'), t.children.map((c) => h('div', null, badge(c.status), ' ', c.title))) : null,
      h('div', null, h('h3', null, 'Execution log'), h('div', { class: 'log' }, t.logs.map((l) => h('div', { class: l.level === 'error' ? 'err' : '' }, `${l.at.slice(11, 19)}  ${l.message}`)))),
      h('div', { class: 'row' },
        !['completed', 'cancelled'].includes(t.status) ? h('button', { class: 'btn danger', onclick: async () => { await post(`/tasks/${t.id}/cancel`, {}); toast('Cancelled'); reload(); } }, 'Cancel') : null,
        t.status === 'failed' ? h('button', { class: 'btn', onclick: async () => { await post(`/tasks/${t.id}/retry`); toast('Re-queued'); reload(); } }, 'Retry') : null,
        !t.tool_name && ['queued', 'planned'].includes(t.status) ? h('button', { class: 'btn primary', onclick: async () => { await post(`/tasks/${t.id}/complete`, {}); toast('Completed'); reload(); } }, 'Mark done') : null,
        founder && t.tool_name && ['planned', 'awaiting_approval', 'queued', 'failed'].includes(t.status) ? [reassign, h('button', { class: 'btn', onclick: async () => { if (!reassign.value) return; await post(`/tasks/${t.id}/reassign`, { agent_id: reassign.value }); toast('Reassigned. Policy was re-checked for the new agent.'); reload(); } }, 'Reassign')] : null));
    modal(t.title, body);
  };
  if (params.open) open(params.open).catch(() => {});
  return page;
}

function newTask(ventures, agents, reload) {
  const v = h('select', null, ventures.filter((x) => x.status !== 'archived').map((x) => h('option', { value: x.id }, x.name)));
  const title = h('input'), desc = h('textarea'), pri = h('select', null, [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: n === 3 }, `Priority ${n}`))), due = h('input', { type: 'date' });
  modal('New manual task', h('div', null, h('p', { class: 'muted small' }, 'Manual tasks are done by people. To have an agent run a tool, use the venture workspace (build brief, polling) or the quick command.'), field('Venture', v), field('Title', title), field('Description', desc), field('Priority', pri), field('Due date', due)),
    [{ label: 'Create', run: async () => { const me = await get('/me'); await post('/tasks', { venture_id: v.value, title: title.value, description: desc.value, priority: Number(pri.value), due_at: due.value ? due.value + 'T17:00:00.000Z' : null, assigned_user_id: me.user.id }); reload(); } }]);
}
