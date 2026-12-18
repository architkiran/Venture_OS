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
export const label = (s) => String(s ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const TONE = { warn: 'warn', bad: 'bad', info: 'info', completed: 'ok', approved: 'ok', operating: 'ok', idle: 'ok', ok: 'ok', deployed: 'ok', active: 'ok', failed: 'bad', rejected: 'bad', critical: 'bad', high: 'bad', retired: 'bad', attention: 'warn', awaiting_approval: 'warn', pending: 'warn', changes_requested: 'warn', paused: 'warn', medium: 'warn', running: 'info', queued: 'info', building: 'info', testing: 'info', accepted: 'info', launch: 'info', validation: 'info', research: 'info' };
export const badge = (s, text) => h('span', { class: `badge ${TONE[s] ?? ''}` }, text ?? label(s));

export function table(cols, rows, { onRow, empty = 'Nothing here yet.' } = {}) {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'scroll' }, h('table', null,
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.num ? 'num' : '' }, c.title)))),
    h('tbody', null, rows.map((r) => h('tr', { class: onRow ? 'click' : '', onclick: onRow ? () => onRow(r) : null }, cols.map((c) => h('td', { class: c.num ? 'num' : '' }, c.render ? c.render(r) : r[c.key] ?? '')))))));
}

export function kpi(labelText, value, sub, { def, na } = {}) {
  return h('div', { class: `card kpi ${na ? 'na' : ''}` },
    h('div', { class: 'label' }, def ? h('span', { class: 'def', title: def }, labelText) : labelText),
    h('div', { class: 'value' }, value), sub ? h('div', { class: 'sub' }, sub) : null);
}

export function field(labelText, input, hint) {
  return h('div', { class: 'field' }, h('label', null, labelText), input, hint ? h('div', { class: 'small muted' }, hint) : null);
}

export function toast(msg, error = false) {
  const t = h('div', { class: `toast ${error ? 'error' : ''}`, role: error ? 'alert' : 'status' }, msg);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), error ? 7000 : 3500);
}

export function modal(title, body, actions = []) {
  const close = () => bg.remove();
  const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(); } },
    h('div', { class: 'modal', role: 'dialog', 'aria-label': title }, h('h2', null, title), body,
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Close'), actions.map((a) => h('button', { class: `btn ${a.kind ?? 'primary'}`, onclick: async (e) => { e.target.disabled = true; try { const r = await a.run(close); if (r !== false) close(); } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; } } }, a.label)))));
  document.body.append(bg);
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
    svg.append(mk('line', { x1: pad.l, x2: w - pad.r, y1: y(v), y2: y(v), stroke: 'var(--border)' }));
    const t = mk('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = fmt(v); svg.append(t);
  }
  const line = (key, color, dash) => {
    if (!points.some((p) => p[key] != null)) return;
    svg.append(mk('polyline', { fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-dasharray': dash ?? '', points: points.map((p, i) => `${x(i)},${y(p[key] ?? 0)}`).join(' ') }));
    points.forEach((p, i) => { const c = mk('circle', { cx: x(i), cy: y(p[key] ?? 0), r: 3, fill: color }); const tt = mk('title'); tt.textContent = `${p.date}: ${fmt(p[key] ?? 0)} (${key === 'a' ? aLabel : bLabel})`; c.append(tt); svg.append(c); });
  };
  line('a', 'var(--accent)'); line('b', 'var(--warn)', '5 4');
  for (const i of [0, points.length - 1]) { const t = mk('text', { x: x(i), y: hgt - 6, 'text-anchor': i === 0 ? 'start' : 'end' }); t.textContent = points[i].date; svg.append(t); }
  return h('div', null, svg, h('div', { class: 'row small muted' }, h('span', { style: 'color:var(--accent)' }, `Solid: ${aLabel}`), bLabel ? h('span', { style: 'color:var(--warn)' }, `Dashed: ${bLabel}`) : null));
}
