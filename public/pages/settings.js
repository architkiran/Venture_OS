import { h, table, badge, ago, modal, field, toast, money, EM_RULE } from '../ui.js';
import { get, post, put, del } from '../api.js';

export async function settingsPage(params, state) {
  if (state.me.role !== 'founder') return h('div', { class: 'page' }, h('div', { class: 'card muted' }, 'Settings are founder-only.'));
  const [ints, costs, users, fx, verify, demo, backups, retention, metrics] = await Promise.all([get('/integrations'), get('/costs'), get('/users'), get('/fx'), get('/audit/verify'), get('/admin/demo-data'), get('/ops/backups'), get('/ops/retention'), get('/ops/metrics')]);
  const reload = () => { location.hash = '#/settings?t=' + Date.now(); };
  const ai = ints.find((i) => i.kind === 'ai_company');
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('h1', null, 'Integrations and settings')),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Integrations')),
      h('p', { class: 'note' }, 'Secrets are never stored here. A credential reference is the name of an environment variable on the server.'),
      table([{ title: 'Integration', key: 'label' }, { title: 'Status', render: (i) => badge(i.configurable ? (i.mode === 'disconnected' ? 'idle' : 'ok') : '', i.status) }, { title: '', render: (i) => i.configurable ? h('button', { class: 'btn small', onclick: () => configureAi(ai, reload) }, 'Configure') : h('span', { class: 'na-rule', title: 'No adapter is built yet' }, '\u2014') }], ints)),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Model cost')), costs.note ? h('p', { class: 'muted' }, costs.note) : table([{ title: 'Agent', key: 'k' }, { title: 'Calls', key: 'calls', num: true }, { title: 'Cost', num: true, render: (r) => money(r.cost_cents) }], costs.by_agent), h('p', { class: 'note' }, 'Budgets and hard limits are enforced per agent and per venture in the runtime (set on agents and ventures).')),
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Audit chain')), h('p', null, verify.ok ? badge('ok', 'Intact') : badge('bad', `Broken at event ${verify.broken_at_seq}`)), h('p', { class: 'note' }, 'Every event stores a hash of the one before it. Edits to history are detectable, not impossible. Automatic off-box backups are still planned; export below is the manual equivalent.'), h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/activity' }, 'Open activity log'), h('button', { class: 'btn', onclick: () => downloadExport() }, 'Export everything')))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Users'), h('button', { class: 'btn small', onclick: () => addUser(reload) }, 'Add collaborator')), table([{ title: 'Name', key: 'name' }, { title: 'Email', key: 'email' }, { title: 'Role', key: 'role' }], users), h('p', { class: 'note' }, 'Grant venture access from the venture Settings tab or the API (POST /api/ventures/:id/members).')),
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Backups'), h('button', { class: 'btn small', onclick: async () => { const b = await post('/ops/backups', {}); toast(`Wrote ${(b.size_bytes / 1024).toFixed(0)} KB`); reload(); } }, 'Back up now')),
        backups.stale ? h('div', { class: 'banner warn' }, `The last backup was ${backups.hours_since_last} hours ago.`) : null,
        h('p', { class: 'note' }, backups.note),
        h('p', { class: 'small mono' }, backups.directory),
        table([{ title: 'Taken', render: (b) => ago(b.created_at) }, { title: 'Size', num: true, render: (b) => `${(b.size_bytes / 1024).toFixed(0)} KB` }, { title: 'Ventures', key: 'ventures', num: true },
          { title: 'Chain', render: (b) => b.chain_verified ? badge('ok', 'verified') : badge('bad', 'not verified') }], backups.backups.slice(0, 6), { empty: 'None yet. One is written automatically every 24 hours while the server runs.' })),

      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Retention')),
        h('p', { class: 'note' }, retention.note),
        table([{ title: 'Records', render: (p) => h('div', null, h('strong', null, p.label), h('div', { class: 'small muted' }, p.note)) },
          { title: 'Rows', key: 'rows', num: true },
          { title: 'Keep for', render: (p) => h('select', { 'aria-label': `Retention for ${p.label}`, onchange: async (e) => { await put('/ops/retention', { kind: p.kind, keep_days: e.target.value ? Number(e.target.value) : null }); reload(); } },
            [h('option', { value: '', selected: p.keep_days === null }, 'Forever'), ...[7, 30, 90, 180, 365, 730].filter((d) => d >= p.min_days).map((d) => h('option', { value: d, selected: p.keep_days === d }, `${d} days`))]) },
          { title: 'Past the window', num: true, render: (p) => p.rows_past_cutoff ? h('span', { class: 'warn-text' }, String(p.rows_past_cutoff)) : h('span', { class: 'muted' }, '0') }], retention.policies),
        retention.policies.some((p) => p.rows_past_cutoff) ? h('button', { class: 'btn small danger', onclick: async () => { const r = await post('/ops/retention/apply', {}); toast(`Deleted ${r.total} row(s)`); reload(); } }, 'Apply now') : null),

      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Health')),
        h('div', { class: 'grid g2' },
          h('div', null, h('div', { class: 'small muted' }, 'Uptime'), h('strong', null, `${Math.round(metrics.uptime_seconds / 60)} min`)),
          h('div', null, h('div', { class: 'small muted' }, 'Node'), h('strong', null, metrics.node_version)),
          h('div', null, h('div', { class: 'small muted' }, 'Memory'), h('strong', null, `${(metrics.memory_rss_bytes / 1048576).toFixed(0)} MB`)),
          h('div', null, h('div', { class: 'small muted' }, 'Audit events'), h('strong', null, String(metrics.audit_events))),
          h('div', null, h('div', { class: 'small muted' }, 'Failed tasks, 24h'), h('strong', { class: metrics.tasks_failed_24h ? 'warn-text' : '' }, String(metrics.tasks_failed_24h))),
          h('div', null, h('div', { class: 'small muted' }, 'Tool errors, 24h'), h('strong', { class: metrics.tool_errors_24h ? 'warn-text' : '' }, String(metrics.tool_errors_24h))),
          h('div', null, h('div', { class: 'small muted' }, 'Stored files'), h('strong', null, `${(metrics.files_bytes / 1048576).toFixed(1)} MB`)),
          h('div', null, h('div', { class: 'small muted' }, 'Policy uses, 24h'), h('strong', null, String(metrics.policy_uses_24h)))),
        h('p', { class: 'note' }, 'One structured JSON line per request goes to standard output for whatever collects it. Nothing is sent anywhere.')),

      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Demo data')),
        demo.present
          ? h('div', { class: 'stack' },
            h('p', null, `${demo.demo_ventures.length} demo venture(s) and ${demo.total_rows} row(s) across ${demo.tables.length} table(s).`),
            h('p', { class: 'note' }, demo.note),
            h('p', { class: 'note' }, demo.keeps),
            h('details', null, h('summary', { class: 'small' }, 'What would be removed'),
              table([{ title: 'Table', key: 'table' }, { title: 'Rows', key: 'rows', num: true }], demo.tables)),
            h('button', { class: 'btn danger', onclick: () => removeDemo(demo, reload) }, 'Remove all demo data'))
          : h('p', { class: 'muted' }, 'None. Everything here is yours.')),
      h('div', { class: 'card' }, h('header', null, h('h2', null, 'Exchange rates'), h('button', { class: 'btn small', onclick: () => addFx(reload) }, 'Set rate')), table([{ title: 'Pair', render: (r) => `${r.from_currency} to ${r.to_currency}` }, { title: 'Rate', key: 'rate', num: true }, { title: 'As of', key: 'as_of' }, { title: 'Source', key: 'source' }], fx, { empty: 'No rates. Multi-currency totals stay separate until you add one.' }))));
}
async function downloadExport() {
  const data = await get('/export');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `venture-os-export-${data.generated_at.slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(a.href);
  toast(data.audit_chain.verified ? 'Exported. The audit chain verified.' : 'Exported, but the audit chain did NOT verify.', !data.audit_chain.verified);
}

function removeDemo(demo, reload) {
  const names = demo.demo_ventures.map((v) => v.name).join(', ');
  modal('Remove all demo data', h('div', null,
    h('p', null, `This deletes ${names} and every record belonging to them, ${demo.total_rows} row(s) in all.`),
    h('p', { class: 'note' }, demo.note),
    h('p', { class: 'note' }, demo.keeps),
    h('p', { class: 'small' }, 'It cannot be undone.')),
    [{ label: 'Remove it', run: async () => { const r = await del('/admin/demo-data'); toast(`Removed ${r.total_rows} row(s)`); reload(); } }]);
}

function configureAi(ai, reload) {
  const mode = h('select', null, [['disconnected', 'Disconnected'], ['mock', 'Local mock (simulated, builds nothing)'], ['http', 'HTTP adapter']].map(([k, l]) => h('option', { value: k, selected: ai.mode === k }, l)));
  const url = h('input', { value: ai.config.base_url ?? '', placeholder: 'https://ai-company.example.com' }), ref = h('input', { value: ai.credential_ref ?? '', placeholder: 'AI_COMPANY_TOKEN' });
  modal('AI Company connection', h('div', null, h('p', { class: 'note' }, 'Contract: POST /v1/build-requests and GET /v1/build-requests/:id. See docs/AI_COMPANY_INTEGRATION.md.'), field('Mode', mode), field('Base URL', url, 'https, or http on localhost'), field('Credential reference', ref, 'Name of an environment variable holding the bearer token. Never paste the token.')), [{ label: 'Save', run: async () => { await put('/integrations/ai_company', { mode: mode.value, base_url: url.value || undefined, credential_ref: ref.value || undefined }); toast('Saved'); reload(); } }]);
}
function addUser(reload) {
  const e = h('input', { type: 'email' }), n = h('input');
  modal('Add collaborator', h('div', null, field('Name', n), field('Email', e)), [{ label: 'Create', run: async (close) => { const r = await post('/users', { name: n.value, email: e.value }); close(); modal('Access token', h('div', null, h('p', null, 'Shown once. Send it to the collaborator over a secure channel.'), h('div', { class: 'pre mono' }, r.token))); reload(); return false; } }]);
}
function addFx(reload) {
  const f = h('input', { maxlength: 3, placeholder: 'EUR' }), t = h('input', { maxlength: 3, placeholder: 'USD' }), r = h('input', { type: 'number', step: '0.0001' }), d = h('input', { type: 'date' }), s = h('input', { placeholder: 'e.g. ECB reference rate' });
  modal('Exchange rate', h('div', null, field('From', f), field('To', t), field('Rate', r), field('As of', d), field('Source', s)), [{ label: 'Save', run: async () => { await put('/fx', { from: f.value.toUpperCase(), to: t.value.toUpperCase(), rate: Number(r.value), as_of: d.value, source: s.value }); reload(); } }]);
}

export async function activityPage(params, state) {
  const rows = await get('/audit' + (state.me.role === 'founder' ? '' : '?venture_id=' + (params.venture_id ?? '')));
  const PAGE = 40;
  let shown = PAGE;

  // An id is truncated only when it is one. The system actor is named, not
  // numbered, and cutting "venture-os" to six characters read as a glitch.
  const short = (v) => (v && /^[0-9a-f]{8}-/.test(v) ? v.slice(0, 8) : v);
  const body = h('div', null);

  const draw = () => {
    const page = rows.slice(0, shown);
    body.replaceChildren(
      table([
        { title: 'When', render: (a) => h('span', { class: 'nowrap', title: a.at }, ago(a.at)) },
        { title: 'Actor', render: (a) => h('span', { class: 'nowrap' }, a.actor_type, a.actor_id ? h('span', { class: 'muted mono' }, ' ', short(a.actor_id)) : null) },
        { title: 'Action', render: (a) => h('span', { class: 'mono nowrap' }, a.action) },
        { title: 'Entity', render: (a) => (a.entity_type ? h('span', { class: 'nowrap' }, a.entity_type, h('span', { class: 'muted mono' }, ' ', short(a.entity_id) ?? '')) : h('span', { class: 'na-rule' }, EM_RULE)) },
        { title: 'Detail', render: (a) => {
          const d = JSON.stringify(a.detail ?? {});
          return d === '{}'
            ? h('span', { class: 'na-rule', title: 'Nothing beyond the action itself was recorded' }, EM_RULE)
            : h('span', { class: 'mono clip', title: d }, d);
        } },
      ], page),
      shown < rows.length
        ? h('div', { class: 'row', style: 'margin-top:12px' },
          h('button', { class: 'btn small', onclick: () => { shown += PAGE; draw(); } }, `Show ${Math.min(PAGE, rows.length - shown)} more`),
          h('span', { class: 'muted small' }, `${shown} of ${rows.length} shown`))
        : h('div', { class: 'muted small', style: 'margin-top:12px' }, `All ${rows.length} entries shown. The server returns the most recent 200.`),
    );
  };
  draw();

  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Activity log'),
      h('div', { class: 'muted' }, 'Append-only, hash chained. Secrets are redacted before storage.'))),
    h('div', { class: 'card' }, body));
}
