import { h, kpi, figures, table, badge, money, moneyMap, ago, label, lineChart, EM_RULE } from '../ui.js';
import { get } from '../api.js';

const dash = (text) => h('span', { class: 'na-rule', title: text }, EM_RULE);

export async function commandCentre(params) {
  const days = Number(params.days ?? sessionStorage.getItem('vos-days') ?? 30);
  const [o, due] = await Promise.all([
    get(`/portfolio/overview?days=${days}`),
    get('/intelligence/decisions_due').catch(() => null),
  ]);
  const f = o.finance;
  const cur = Object.keys(f.revenue.by_currency)[0] ?? 'USD';
  const range = h('select', { 'aria-label': 'Time range', onchange: (e) => { sessionStorage.setItem('vos-days', e.target.value); location.hash = '#/?days=' + e.target.value; } }, [7, 30, 90, 365].map((d) => h('option', { value: d, selected: d === days }, `Last ${d} days`)));
  const chartSeries = o.series.find((s) => s.currency === cur);
  const sum = (m) => moneyMap(m);

  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' },
      h('div', null, h('h1', null, 'Portfolio'), h('div', { class: 'note' }, `${o.period.from} to ${o.period.to}, across ${o.active_ventures} active venture${o.active_ventures === 1 ? '' : 's'}.`)),
      range),

    o.contains_demo_data ? h('div', { class: 'banner warn' }, 'These figures include demo data. Demo ventures are named "[Demo]" and their numbers are generated.') : null,

    // The figures, with their definitions printed beneath rather than hidden behind a tooltip.
    figures([
      kpi('Revenue', sum(f.revenue.by_currency), null, { mark: 1 }),
      kpi('Operating expenses', sum(f.expenses.by_currency), null, { mark: 2 }),
      kpi('Net operating result', sum(f.net.by_currency), null, { mark: 3 }),
      kpi('Monthly recurring revenue', sum(f.mrr.by_currency), null, { mark: 4 }),
    ], [
      'Revenue: actual recurring and one-time records dated inside the period. Estimates and forecasts are excluded.',
      'Operating expenses: actual expense records in the period, in the currency they were recorded in.',
      'Net operating result: revenue minus refunds minus expenses. It is not profit, and it carries no tax, depreciation or accrual.',
      'Monthly recurring revenue: subscriptions active at the end of the period, with annual plans divided by twelve.',
    ]),

    figures([
      kpi('Active customers', String(o.active_customers), null, { mark: 5, small: true }),
      kpi('Cash balance', 'Not available', null, { na: true, small: true, mark: 6 }),
      kpi('Awaiting your decision', String(o.approvals_pending), o.approvals_pending ? h('a', { href: '#/approvals' }, 'Open the approvals inbox') : 'Nothing is waiting on you.', { small: true }),
      kpi('Open tasks', String((o.tasks.running ?? 0) + (o.tasks.queued ?? 0) + (o.tasks.awaiting_approval ?? 0)),
        `${o.tasks.running ?? 0} running, ${o.tasks.failed ?? 0} failed`, { small: true }),
      kpi('Ventures needing a decision', due ? String(due.evidence.length) : 'Not available',
        due
          ? (due.evidence.length
            ? h('a', { href: '#/portfolio' }, 'Open the portfolio view')
            : 'Every venture has been looked at recently.')
          : 'The portfolio question could not be read.',
        { small: true, na: !due, mark: 7 }),
    ], [
      'Active customers: customers marked active across the ventures you can see. Growth needs two periods of records, so it is not shown for a single one.',
      `Cash balance: ${f.cash_balance.reason} It appears once a verified financial account is connected, and not before.`,
      null, null,
      'Ventures needing a decision: no decision recorded in 90 days, or a criterion past its date. It counts days, and says nothing about whether a venture is working.',
    ], 5, 5),

    h('div', { class: 'grid g2' },
      h('div', { class: 'card' },
        h('header', null, h('h2', null, `Revenue and expenses, ${cur}`), h('span', { class: 'small muted' }, 'Daily, actual records only')),
        chartSeries
          ? lineChart(chartSeries.points.map((p) => ({ date: p.date, a: p.revenue_cents, b: p.expenses_cents })), { aLabel: 'Revenue', bLabel: 'Expenses', fmt: (v) => money(v, cur) })
          : h('div', { class: 'empty' }, 'Nothing was recorded in this range.')),

      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('header', null, h('h2', null, 'Needs a person')),
          o.alerts.risks.length + o.alerts.failed_tasks.length === 0
            ? h('div', { class: 'empty' }, 'No failed tasks and no high or critical risks. That is not the same as nothing being wrong.')
            : h('div', { class: 'stack', style: 'gap:10px' },
              o.alerts.failed_tasks.map((t) => h('div', null, h('a', { href: `#/tasks?open=${t.id}` }, t.title), ' ', badge('failed'), h('div', { class: 'note' }, t.error ?? ''))),
              o.alerts.risks.map((r) => h('div', null, h('a', { href: `#/v/${r.venture_id}/strategy` }, r.title), ' ', badge(r.severity))))),

        h('div', { class: 'card' }, h('header', null, h('h2', null, 'Dated soon')),
          o.upcoming.length
            ? h('table', null, h('tbody', null, o.upcoming.map((u) => h('tr', null, h('td', null, u.label), h('td', { class: 'num muted small' }, u.date.slice(0, 10))))))
            : h('div', { class: 'empty' }, 'Nothing due in the next thirty days.')))),

    h('div', { class: 'card' },
      h('header', null, h('h2', null, 'Ventures'), h('span', { class: 'small muted' }, 'Trend compares with the previous period of equal length')),
      table([
        { title: 'Venture', render: (v) => h('a', { href: `#/v/${v.id}` }, v.name) },
        { title: 'Stage', render: (v) => h('span', { class: 'small' }, label(v.stage)) },
        { title: 'Status', render: (v) => badge(v.status) },
        { title: 'Revenue', num: true, render: (v) => v.revenue ? money(v.revenue.value_cents, v.revenue.currency) : dash('Your role does not include this venture\u2019s finances') },
        { title: 'Trend', num: true, render: (v) => v.revenue?.trend_pct == null ? dash('Needs revenue in the prior period') : `${v.revenue.trend_pct > 0 ? '+' : ''}${v.revenue.trend_pct}%` },
        { title: 'Customers', num: true, render: (v) => v.customers ? `${v.customers.active} (+${v.customers.added_in_period})` : dash('No access') },
        { title: 'Churn', num: true, render: (v) => v.churn_pct == null ? dash('Needs a starting customer base') : v.churn_pct + '%' },
        { title: 'Cost', num: true, render: (v) => v.operating_cost ? money(v.operating_cost.value_cents, v.operating_cost.currency) : dash('No access') },
        { title: 'Pipeline', num: true, render: (v) => !v.pipeline ? dash('No access') : !v.pipeline.open_deals ? dash('No open deals') : h('span', { title: v.pipeline.note }, money(v.pipeline.value_cents, v.pipeline.currency)) },
        { title: 'Unanswered', num: true, render: (v) => !v.support ? dash('No access') : v.support.awaiting_first_reply ? h('span', { class: 'warn-text', title: 'Tickets nobody has replied to' }, String(v.support.awaiting_first_reply)) : dash('All answered') },
        { title: 'Largest open risk', render: (v) => v.key_risk ?? dash('None registered') },
        { title: 'Last change', num: true, render: (v) => h('span', { class: 'small muted' }, ago(v.last_update)) },
        { title: 'Next', render: (v) => v.next_action ?? dash('Nothing queued') },
      ], o.ventures, { empty: 'No ventures yet. Start one from the Ventures page.' })));
}
