import { h, toast, modal, field, label, badge, ago } from './ui.js';
import { enter, moveMarker, wireDisclosure, settleRows, liftCards } from './motion.js';
import { get, post } from './api.js';
import { commandCentre } from './pages/command.js';
import { venturesPage } from './pages/ventures.js';
import { workspace } from './pages/workspace.js';
import { agentsPage } from './pages/agents.js';
import { tasksPage } from './pages/tasks.js';
import { approvalsPage } from './pages/approvals.js';
import { intelligencePage } from './pages/intelligence.js';
import { settingsPage, activityPage } from './pages/settings.js';
import { portfolioPage } from './pages/portfolio.js';

const state = { me: null, meta: null, pending: 0, timer: null };
const root = document.getElementById('app');

const NAV = [['/', 'Command Centre'], ['/portfolio', 'Portfolio'], ['/ventures', 'Ventures'], ['/agents', 'Agent Control Room'], ['/tasks', 'Tasks'], ['/approvals', 'Approvals'], ['/intelligence', 'Intelligence'], ['/activity', 'Activity log'], ['/settings', 'Integrations and settings']];

function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const parts = hash.split('?')[0].split('/').filter(Boolean);
  if (!parts.length) return ['/', commandCentre, {}];
  if (parts[0] === 'v') return ['/ventures', workspace, { id: parts[1], tab: parts[2] ?? 'overview' }];
  const map = { portfolio: portfolioPage, ventures: venturesPage, agents: agentsPage, tasks: tasksPage, approvals: approvalsPage, intelligence: intelligencePage, settings: settingsPage, activity: activityPage };
  const q = Object.fromEntries(new URLSearchParams(hash.split('?')[1] ?? ''));
  return map[parts[0]] ? ['/' + parts[0], map[parts[0]], q] : ['/', commandCentre, {}];
}

async function loginView() {
  root.replaceChildren();
  const input = h('input', { type: 'password', placeholder: 'vos_...', autocomplete: 'off', 'aria-label': 'Access token' });
  const err = h('div', { class: 'small warn-text', style: 'min-height:18px' });
  const go = async () => { try { await post('/auth/login', { token: input.value.trim() }); start(); } catch (e) { err.textContent = e.status === 429 ? 'Too many attempts. Wait a minute.' : 'That token was not recognised.'; } };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  const panel = h('div', { class: 'login-panel' },
    h('h1', null, 'Venture OS'),
    h('p', { class: 'note' }, 'An operating layer for a portfolio of software businesses. Every figure here states where it came from, and says so when it cannot.'),
    h('div', { class: 'login-form' }, field('Access token', input), err, h('button', { class: 'btn primary', onclick: go }, 'Sign in')),
    h('p', { class: 'note login-hint' }, 'The founder token is printed once, the first time the server starts. Set VENTURE_OS_FOUNDER_TOKEN to choose your own.'));
  root.append(h('div', { class: 'login' }, panel));
  enter(panel, 'page');
  input.focus();
}

async function refreshBadge() {
  if (state.me?.role === 'founder') {
    try { const a = await get('/approvals?status=pending', { quiet: true }); state.pending = a.length; const el = document.getElementById('nav-count'); if (el) { el.textContent = a.length; el.style.display = a.length ? '' : 'none'; } } catch { /* ignore */ }
  }
  try {
    const n = await get('/notifications', { quiet: true });
    state.notifications = n;
    const el = document.getElementById('bell-count');
    if (el) { el.textContent = n.unread > 99 ? '99+' : String(n.unread); el.style.display = n.unread ? '' : 'none'; }
  } catch { /* ignore */ }
}

function notificationsPanel() {
  const n = state.notifications ?? { notifications: [], unread: 0, note: '' };
  const body = h('div', { class: 'stack' },
    h('p', { class: 'note' }, n.note),
    n.notifications.length
      ? h('div', { class: 'stack' }, n.notifications.map((x) => h('div', { class: 'tile' + (x.is_read ? ' muted' : '') },
        h('div', { class: 'row', style: 'justify-content:space-between;gap:8px' }, badge(x.kind === 'task_failed' ? 'warn' : '', label(x.kind)), h('span', { class: 'muted small' }, ago(x.created_at))),
        h('div', null, x.message),
        h('div', { class: 'small muted' }, x.venture_name ?? 'Portfolio'))))
      : h('div', { class: 'empty' }, 'Nothing here.'));
  modal('Notifications', body, n.unread ? [{ label: 'Mark all read', run: async () => { await post('/notifications/read', {}); await refreshBadge(); } }] : []);
}

async function render() {
  const [active, page, params] = route();
  const content = document.getElementById('content');
  if (!content) return;
  let current = null;
  document.querySelectorAll('.nav a').forEach((a) => {
    const on = a.dataset.path === active;
    a.classList.toggle('active', on);
    if (on) current = a;
  });
  moveMarker(document.getElementById('nav-marker'), current);
  document.getElementById('side').classList.remove('open');
  // No spinner on a local database. A held frame reads calmer than a flash of "Loading".
  try { const node = await page(params, state); content.replaceChildren(node); } catch (e) {
    if (e.status === 401) return loginView();
    content.replaceChildren(h('div', { class: 'page stack' }, h('div', { class: 'card' }, h('h2', null, e.status === 404 ? 'Not found' : 'Something went wrong'), h('p', { class: 'note' }, e.message), h('button', { class: 'btn', onclick: render }, 'Try again'))));
  }
  enter(content.firstChild, 'page');
  liftCards(content);
  wireDisclosure(content);
  settleRows(content);
  refreshBadge();
}

function searchBox() {
  const input = h('input', { type: 'search', placeholder: 'Search ventures, tasks, agents, documents, customers', 'aria-label': 'Global search' });
  const box = h('div', { class: 'results', hidden: true });
  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (input.value.trim().length < 2) { box.hidden = true; return; }
      const rs = await get('/search?q=' + encodeURIComponent(input.value.trim()), { quiet: true }).catch(() => []);
      box.replaceChildren(...(rs.length ? rs.map((r) => h('a', { href: r.type === 'venture' ? `#/v/${r.id}` : r.type === 'task' ? `#/tasks?open=${r.id}` : r.type === 'agent' ? '#/agents' : `#/v/${r.venture_id}/${r.type === 'document' ? 'documents' : 'customers'}`, onclick: () => { box.hidden = true; input.value = ''; } }, h('span', { class: 'muted small', style: 'width:64px' }, label(r.type)), r.label)) : [h('div', { class: 'empty' }, 'No matches')]));
      box.hidden = false;
    }, 200);
  });
  document.addEventListener('click', (e) => { if (!box.contains(e.target) && e.target !== input) box.hidden = true; });
  return h('div', { class: 'search' }, input, box);
}

async function quickCommand() {
  const ventures = await get('/ventures');
  const sel = h('select', null, ventures.filter((v) => v.status !== 'archived').map((v) => h('option', { value: v.id }, v.name)));
  const text = h('textarea', { placeholder: 'Describe what needs to happen. This becomes a task assigned to you, visible in the venture workspace.' });
  const prio = h('select', null, [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: n === 3 }, `Priority ${n}${n === 1 ? ' (highest)' : ''}`)));
  modal('Quick command', h('div', null, field('Venture', sel), field('Instruction', text, 'This becomes a task assigned to you. Agents act only on tasks that name a tool and pass policy.'), field('Priority', prio)), [{ label: 'Create task', run: async () => {
    if (!text.value.trim()) throw new Error('Write an instruction first');
    const t = await post('/tasks', { venture_id: sel.value, title: text.value.trim().slice(0, 120), description: text.value.trim(), priority: Number(prio.value), assigned_user_id: state.me.id });
    toast('Task created'); location.hash = `#/tasks?open=${t.id}`;
  } }]);
}

function shell() {
  root.replaceChildren(h('div', { class: 'shell' },
    h('aside', { class: 'side', id: 'side' }, h('div', { class: 'brand' }, 'Venture ', h('span', null, 'OS')),
      h('nav', { class: 'nav' }, h('span', { class: 'nav-marker', id: 'nav-marker', style: 'opacity:0' }),
        NAV.map(([p, l]) => h('a', { href: '#' + p, 'data-path': p }, l, p === '/approvals' ? h('span', { class: 'count', id: 'nav-count', style: 'display:none' }, '0') : null))),
      h('div', { class: 'foot' }, h('div', null, state.me.name, ' (', state.me.role, ')'), h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await post('/auth/logout'); state.me = null; loginView(); } }, 'Sign out'))),
    h('div', { class: 'main' },
      h('div', { class: 'top' }, h('button', { class: 'btn sidebtn', 'aria-label': 'Menu', onclick: () => document.getElementById('side').classList.toggle('open') }, 'Menu'), searchBox(),
        h('div', { style: 'flex:1' }),
        state.me.role === 'founder' ? h('button', { class: 'btn', onclick: () => quickCommand().catch(() => {}) }, 'Command', h('span', { class: 'muted small wide-only' }, 'Ctrl K')) : null,
        h('button', { class: 'btn', 'aria-label': 'Alerts', onclick: () => notificationsPanel() }, 'Alerts', h('span', { class: 'count', id: 'bell-count', style: 'display:none;margin-left:6px' }, '0')),
        h('button', { class: 'btn', onclick: () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem('vos-theme', t); } catch { /* ignore */ } }, 'aria-label': 'Switch between light and dark' }, h('span', { class: 'wide-only' }, 'Light / dark'), h('span', { class: 'narrow-only' }, 'Theme'))),
      h('div', { id: 'content' }))));
}

async function start() {
  try { const me = await get('/me', { quiet: true }); state.me = me.user; state.meta = me; } catch { return loginView(); }
  shell();
  render();
  clearInterval(state.timer);
  state.timer = setInterval(() => { refreshBadge(); if (document.visibilityState !== 'hidden' && ['', '#/'].includes(location.hash)) render(); }, 15000);
}

window.addEventListener('hashchange', render);
window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'k' && state.me?.role === 'founder') { e.preventDefault(); quickCommand().catch(() => {}); } });
start();
