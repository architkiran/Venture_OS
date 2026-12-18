import { h, kpi, table, badge, money, moneyMap, ago, label, lineChart } from '../ui.js';
import { get } from '../api.js';

export async function commandCentre(params) {
  const days = Number(params.days ?? sessionStorage.getItem('vos-days') ?? 30);
  const o = await get(`/portfolio/overview?days=${days}`);
  const f = o.finance;
  const cur = Object.keys(f.revenue.by_currency)[0] ?? 'USD';
  const range = h('select', { 'aria-label': 'Time range', onchange: (e) => { sessionStorage.setItem('vos-days', e.target.value); location.hash = '#/?days=' + e.target.value; } }, [7, 30, 90, 365].map((d) => h('option', { value: d, selected: d === days }, `Last ${d} days`)));
  const chartSeries = o.series.find((s) => s.currency === cur);
  const sum = (m) => moneyMap(m);
  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Portfolio Command Centre'), h('div', { class: 'muted' }, `${o.period.from} to ${o.period.to}`)), range),
    o.contains_demo_data ? h('div', { class: 'banner' }, 'This view includes demo data. Demo ventures are named "[Demo]" and their figures are generated, not real.') : null,
    h('div', { class: 'grid g4' },
      kpi('Active ventures', String(o.active_ventures), 'Excludes paused and archived', { def: 'Ventures whose status is not paused or archived.' }),
      kpi('Recognised revenue', sum(f.revenue.by_currency), 'Actual records, before refunds', { def: 'Sum of actual recurring and one-time revenue records dated in the selected period.' }),
      kpi('Operating expenses', sum(f.expenses.by_currency), 'Actual records', { def: 'Sum of actual expense records in the period.' }),
      kpi('Net operating result', sum(f.net.by_currency), 'Revenue minus refunds minus expenses. Not profit.', { def: 'Revenue minus refunds minus expenses, actual records only.' })),
    h('div', { class: 'grid g4' },
      kpi('MRR', sum(f.mrr.by_currency), 'Active subscriptions, monthly equivalent', { def: 'Monthly-equivalent value of subscriptions active at the end of the period.' }),
      kpi('Active customers', String(o.active_customers), 'Customer growth needs two periods of data', { def: 'Customers with status active, across ventures you can see.' }),
      kpi('Cash balance', 'Not connected', f.cash_balance.reason, { na: true, def: 'Shown only when a verified financial source is connected.' }),
      kpi('Awaiting your decision', String(o.approvals_pending), o.approvals_pending ? 'Open the Approvals inbox' : 'Nothing pending')),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('header', null, h('h2', null, `Revenue and expenses (${cur})`), h('span', { class: 'small muted' }, 'Daily, actual records')),
        chartSeries ? lineChart(chartSeries.points.map((p) => ({ date: p.date, a: p.revenue_cents, b: p.expenses_cents })), { aLabel: 'Revenue', bLabel: 'Expenses', fmt: (v) => money(v, cur) }) : h('div', { class: 'empty' }, 'No actual records in this range.')),
      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('header', null, h('h2', null, 'Agent tasks')), h('div', { class: 'row' }, ['running', 'queued', 'awaiting_approval', 'completed', 'failed'].map((s) => h('div', { style: 'min-width:92px' }, h('div', { class: 'kpi' }, h('div', { class: 'value', style: 'font-size:20px' }, String(o.tasks[s] ?? 0))), badge(s))))),
        h('div', { class: 'card' }, h('header', null, h('h2', null, 'Alerts')),
          o.alerts.risks.length + o.alerts.failed_tasks.length === 0 ? h('div', { class: 'muted' }, 'No high or critical risks and no failed tasks.') :
            h('div', { class: 'stack' }, o.alerts.failed_tasks.map((t) => h('div', null, badge('failed'), ' ', h('a', { href: `#/tasks?open=${t.id}` }, t.title), h('div', { class: 'small muted' }, t.error ?? ''))), o.alerts.risks.map((r) => h('div', null, badge(r.severity), ' ', h('a', { href: `#/v/${r.venture_id}/strategy` }, r.title))))),
        h('div', { class: 'card' }, h('header', null, h('h2', null, 'Upcoming')),
          o.upcoming.length ? h('div', { class: 'stack' }, o.upcoming.map((u) => h('div', { class: 'row', style: 'justify-content:space-between' }, h('span', null, u.label), h('span', { class: 'muted small' }, u.date.slice(0, 10))))) : h('div', { class: 'muted' }, 'No due dates or renewals in the next 30 days.')))),
    h('div', { class: 'card' }, h('header', null, h('h2', null, 'Venture comparison'), h('span', { class: 'small muted' }, 'Trend compares with the previous period of equal length')),
      table([
        { title: 'Venture', render: (v) => h('a', { href: `#/v/${v.id}` }, v.name) },
        { title: 'Stage', render: (v) => label(v.stage) },
        { title: 'Status', render: (v) => badge(v.status) },
        { title: 'Revenue', num: true, render: (v) => v.revenue ? money(v.revenue.value_cents, v.revenue.currency) : 'No access' },
        { title: 'Trend', num: true, render: (v) => v.revenue?.trend_pct == null ? h('span', { class: 'muted', title: 'Needs revenue in the prior period' }, 'n/a') : `${v.revenue.trend_pct > 0 ? '+' : ''}${v.revenue.trend_pct}%` },
        { title: 'Customers', num: true, render: (v) => v.customers ? `${v.customers.active} (+${v.customers.added_in_period})` : 'No access' },
        { title: 'Churn', num: true, render: (v) => v.churn_pct == null ? h('span', { class: 'muted' }, 'n/a') : v.churn_pct + '%' },
        { title: 'Op. cost', num: true, render: (v) => v.operating_cost ? money(v.operating_cost.value_cents, v.operating_cost.currency) : 'No access' },
        { title: 'Pipeline', num: true, render: (v) => !v.pipeline ? h('span', { class: 'muted' }, 'No access') : !v.pipeline.open_deals ? h('span', { class: 'muted' }, '\u2014') : h('span', { title: v.pipeline.note }, `${money(v.pipeline.value_cents, v.pipeline.currency)} (${v.pipeline.open_deals})`) },
        { title: 'Unanswered', num: true, render: (v) => !v.support ? h('span', { class: 'muted' }, 'No access') : v.support.awaiting_first_reply ? h('span', { class: 'warn-text', title: 'Tickets nobody has replied to' }, String(v.support.awaiting_first_reply)) : h('span', { class: 'muted' }, '\u2014') },
        { title: 'Key risk', render: (v) => v.key_risk ?? h('span', { class: 'muted' }, 'None registered') },
        { title: 'Last update', render: (v) => ago(v.last_update) },
        { title: 'Next action', render: (v) => v.next_action ?? h('span', { class: 'muted' }, 'None') },
      ], o.ventures, { empty: 'No ventures yet. Create one from the Ventures page.' })));
}
