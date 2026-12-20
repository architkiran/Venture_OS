import { h, kpi, table, badge, money, label, ago } from '../ui.js';
import { get } from '../api.js';

/*
  The portfolio as a portfolio.

  Every other page in this system answers a question about one venture. This
  one exists because the studio's actual job is comparative: given eight
  businesses and one founder, which of them gets the next month. Putting them
  on one row each, measured the same way, is what makes that a decision rather
  than a feeling.

  Nothing here ranks the ventures or recommends anything. It shows what is
  recorded and how old the last decision is, and leaves the call to a person.
*/

const DECISION_TONE = { advance: 'ok', scale: 'ok', revise: 'warn', hold: 'muted', pause: 'warn', stop: 'bad' };

export async function portfolioPage() {
  const [ventures, capital] = await Promise.all([get('/ventures'), get('/portfolio/capital').catch(() => [])]);
  const live = ventures.filter((v) => v.status !== 'archived');
  const gates = await Promise.all(live.map((v) => get(`/ventures/${v.id}/gate`).catch(() => null)));

  const byId = Object.fromEntries(capital.map((c) => [c.venture_id, c]));
  const rows = live.map((v, i) => {
    const g = gates[i];
    const c = byId[v.id];
    const last = g?.last_decision ?? null;
    const days = last ? Math.floor((Date.now() - new Date(last.decided_at).getTime()) / 864e5) : null;
    return {
      v,
      gate: g,
      capital: c,
      criteria_total: g?.criteria.length ?? 0,
      criteria_met: g?.met_count ?? 0,
      unmet_overdue: (g?.unmet ?? []).filter((x) => x.overdue).length,
      last_decision: last,
      days_since_decision: days,
      // Ninety days is the line the data check uses, so the two agree.
      decision_stale: days == null || days >= 90,
    };
  });

  const stale = rows.filter((r) => r.decision_stale);
  const overdue = rows.filter((r) => r.unmet_overdue > 0);
  const noCriteria = rows.filter((r) => r.criteria_total === 0);
  const totalAllocated = {};
  const totalRemaining = {};
  for (const c of capital) {
    for (const [k, n] of Object.entries(c.allocated ?? {})) totalAllocated[k] = (totalAllocated[k] ?? 0) + n;
    for (const [k, n] of Object.entries(c.remaining ?? {})) totalRemaining[k] = (totalRemaining[k] ?? 0) + n;
  }
  const sum = (m) => (Object.keys(m).length ? Object.entries(m).map(([k, n]) => money(n, k)).join(' + ') : 'Not available');

  return h('div', { class: 'page stack' },
    h('div', { class: 'page-head' }, h('div', null,
      h('h1', null, 'Portfolio'),
      h('div', { class: 'muted' }, 'Every live venture on the same row. Nothing here is ranked or recommended: it is what is recorded, and how long since anyone decided anything about it.'))),

    h('div', { class: 'grid g4' },
      kpi('Live ventures', String(live.length), `${ventures.length - live.length} closed`),
      kpi('Allocated', sum(totalAllocated), 'Across allocations covering today', { na: !Object.keys(totalAllocated).length }),
      kpi('Remaining', sum(totalRemaining), 'Against decisions, not a bank balance', { na: !Object.keys(totalRemaining).length }),
      kpi('Awaiting a decision', String(stale.length), stale.length ? 'No decision recorded in 90 days' : 'Every venture has been reviewed recently')),

    h('div', { class: 'card' },
      h('header', null, h('h2', null, 'Where each venture stands')),
      live.length
        ? table([
          { title: 'Venture', render: (r) => h('a', { href: `#/v/${r.v.id}/gate` }, r.v.name) },
          { title: 'Stage', render: (r) => h('span', { class: 'nowrap' }, label(r.v.stage)) },
          { title: 'Status', render: (r) => badge(r.v.status === 'paused' ? 'warn' : 'muted', label(r.v.status)) },
          { title: 'Criteria met',
            render: (r) => (r.criteria_total
              ? h('span', { class: r.criteria_met === r.criteria_total ? '' : 'warn-text' }, `${r.criteria_met} of ${r.criteria_total}`)
              : h('span', { class: 'na-rule', title: 'Nothing is written down for this stage' }, '\u2014')) },
          { title: 'Overdue', num: true, render: (r) => (r.unmet_overdue ? h('span', { class: 'warn-text' }, String(r.unmet_overdue)) : h('span', { class: 'na-rule' }, '\u2014')) },
          { title: 'Allocated', num: true, render: (r) => (r.capital && Object.keys(r.capital.allocated).length ? Object.entries(r.capital.allocated).map(([k, n]) => money(n, k)).join(' + ') : h('span', { class: 'na-rule', title: 'No allocation covers today' }, '\u2014')) },
          { title: 'Remaining', num: true, render: (r) => (r.capital && Object.keys(r.capital.remaining).length ? h('span', { class: r.capital.overspent ? 'warn-text' : '' }, Object.entries(r.capital.remaining).map(([k, n]) => money(n, k)).join(' + ')) : h('span', { class: 'na-rule' }, '\u2014')) },
          { title: 'Months left', num: true, render: (r) => (r.capital?.months_left != null
            ? h('span', { class: r.capital.months_left < 2 ? 'warn-text' : '', title: r.capital.months_basis ?? '' }, String(r.capital.months_left))
            : h('span', { class: 'na-rule', title: 'No allocation covers today' }, '\u2014')) },
          { title: 'Last decision',
            render: (r) => (r.last_decision
              ? h('span', { class: 'nowrap' }, badge(DECISION_TONE[r.last_decision.decision] ?? 'muted', label(r.last_decision.decision)),
                h('span', { class: r.decision_stale ? 'warn-text small' : 'muted small' }, ' ', ago(r.last_decision.decided_at)))
              : h('span', { class: 'warn-text' }, 'Never')) },
        ], rows)
        : h('div', { class: 'empty' }, 'No live ventures.'),
      h('ul', { class: 'notes' },
        h('li', null, h('span', { class: 'marker' }, '1'), 'Criteria are counted for the stage each venture is in now, not across its whole history.'),
        h('li', null, h('span', { class: 'marker' }, '2'), 'Allocated and remaining are decisions about money. Nothing here is connected to a bank.'),
        h('li', null, h('span', { class: 'marker' }, '3'), 'A decision older than 90 days is marked, because a venture nobody has revisited is being continued by default rather than by choice.'))),

    (stale.length || overdue.length || noCriteria.length)
      ? h('div', { class: 'card' },
        h('header', null, h('h2', null, 'What this says to look at')),
        h('p', { class: 'note' }, 'Three plain readings of the table above. None of them is a recommendation about any venture.'),
        h('div', { class: 'grid g3' },
          h('div', null, h('div', { class: 'col-head' }, 'No decision in 90 days'),
            stale.length
              ? h('ul', { class: 'tight' }, stale.map((r) => h('li', null, h('a', { href: `#/v/${r.v.id}/gate` }, r.v.name), r.days_since_decision == null ? ' (never)' : ` (${r.days_since_decision} days)`)))
              : h('div', { class: 'note' }, 'None.')),
          h('div', null, h('div', { class: 'col-head' }, 'A criterion is past its date'),
            overdue.length
              ? h('ul', { class: 'tight' }, overdue.map((r) => h('li', null, h('a', { href: `#/v/${r.v.id}/gate` }, r.v.name), ` (${r.unmet_overdue})`)))
              : h('div', { class: 'note' }, 'None.')),
          h('div', null, h('div', { class: 'col-head' }, 'Nothing written down for this stage'),
            noCriteria.length
              ? h('ul', { class: 'tight' }, noCriteria.map((r) => h('li', null, h('a', { href: `#/v/${r.v.id}/gate` }, r.v.name))))
              : h('div', { class: 'note' }, 'None.'))))
      : null);
}
