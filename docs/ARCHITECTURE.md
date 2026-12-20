# Architecture

## Stack

Node 22, Express, Zod, built-in `node:sqlite`. A static front end in plain ES modules (no framework, no build), with `motion` bundled once into `public/vendor/motion.js` for the four movements described under Interface. One process. The choice is deliberate: the smallest thing that runs end to end, with the database access and policy code in a few small modules that can move behind another store later.

## Modules (`src/`)

| Module | Owns |
| --- | --- |
| `db.js` | Schema, additive migration, re-entrant transactions, JSON helpers |
| `context.js` | Context object (db, clock, env), typed HTTP errors |
| `auth.js` | Users, sessions, token hashing, role and capability checks |
| `audit.js` | Hash-chained audit log, redaction, verification |
| `domain.js` | Task transition table, base autonomy rule, agent role presets |
| `policies.js` | Level 3 policies: matching, limits, use counters |
| `workflows.js` | Recurring checklists, runs, due-date scheduling |
| `tasks.js` | Task creation, routing through policy, transitions, cancel, retry, reassign |
| `approvals.js` | Approval decisions and their effect on tasks |
| `runtime.js` | Tick loop, blockers, timeouts, retries, crash recovery |
| `tools.js` | Typed tool registry (the only things agents can do) |
| `product.js` | Products, requirements, roadmap, releases, deployments |
| `marketing.js` | Campaigns, recorded results, attribution arithmetic |
| `sales.js` | Contacts, deals, pipeline arithmetic |
| `support.js` | Tickets, messages, agent drafts, response times |
| `finance.js` | Records, CSV import, FX, metric definitions |
| `reports.js` | Weekly review and portfolio briefing |
| `intelligence.js` | Fixed portfolio questions |
| `checks.js` | Reconciliation checks over stored records |
| `export.js` | JSON and CSV export, with CSV formula defusing |
| `demo.js` | Counting and removing demo data |
| `growth.js` | Cross-venture acquisition comparison |
| `vendors.js` | Per-venture tools and subscriptions, and the suppliers bought by more than one venture |
| `gates.js` | Stage criteria written in advance, evaluated from records, and the decisions that move a venture |
| `capital.js` | Capital allocated to a venture and what it has drawn against it |
| `incidents.js` | Incidents, timeline, measured response times |
| `knowledge.js` | Knowledge sources and evidence citations |
| `files.js` | Upload storage, checksums, safe serving |
| `ops.js` | CSRF tokens, retention, backups, metrics, access log |
| `aicompany.js` | Brief schema and the mock and HTTP adapters |
| `ventures.js` | Venture, intake and agent lifecycle |
| `routes.js`, `server.js` | HTTP surface, static files, headers |

## Stage gates and the decision to keep going

A studio's real work is not running one business. It is deciding, repeatedly
and under uncertainty, which businesses get the next month of attention and
money. Three rules shape how that is recorded.

**Criteria are written before the stage is attempted.** `createCriterion`
refuses a criterion for a stage the venture has already left, because a target
invented after the result is not a target, and a studio that moves its own
goalposts learns nothing from eight ventures.

**Whether a criterion is met is read, not asserted.** Each measure in
`MEASURES` counts stored records: paying customers, active subscriptions, MRR,
revenue, won deals, customer interviews, shipped releases. A measurable
criterion cannot be marked met by hand, and the attempt is refused with the
reason. Where nothing stored can settle it, the criterion is a `judgement`, and
a named person records met or not met with at least a sentence saying what they
saw. The spec's instruction is blunt about this, and the code holds the line:
an idea is not validated because an agent likes it.

**A venture can advance with criteria unmet, but not quietly.** Sometimes the
target was wrong and the business is fine. `decide` refuses the advance until
`acknowledge_unmet` is set, records which criteria were unmet, and keeps the
evidence as it stood at the moment of the decision rather than as the numbers
later became. A stage is no longer a field: `PATCH /ventures/:id` refuses a
`stage` key and says where the decision goes instead. The AI Company engine
moves stages too, and those go through `advanceFromSystem`, which writes the
same record attributed to the system with the job as its evidence.

A `stage_gate` decision can advance, revise, hold or stop. A
`portfolio_review` can scale, hold, pause or stop. Pausing and stopping take
effect immediately, and stopping cancels work in flight.

## Capital

`allocations` records money put behind a venture for a period. This is
deliberately not a cash balance: the finance module refuses to show cash
because nothing here is connected to a bank, and that refusal is right. What a
studio can know without a bank feed is what it decided to spend and what has
been spent against that decision, and both are records this system holds.

Spend is counted only inside an allocation's own period and only in its own
currency, because an expense in another currency is not covered by it and
converting here would quietly invent a rate. Expenses falling outside every
allocation are reported separately as money nobody budgeted.

How long an allocation lasts is bounded by two things, and the nearer one
wins: running out of money at the recorded rate, or reaching the date it was
granted to. `months_limited_by` says which, because dividing remaining by burn
alone reported sixty-five months against an allocation that expired in two.

## Autonomy policy

Every tool has an impact class. `decide(level, impact)` in `domain.js` returns `allow`, `approve` or `deny`.

| Impact | L0 | L1 | L2+ |
| --- | --- | --- | --- |
| read | allow | allow | allow |
| draft | deny | allow | allow |
| internal_write | deny | approve | allow |
| external | deny | approve | approve |
| high | deny | approve | approve |

Level 3 adds nothing to that table. It is handled after it: when the verdict is `approve`, `route()` looks for an
active policy covering this agent, this tool, this venture and this exact input. A match turns the verdict into
`allow` and records the use. No match leaves the verdict alone and writes the reason onto the approval, so the
founder sees which limit sent it back. An agent at level 3 with no policy in force therefore behaves exactly as
level 2, which is what the Agent Control Room reports.

A policy carries: runs per day, an optional cap per action, an optional cap per calendar month, optional approved
values for named input fields, a start date and a required expiry. Three rules keep it from becoming autonomy
creep. A high-impact tool can never be covered. A policy may run for at most 365 days, so renewing it is a
deliberate act. Every use is written to `policy_uses` and to the audit log as `policy.applied`.

A tool that commits money declares `amountOf(input)`. Nothing guesses at a field name, and a tool with no amount
can never satisfy an amount cap. Nothing raises a level except a founder request, and each change is audited. Reassigning a task re-runs policy against the new agent, so approval cannot be inherited. A task that names a tool also needs an agent whose allow-list contains that tool.

Tools never take a venture id as input. They act on the venture of the task, so an agent cannot write outside its scope by choosing a different id.

## Task lifecycle

`created, planned, awaiting_approval, queued, running, completed, failed, cancelled`. The legal transitions are one table in `domain.js` and every move goes through `transition()`, which writes the task log and the audit event. `failed` can return to `queued` for an automatic or manual retry. Tool errors marked non-retryable (unavailable integrations, invalid input) fail at once.

## Data model

Venture-owned tables carry `venture_id`. Portfolio scope uses a NULL venture on agents, tasks, risks, reports and approvals, and is founder-only.

- Identity: `users`, `sessions`, `venture_members`
- Portfolio: `ventures` (stage, status, intake answers, unknowns, budgets, demo flag), `objectives`, `key_results`, `experiments`, `evidence`, `risks`, `documents`, `reports`
- Product: `products`, `requirements` (optional `evidence_id`), `roadmap_items`, `roadmap_requirements`, `releases`, `deployments`
- Go to market: `campaigns`, `campaign_results`, `contacts` (with `consent_basis` and `campaign_id`), `deals`, `deal_events`, `tickets`, `ticket_messages` (`is_draft`, `sent_by_hand_at`)
- Agents and work: `agents`, `tasks`, `task_dependencies`, `task_logs`, `tool_calls`, `model_usage`, `approvals`, `ai_company_jobs`
- Business: `customers`, `subscriptions`, `revenue_records`, `expense_records`, `fx_rates`
- Autonomy: `policies`, `policy_uses`
- Engineering and research: `incidents`, `incident_updates`, `knowledge_sources`
- Storage and operations: `files`, `retention_policies`, `backups`
- Operations: `workflows`, `workflow_steps`, `workflow_runs`, `workflow_run_steps`
- Platform: `audit_events`, `integrations`, `notifications`, `notification_reads`

Not yet modelled from the master prompt: Campaign, Incident, KnowledgeSource, and Permission and Role as rows (roles are fixed in code).

## Schema changes

`CREATE TABLE IF NOT EXISTS` skips a table that already exists, so a column added to the schema later would
never reach a database made before it. On open, the wanted shape is derived from the schema itself in a
scratch in-memory database and the real one is brought up to it with `ALTER TABLE ADD COLUMN`. Only additive
changes apply: a new table, a new index, a new column. There is no hand-written migration list to forget.

Two limits are stated rather than hidden. A `CHECK` constraint declared on a column is not carried onto a
column added this way, so validation for those lives in Zod at the boundary as it does everywhere else. A
column that is `NOT NULL` with no default cannot be added by SQLite at all, so the open fails with a message
naming the column and telling you to export, start fresh and import, rather than breaking on a later query.

## Invariants the model enforces

These rules are what make the records mean something. Each has a test.

- A requirement is proposed when it is created, whoever created it. An agent cannot accept its own proposal.
- A roadmap item reaches in_build only when every linked requirement is accepted, and shipped only against a release already marked released. Shipping marks those requirements built.
- A deployment is live only with the URL it is live at. When the AI Company adapter reports deployed without a URL, the deployment stays pending and says so.
- Closing a deal writes a pipeline outcome, never a revenue record. A lost deal needs a reason.
- An outbound contact cannot claim explicit opt-in.
- A ticket cannot be resolved before a non-customer message has actually been sent. An agent draft is not a reply until a person marks it sent by hand.
- Weighted pipeline value carries basis estimate, because the probability is a number a person typed.
- A policy never covers a high-impact tool, never outlives 365 days, and never names a tool the agent does not hold.
- An expired policy does not renew itself, and revoking one takes effect on the next task.
- A task explicitly marked as needing approval ignores any matching policy.
- Raising an autonomy level is audited as `agent.autonomy_changed`, never silently.
- A workflow step names an agent of its own venture, and a tool that agent already holds, or it names a person.
- A workflow run creates ordinary tasks, so a step needing approval stops at the inbox like anything else. A run has no stored status; it is read from its tasks, so there is one source of truth.
- A workflow starts itself only when the founder turned that on. A missed occurrence runs once at the next start and is not backfilled, and a second run never starts while one is open.
- Campaign spend is only the marketing expenses tagged to that campaign. Untagged marketing expense belongs to Finance and is never swept into a campaign, and only a marketing expense can be tagged at all.
- A contact counts for a campaign only when someone recorded it there. Contacts with none are reported as unattributed rather than shared out.
- A campaign result needs a source note, because a figure with no source is not a measurement. Cost per contact and cost per won deal are null with a reason rather than zero.
- A churn date cannot be before the customer started, or in the future. The matching check stays as a net for rows that arrived another way.
- A check changes nothing and reports itself as passed when it finds nothing, so a quiet report is evidence that it ran.
- Removing demo data deletes only rows belonging to a demo venture or flagged as demo, and never touches the audit log, because deleting an entry would break the hash chain for every entry after it.
- An export carries no password hash, session token or credential value, and records whether the audit chain verified at the moment it was taken.
- A CSV cell beginning with `=`, `+`, `-` or `@` is prefixed with an apostrophe, so a spreadsheet treats it as text rather than a formula.
- An uploaded file is stored under its row id, never the name it arrived with, so a filename cannot escape the folder. Only images, PDFs and plain text are served with their own content type; everything else, SVG included, is sent as `application/octet-stream` with `Content-Disposition: attachment`, because an SVG served inline would run script on this origin.
- A sev1 or sev2 incident cannot be resolved without a root cause. Recording that none was established is a valid answer; closing in silence is not.
- A vendor document cannot be recorded as highly credible, and an interview cannot be recorded as a URL.
- Retention never covers the audit log, and a retention period cannot go below the minimum declared for that record type.
- A cookie-authenticated write must echo the CSRF cookie in a header. A bearer-token request is exempt, because a cross-site page cannot set an `Authorization` header.
- A task whose dependency can never complete is cancelled, with or without a tool. A failure records whether it was retryable, so a non-retryable failure counts as dead at once rather than leaving dependents queued forever.

## Security model

- Authentication: bearer token or an HttpOnly, SameSite=Strict session cookie. Tokens are stored as SHA-256 hashes. Login is rate limited per IP.
- Authorisation: server-side. A user with no role on a venture gets 404 for it. A user with a role but not the capability gets 403. Capabilities map to venture roles in `auth.js`. Approvals, agents, integrations, FX, users and the full audit log are founder-only.
- Mutating requests with a mismatched `Origin` are refused.
- Secrets: integrations store only the name of an environment variable. The audit log redacts keys that look like secrets. Static files are served with a restrictive CSP.
- Untrusted input: agent tool inputs are validated by Zod schemas. Web pages, documents and messages are never concatenated into instructions, because no language model reads them yet. When one is added, it must go through the same typed tools.
- Known limits: the audit chain detects edits but an attacker with database write access can rebuild it. SQLite is not encrypted at rest. There is no CSRF token beyond SameSite and Origin checks. There is no HTTPS termination. Treat this as a local or single-tenant deployment behind a TLS proxy.
- Encryption at rest is not implemented: `node:sqlite` has no SQLCipher, so the database file is plain. `docs/DEPLOYMENT.md` says to encrypt the volume, which covers the database, the uploaded files and the backups together.
- Export is the manual substitute for backups. It records whether the chain verified when it was taken, so two exports can be compared to see whether history was rewritten between them.

## Interface

The front end is vanilla ES modules with no build step. `public/app.js` is the
shell and router, `public/ui.js` the primitives, `public/pages/*.js` one module
per page, `public/styles.css` the whole stylesheet.

### The rules the design follows

Elevation is the organising idea, and every rule below exists to keep the
interface honest about what the data is.

- **Three steps of shadow and no more** (`--sh-1`, `--sh-2`, `--sh-3`), so
  "raised" always means the same thing. The background recedes, a card sits on
  it, and anything you can act on lifts a little further when you reach for it.
- **A card inside a card does not lift again.** A `.tile` is inset rather than
  raised, and a `.figure` inside a `.card` loses its own surface, so nesting
  reads as one level down rather than two surfaces fighting.
- **A number that cannot be computed shows an em rule, never a zero.**
  `kpi()` turns the string `Not available` into an em rule and keeps the reason
  in the line below, so an absent measurement never reads as a measured nought.
- **Where a figure needs qualification it gets a superscript and a numbered
  note**, printed under the block it belongs to. `figures()` and `notes()` keep
  one numbering sequence running down the page. The notes sit on the page
  rather than on a surface of their own, so they never compete with the figures
  they qualify.
- **Colour means something.** `--verified` for what the system can stand behind,
  `--attention` for what a person has to look at, `--alarm` for what has gone
  wrong, `--primary` for what you can act on. Nothing else is coloured.
- **Type is a system stack only.** The Content-Security-Policy is
  `default-src 'self'`, so no webfont is fetched: SF Pro on macOS, Segoe UI on
  Windows, with Inter and Helvetica behind them.
- **The grid is an 8px unit**, a 16px gutter and a 15rem rail, with the figure
  grid halving at 960px and again on a phone.

### Motion

`motion` (motion.dev) is Framer Motion's animation engine without React. It is
tree-shaken with esbuild into `public/vendor/motion.js` (82 KB, committed) so
the page loads one file and the CSP stays closed. `public/motion.js` wraps it
in the only movements the interface makes:

- `enter`/`leave` for a page swap: 0.22s, a 6px rise.
- `liftCards` to lift the first screenful of cards in at 26ms apart, so a page
  says how many surfaces it has before any one of them is read.
- `settleRows` to stagger a table's rows in by 18ms each.
- `moveMarker` for the rail, and `replaceValue` when a figure changes under a
  filter, so the eye is told which number moved.

Motion answers an action. Nothing animates on its own, nothing loops, and
nothing fades in on scroll. `reduced()` reads `prefers-reduced-motion` and every
helper returns immediately when it is set; the stylesheet also clamps every
duration and disables the hover lift, so a page swap under that setting is
instant and fully opaque.

## Metrics

Each finance metric returns its value, definition, period, basis (actual), source and last-updated time. Only `actual` records feed headline metrics. Amounts stay per currency. A converted total appears only when every needed exchange rate has been entered, and the rates used are returned with it.
