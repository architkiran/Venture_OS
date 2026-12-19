import { h, table, label, badge, money } from '../ui.js';
import { get } from '../api.js';

export async function intelligencePage(params) {
  const [qs, checks] = await Promise.all([get('/intelligence/questions'), get('/checks')]);
  const key = params.q ?? qs[0].key;
  const a = await get(`/intelligence/${key}`);
  // Rows need not carry the same keys: a supplier priced by usage has no monthly
  // figure. Taking the columns from the first row alone would drop whatever only
  // later rows record, so this is the union, in the order the keys first appear.
  const cols = [...new Set(a.evidence.flatMap((r) => Object.keys(r)))];
  // Evidence rows carry the server's own column names. Amounts arrive in
  // cents and rates as plain numbers, so both are denominated here rather
  // than printed raw.
  const head = (c) => {
    const cur = /^monthly_([a-z]{3})_cents$/.exec(c);
    if (cur) return `Monthly ${cur[1].toUpperCase()}`;
    return label(c.replace(/_cents$/, '').replace(/_pct$/, ' %'));
  };
  const numeric = (c) => /_cents$|_pct$|^count$|_count$/.test(c);
  const cell = (v, c, row) => {
    if (v && typeof v === 'object' && v.type) return h('a', { href: v.type === 'venture' ? `#/v/${v.id}` : '#/ventures' }, v.label);
    if (v == null) return h('span', { class: 'na-rule', title: 'Not recorded' }, '\u2014');
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (typeof v === 'number' && c.endsWith('_cents')) return money(v, row.currency ?? 'USD');
    if (typeof v === 'number' && c.endsWith('_pct')) return `${v.toFixed(1)}%`;
    // A bare snake_case token is one of the system's own enum values, not prose.
    if (typeof v === 'string' && /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v)) return label(v);
    return String(v);
  };
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Portfolio Intelligence'), h('div', { class: 'muted' }, 'Fixed questions answered from stored records. Free-form questions need a model provider and are planned.'))),
    h('div', { class: 'row' }, qs.map((q) => h('a', { class: `btn ${q.key === key ? 'primary' : ''}`, href: `#/intelligence?q=${q.key}` }, q.label))),
    h('div', { class: 'card stack' }, h('h2', null, qs.find((q) => q.key === key).label), h('p', { style: 'font-size:16px' }, a.answer), h('div', { class: 'small muted' }, `Period: ${a.period}. ${a.basis}`),
      a.evidence.length ? table(cols.map((c) => ({ title: head(c), num: numeric(c), render: (r) => cell(r[c], c, r) })), a.evidence) : null,
      a.missing_data.length ? h('div', { class: 'banner' }, h('strong', null, 'Missing or limited data'), h('ul', null, a.missing_data.map((m) => h('li', null, m)))) : null),
    checksCard(checks));
}

function checksCard(c) {
  const failed = c.results.filter((r) => !r.passed);
  const sev = (s) => s === 'critical' ? 'bad' : s === 'warn' ? 'warn' : '';
  return h('div', { class: 'card stack' },
    h('header', null, h('h2', null, 'Data checks'),
      h('span', { class: 'row small' }, badge(c.totals.critical ? 'bad' : '', `${c.totals.critical} critical`), badge(c.totals.warn ? 'warn' : '', `${c.totals.warn} to look at`), badge('ok', `${c.totals.passed} passed`))),
    h('p', { class: 'note' }, `${c.checks_run} checks across ${c.ventures_covered} venture(s). ${c.note}`),
    failed.length ? h('div', { class: 'stack' }, failed.map((r) => h('div', { class: 'tile' },
      h('div', { class: 'row', style: 'justify-content:space-between;gap:8px' }, h('strong', null, r.title), badge(sev(r.severity), `${r.count} found`)),
      h('p', { class: 'small' }, r.means),
      h('p', { class: 'note' }, 'What to do: ', r.action),
      h('ul', { class: 'small tight' }, r.findings.slice(0, 8).map((f) => h('li', null, f.venture_name ? h('a', { href: `#/v/${f.venture_id}` }, f.venture_name) : 'Portfolio', ': ', f.label))),
      r.count > 8 ? h('div', { class: 'small muted' }, `and ${r.count - 8} more`) : null)))
      : h('div', { class: 'empty' }, 'Every check passed against the records as they stand.'),
    h('details', null, h('summary', { class: 'small muted' }, `Checks that passed (${c.totals.passed})`),
      h('ul', { class: 'small tight' }, c.results.filter((r) => r.passed).map((r) => h('li', null, r.title)))));
}
