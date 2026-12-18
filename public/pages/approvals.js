import { h, badge, ago, toast, money, label } from '../ui.js';
import { get, post } from '../api.js';

export async function approvalsPage(params, state) {
  if (state.me.role !== 'founder') return h('div', { class: 'page' }, h('div', { class: 'card muted' }, 'Only the founder can decide approvals.'));
  const status = params.status ?? 'pending';
  const [list, ventures] = await Promise.all([get(`/approvals?status=${status}`), get('/ventures')]);
  const vname = Object.fromEntries(ventures.map((v) => [v.id, v.name]));
  const reload = () => { location.hash = `#/approvals?status=${status}&t=${Date.now()}`; };
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Approvals inbox'), h('div', { class: 'muted' }, 'Nothing here runs until you decide. Approving queues the exact payload shown.')),
      h('select', { 'aria-label': 'Status', onchange: (e) => (location.hash = `#/approvals?status=${e.target.value}`) }, ['pending', 'approved', 'rejected', 'changes_requested'].map((s) => h('option', { value: s, selected: s === status }, label(s))))),
    list.length ? list.map((a) => card(a, vname, reload)) : h('div', { class: 'card empty' }, status === 'pending' ? 'Nothing is waiting for you.' : 'No approvals with this status.'));
}

function card(a, vname, reload) {
  const note = h('textarea', { placeholder: 'Note (required to reject or request changes)', 'aria-label': 'Decision note' });
  const decide = (path, ok) => async () => { await post(`/approvals/${a.id}/${path}`, { note: note.value }); toast(ok); reload(); };
  return h('div', { class: 'card stack' },
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('h2', null, a.action_summary), h('div', { class: 'row' }, badge(a.status), h('span', { class: 'muted small' }, `${vname[a.venture_id] ?? 'Portfolio'}, requested ${ago(a.created_at)}`))),
    h('dl', { class: 'kv' },
      h('dt', null, 'Why'), h('dd', null, a.rationale), h('dt', null, 'Expected benefit'), h('dd', null, a.expected_benefit), h('dt', null, 'Potential downside'), h('dd', null, a.downside),
      h('dt', null, 'Estimated cost'), h('dd', null, a.est_cost_cents ? money(a.est_cost_cents, a.currency) : 'None stated'),
      h('dt', null, 'Reversible'), h('dd', null, a.reversible === null ? 'Unknown' : a.reversible ? 'Yes' : badge('bad', 'No, cannot be undone')),
      h('dt', null, 'Evidence'), h('dd', null, a.evidence.length ? a.evidence.map((e) => h('div', null, e)) : h('span', { class: 'muted' }, 'None attached')),
      a.policy_note ? h('dt', null, 'Why it reached you') : null, a.policy_note ? h('dd', null, a.policy_note) : null,
      h('dt', null, 'Exact data'), h('dd', null, h('div', { class: 'pre mono' }, JSON.stringify(a.payload.tool_input, null, 2)), h('div', { class: 'small muted' }, `Tool: ${a.payload.tool_name}`))),
    a.status === 'pending' ? h('div', { class: 'stack' }, note, h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: decide('approve', 'Approved and queued') }, 'Approve'), h('button', { class: 'btn', onclick: decide('request-changes', 'Sent back for changes') }, 'Request changes'), h('button', { class: 'btn danger', onclick: decide('reject', 'Rejected') }, 'Reject')))
      : h('div', { class: 'small muted' }, `Decided ${ago(a.decided_at)}${a.decision_note ? `: ${a.decision_note}` : ''}`));
}
