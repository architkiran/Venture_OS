import { enter, leave } from './motion.js';
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c instanceof Node ? c : document.createTextNode(String(c))); };
  kids.forEach(add);
  return el;
}

export const money = (cents, cur = 'USD') => cents == null ? 'n/a' : new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(cents / 100);
export const moneyMap = (m) => { const e = Object.entries(m ?? {}); return e.length ? e.map(([c, v]) => money(v, c)).join(' + ') : 'None recorded'; };
export const ago = (iso) => { if (!iso) return 'never'; const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return `${Math.floor(s / 86400)}d ago`; };
/* Acronyms that a sentence-case pass would otherwise mangle ("ai model"). */
const ACRONYMS = { ai: 'AI', api: 'API', crm: 'CRM', mrr: 'MRR', qa: 'QA', url: 'URL', id: 'ID' };
export const label = (s) => String(s ?? '').replace(/_/g, ' ')
  .replace(/\b[a-z]+\b/g, (w) => ACRONYMS[w] ?? w)
  .replace(/^./, (c) => c.toUpperCase());

export const EM_RULE = '\u2014';

/**
 * An audit action read as a sentence rather than as the key it is stored under.
 * The activity log keeps the raw key, because there the exact identifier is the
 * point; everywhere else a person is skimming and "Task completed" is the fact.
 */
export const actionLabel = (a) => label(String(a ?? '').replace(/\./g, ' '));

const TONE = { warn: 'warn', bad: 'bad', info: 'info', completed: 'ok', approved: 'ok', operating: 'ok', idle: 'ok', ok: 'ok', deployed: 'ok', active: 'ok', failed: 'bad', rejected: 'bad', critical: 'bad', high: 'bad', retired: 'bad', attention: 'warn', awaiting_approval: 'warn', pending: 'warn', changes_requested: 'warn', paused: 'warn', medium: 'warn', running: 'info', queued: 'info', building: 'info', testing: 'info', accepted: 'info', launch: 'info', validation: 'info', research: 'info' };
export const badge = (s, text) => h('span', { class: `badge ${TONE[s] ?? ''}` }, text ?? label(s));

export function table(cols, rows, { onRow, empty = 'Nothing here yet.' } = {}) {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'scroll' }, h('table', null,
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.num ? 'num' : '' }, c.title)))),
    h('tbody', null, rows.map((r) => h('tr', { class: onRow ? 'click' : '', onclick: onRow ? () => onRow(r) : null }, cols.map((c) => h('td', { class: c.num ? 'num' : '' }, c.render ? c.render(r) : r[c.key] ?? '')))))));
}

/**
 * A figure and the note that qualifies it. `mark` prints a superscript that ties this figure to a
 * numbered note set beneath the block, which is where a definition belongs in a document of record.
 * An unavailable figure is drawn as an em rule, never as a confident zero.
 */
export function kpi(labelText, value, sub, { def, na, mark, small } = {}) {
  const unavailable = na || value === 'Not available' || value === 'n/a';
  const shown = unavailable && (value === 'Not available' || value === 'n/a') ? EM_RULE : value;
  // A figure is a figure. A phrase standing in for one ("None recorded") is a
  // statement about the data, and setting it in the display face at full size
  // made it shout louder than the numbers beside it.
  const prose = !unavailable && typeof shown === 'string' && /\s/.test(shown) && !/\d/.test(shown);
  return h('div', { class: 'figure' },
    h('div', { class: `value${small || prose ? ' sm' : ''}${unavailable || prose ? ' na' : ''}` }, shown,
      mark ? h('sup', null, String(mark)) : null),
    h('div', { class: 'label' }, labelText),
    sub ? h('div', { class: 'sub' }, sub) : null,
    def && !mark && def !== sub ? h('div', { class: 'sub' }, def) : null);
}

/** The numbered notes that sit under a block of figures. */
export function notes(items, start = 1) {
  const live = items.filter(Boolean);
  if (!live.length) return null;
  return h('ol', { class: 'notes' }, live.map((text, i) => h('li', null, h('span', { class: 'marker' }, `${start + i}`), text)));
}

/** A block of figures over the notes that qualify them. `start` keeps the numbering running down a page. */
export function figures(children, noteItems, start = 1, cols = 4) {
  return h('div', { class: 'figures' }, h('div', { class: `grid g${cols}` }, children), notes(noteItems ?? [], start));
}

export function field(labelText, input, hint) {
  return h('div', { class: 'field' }, h('label', null, labelText), input, hint ? h('div', { class: 'hint' }, hint) : null);
}

export function toast(msg, error = false) {
  const t = h('div', { class: `toast ${error ? 'bad' : ''}`, role: error ? 'alert' : 'status' }, msg);
  document.getElementById('toasts').append(t);
  enter(t, 'toast');
  setTimeout(() => leave(t), error ? 7000 : 3500);
}

export function modal(title, body, actions = []) {
  const close = () => { leave(bg.firstChild, () => bg.remove()); };
  const bg = h('div', { class: 'scrim', onclick: (e) => { if (e.target === bg) close(); } },
    h('div', { class: 'modal', role: 'dialog', 'aria-label': title }, h('h2', null, title), body,
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Close'), actions.map((a) => h('button', { class: `btn ${a.kind ?? 'primary'}`, onclick: async (e) => { e.target.disabled = true; try { const r = await a.run(close); if (r !== false) close(); } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; } } }, a.label)))));
  document.body.append(bg);
  enter(bg.firstChild, 'modal');
  const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
  document.addEventListener('keydown', onKey);
  bg.querySelector('input,select,textarea')?.focus();
  return close;
}

/** Line chart with optional second series, plain SVG. points: [{date, a, b}] */
export function lineChart(points, { aLabel, bLabel, fmt = (v) => v, w = 720, hgt = 220 } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (n, a = {}) => { const e = document.createElementNS(NS, n); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  const svg = mk('svg', { viewBox: `0 0 ${w} ${hgt}`, class: 'chart', width: '100%', role: 'img', 'aria-label': `${aLabel ?? 'Series'} over time` });
  if (!points.length) return h('div', { class: 'empty' }, 'No actual records in this range.');
  const pad = { l: 56, r: 12, t: 12, b: 24 };
  const max = Math.max(1, ...points.flatMap((p) => [p.a ?? 0, p.b ?? 0]));
  const x = (i) => pad.l + (points.length === 1 ? (w - pad.l - pad.r) / 2 : (i / (points.length - 1)) * (w - pad.l - pad.r));
  const y = (v) => pad.t + (1 - v / max) * (hgt - pad.t - pad.b);
  for (let g = 0; g <= 4; g++) {
    const v = (max / 4) * g;
    svg.append(mk('line', { x1: pad.l, x2: w - pad.r, y1: y(v), y2: y(v), stroke: 'var(--rule)' }));
    const t = mk('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end', fill: 'var(--ink-3)', 'font-size': '11' }); t.textContent = fmt(v); svg.append(t);
  }
  const line = (key, color, dash) => {
    if (!points.some((p) => p[key] != null)) return;
    svg.append(mk('polyline', { fill: 'none', stroke: color, 'stroke-width': 1.5, 'stroke-dasharray': dash ?? '', points: points.map((p, i) => `${x(i)},${y(p[key] ?? 0)}`).join(' ') }));
    points.forEach((p, i) => { const c = mk('circle', { cx: x(i), cy: y(p[key] ?? 0), r: 2, fill: color }); const tt = mk('title'); tt.textContent = `${p.date}: ${fmt(p[key] ?? 0)} (${key === 'a' ? aLabel : bLabel})`; c.append(tt); svg.append(c); });
  };
  line('a', 'var(--verified)'); line('b', 'var(--attention)', '4 3');
  for (const i of [0, points.length - 1]) { const t = mk('text', { x: x(i), y: hgt - 4, 'text-anchor': i === 0 ? 'start' : 'end', fill: 'var(--ink-3)', 'font-size': '11' }); t.textContent = points[i].date; svg.append(t); }
  return h('div', null, svg, h('div', { class: 'row small muted' }, h('span', { style: 'color:var(--verified)' }, `Solid: ${aLabel}`), bLabel ? h('span', { style: 'color:var(--attention)' }, `Dashed: ${bLabel}`) : null));
}
