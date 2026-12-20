# Venture OS

An operating layer for a portfolio of software businesses. One founder oversees many ventures from a single command centre. Agents prepare and execute bounded work. The founder approves anything consequential. Every action is logged.

This is the first narrow release (MVP) from the master prompt. It is a working application, not a mockup. Where a feature is not built, the UI says "planned".

## What works today

- Multiple ventures, each with its own workspace, members and data. Access is enforced on the server.
- Portfolio Command Centre with per-currency finance totals, task counts, alerts, upcoming dates and a venture comparison table.
- Intake from a plain idea. Blank answers become explicit unknowns and tasks. Nothing is guessed.
- Agents with a scope, a tool allow-list, an autonomy level (0 to 4), pause, resume and retire.
- Autonomy policies, which are the only thing that makes level 3 differ from level 2. A policy lets one agent run one tool unattended inside explicit limits: runs per day, most per action, most per month, and approved values for named inputs. High-impact actions can never be covered, every policy expires within a year, and every use is counted and audited. An agent at level 3 with no policy in force behaves exactly as level 2, and the Agent Control Room says so.
- Task engine with a strict lifecycle, dependencies, retries, timeouts, idempotency keys, delegation depth and fan-out caps, per-agent concurrency and rate limits, and budget checks.
- Approvals inbox with approve, reject and request changes. Decisions record who and when. An approved task runs the exact payload that was shown.
- Append-only, hash-chained audit log with secret redaction and a verify endpoint.
- Finance: manual entry, all-or-nothing CSV import, MRR and ARR, gross margin, CAC, churn, per-currency totals and explicit exchange rates. Cash, runway and LTV are shown as unavailable, with the reason.
- Weekly venture review and portfolio briefing generated from stored records only.
- Evidence register that separates primary evidence, secondary sources, vendor claims, assumptions and hypotheses.
- Product and engineering: products, requirements that cite the evidence behind them, a now/next/later roadmap, releases and deployments. A roadmap item cannot start building until every requirement it links is accepted, and cannot be marked shipped except against a release.
- Sales pipeline: contacts with a recorded basis for contacting them, deals through five stages, win rate and lost reasons. A won deal never writes revenue.
- Support: tickets with a message thread, a status lifecycle, and measured first-response and resolution medians. Agent replies stay drafts until a person says they sent them.
- Operations workflows: a named checklist whose steps become real, ordered tasks when it runs. A step is owned by an agent with a tool it already holds, or by a person. A weekly or monthly workflow can start itself on the tick, but only when you turn that on, and only while the server is up.
- Marketing: campaigns with a budget, a channel and recorded results. Spend is the marketing expenses you tag to the campaign in Finance, never the untagged rest. Attribution is only the campaign someone wrote on a contact, so cost per contact and cost per won deal are computed from records or reported as unavailable with the reason.
- Alerts: a panel listing every approval requested and every task that failed, with read state kept per person.
- Incidents, with a timeline, measured time to mitigate and resolve, and a rule that a sev1 or sev2 cannot be closed without a root cause. Recording that none was established counts; closing in silence does not.
- Knowledge sources, so a claim can name where it came from. A vendor document cannot be rated highly credible, an interview is not a link, and evidence citing nothing is listed.
- File storage: uploads attached to a venture or a document, checksummed, stored under their row id rather than the name they arrived with. Anything that is not an image, a PDF or plain text is served as a download, so nothing uploaded can run on this origin.
- A Growth Director, the fifth portfolio agent, comparing acquisition channels and cost per won deal across ventures, within one currency at a time.
- Operations: automatic backups every 24 hours, retention periods you set per record type, a CSRF token on cookie-authenticated writes, a founder-only metrics endpoint, and one structured JSON log line per request.
- Stage gates. Each stage carries criteria written down before it is attempted, counted from stored records rather than asserted: paying customers, MRR, won deals, customer interviews, releases shipped. A measurable criterion cannot be ticked by hand. Where nothing stored can settle it, a named person records met or not met and what they saw. A venture can still advance with criteria unmet, but the decision has to acknowledge them in writing and the evidence is frozen as it stood at the time. A stage is no longer a field you can set; it is the result of a recorded decision, and the build engine's own stage moves leave the same record.
- Portfolio reviews: scale, hold, pause or close, with the reason. Pausing and closing take effect at once and closing cancels work in flight.
- Capital allocation per venture: an amount for a period, what has been spent inside it, what remains, the monthly rate, and how long it lasts. Bounded by whichever comes first, the money or the end date. Labelled as allocated capital throughout, never as cash, because nothing here is connected to a bank.
- A Portfolio page putting every live venture on one row: stage, criteria met, criteria past their date, allocated, remaining, months left, and how long since anyone decided anything. Nothing on it is ranked or recommended.
- Tools and subscriptions, recorded per venture, which is what lets the portfolio answer which suppliers are bought more than once. Suppliers are matched by name across ventures, usage-priced and free tools carry no monthly figure and stay out of the totals, and the answer reports recorded spend as exposure rather than claiming a saving, because what a single contract would cost is not in this system.
- Data checks: twenty-three reconciliation checks that look for contradictions and stale states across every record, such as money in a currency with no exchange rate, a customer who churned before they started, an active subscription with no payment in 45 days, a must-have requirement citing no evidence, or an agent at level 3 with no policy in force. Each one says what it means and what to do, changes nothing, and reports itself as passed when it finds nothing, so silence always means it ran.
- Export: a JSON copy of everything you can see, including the venture history and whether the audit chain verified at the time, plus CSV for revenue and expenses. No password hash, session token or credential value is included.
- Demo data removal: one founder action that deletes every demo venture and row, counted per table beforehand, leaving your own records untouched. The audit log keeps its record of the demo data, because removing entries would break the hash chain.
- Objectives and key results, experiments (a result needs a measured value), risks, documents.
- Portfolio Intelligence: nine fixed questions answered from stored data, each saying what is missing, and each naming how many records it compared. The ninth is which ventures are overdue a decision, which counts days and deliberately says nothing about whether any of them is working. The attention ranking counts unanswered tickets, deals closing soon and stuck workflow runs alongside approvals, failed tasks and risks, and shows every term of the score.
- AI Company adapter with a local mock and a generic HTTP adapter. See `docs/AI_COMPANY_INTEGRATION.md`.
- Light and dark themes, responsive layout, global search, quick command (Ctrl+K). The interface is built on three steps of elevation; motion answers an action and is disabled entirely under `prefers-reduced-motion`.

## What is not built

These are labelled "planned" in the UI or return a clear "unavailable" error.

- Sending or receiving any message. There is no inbox and no email delivery. `outreach.send_email` is gated by approval and then fails with "No email was sent." Tickets are typed in by hand or created by an agent.
- Product analytics. There is no connected product emitting events, so an analytics section would be a shell.
- Payment and accounting connectors.
- A language model planner. Built-in tools are deterministic and cost nothing, so model cost reads zero. The usage and budget plumbing exists and is enforced when something records usage.
- Notification delivery outside the app, off-box backups, and encryption at rest. Backups are written to the same machine; `docs/DEPLOYMENT.md` says to encrypt the volume instead, because that covers the database, the files and the backups together.
- Free-form questions in Portfolio Intelligence.

Agents do not run in the background on their own. A 2 second tick inside the server runs queued tool tasks and starts any workflow you set to start itself, while the server is up.

## Run it

Requires Node 22.13 or newer. No build step. SQLite is built into Node.

```sh
npm install
npm run seed     # optional: three clearly marked [Demo] ventures
npm start        # http://127.0.0.1:4600
```

On first start the founder token is printed once. Only its hash is stored. To choose your own, set `VENTURE_OS_FOUNDER_TOKEN` before the first start. Sign in at `/` with the token. The seed also prints a token for a demo collaborator who can only see one venture with a marketing role.

Environment variables: `PORT` (default 4600, chosen to stay out of the way of whatever else you run on 3000; if it is taken the server says so and tells you what to run instead), `HOST` (default 127.0.0.1), `VENTURE_OS_DB` (default `venture-os.db`), `VENTURE_OS_FOUNDER_TOKEN`, `VENTURE_OS_FOUNDER_EMAIL`, `NODE_ENV=production` (adds the Secure cookie flag; put it behind HTTPS).

```sh
npm test         # 140 behaviour tests against the real HTTP API
npm run smoke    # drives every page in a real browser, desktop and phone
```

`npm test` needs nothing but Node. `npm run smoke` loads all nine top-level
pages and all eighteen workspace tabs at two viewport sizes, signs in for real,
and fails on a page error, a console error, a blank page, an `[object Object]`
on screen, anything overflowing the viewport, or motion that ignores
`prefers-reduced-motion`. It drives whatever Chrome is already installed rather
than downloading one; set `CHROME` if it is somewhere unusual.

## Deploying it

`docs/DEPLOYMENT.md` covers Docker, systemd, TLS, what to back up and what to encrypt. In short:

```sh
printf 'VENTURE_OS_FOUNDER_TOKEN=%s\n' "$(openssl rand -base64 32 | tr -d '=+/' | cut -c1-40)" > .env
docker compose up -d --build
```

## Where to read next

- `docs/ARCHITECTURE.md` for modules, the data model, the autonomy policy, the security model and the interface design rules.
- `docs/AI_COMPANY_INTEGRATION.md` for the integration boundary.
- `docs/DEPLOYMENT.md` for running it on a server.
