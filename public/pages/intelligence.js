import { h, table, label } from '../ui.js';
import { get } from '../api.js';

export async function intelligencePage(params) {
  const qs = await get('/intelligence/questions');
  const key = params.q ?? qs[0].key;
  const a = await get(`/intelligence/${key}`);
  const cols = a.evidence.length ? Object.keys(a.evidence[0]) : [];
  const cell = (v) => v && typeof v === 'object' && v.type ? h('a', { href: v.type === 'venture' ? `#/v/${v.id}` : v.type === 'risk' ? '#/ventures' : '#/ventures' }, v.label) : v == null ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v);
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Portfolio Intelligence'), h('div', { class: 'muted' }, 'Fixed questions answered from stored records. Free-form questions need a model provider and are planned.'))),
    h('div', { class: 'row' }, qs.map((q) => h('a', { class: `btn ${q.key === key ? 'primary' : ''}`, href: `#/intelligence?q=${q.key}` }, q.label))),
    h('div', { class: 'card stack' }, h('h2', null, qs.find((q) => q.key === key).label), h('p', { style: 'font-size:16px' }, a.answer), h('div', { class: 'small muted' }, `Period: ${a.period}. ${a.basis}`),
      a.evidence.length ? table(cols.map((c) => ({ title: label(c), render: (r) => cell(r[c]) })), a.evidence) : null,
      a.missing_data.length ? h('div', { class: 'banner' }, h('strong', null, 'Missing or limited data'), h('ul', null, a.missing_data.map((m) => h('li', null, m)))) : null));
}
