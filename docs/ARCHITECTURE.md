# Architecture

## Stack

Node 22, Express, Zod, built-in `node:sqlite`. A static front end in plain ES modules (no framework, no build). One process. The choice is deliberate: the smallest thing that runs end to end, with the database access and policy code in a few small modules that can move behind another store later.

## Modules (`src/`)

| Module | Owns |
| --- | --- |
| `db.js` | Schema, re-entrant transactions, JSON helpers |
| `context.js` | Context object (db, clock, env), typed HTTP errors |
| `auth.js` | Users, sessions, token hashing, role and capability checks |
| `audit.js` | Hash-chained audit log, redaction, verification |
| `domain.js` | Task transition table, autonomy policy, agent role presets |
| `tasks.js` | Task creation, routing through policy, transitions, cancel, retry, reassign |
| `approvals.js` | Approval decisions and their effect on tasks |
| `runtime.js` | Tick loop, blockers, timeouts, retries, crash recovery |
| `tools.js` | Typed tool registry (the only things agents can do) |
| `product.js` | Products, requirements, roadmap, releases, deployments |
| `sales.js` | Contacts, deals, pipeline arithmetic |
| `support.js` | Tickets, messages, agent drafts, response times |
| `finance.js` | Records, CSV import, FX, metric definitions |
| `reports.js` | Weekly review and portfolio briefing |
| `intelligence.js` | Fixed portfolio questions |
| `aicompany.js` | Brief schema and the mock and HTTP adapters |
| `ventures.js` | Venture, intake and agent lifecycle |
| `routes.js`, `server.js` | HTTP surface, static files, headers |

## Autonomy policy

Every tool has an impact class. `decide(level, impact)` in `domain.js` returns `allow`, `approve` or `deny`.

| Impact | L0 | L1 | L2+ |
| --- | --- | --- | --- |
| read | allow | allow | allow |
| draft | deny | allow | allow |
| internal_write | deny | approve | allow |
| external | deny | approve | approve |
| high | deny | approve | approve |

Level 3 is treated as level 2 until policies exist. Nothing raises a level except a founder request, and each change is audited. Reassigning a task re-runs policy against the new agent, so approval cannot be inherited. A task that names a tool also needs an agent whose allow-list contains that tool.

Tools never take a venture id as input. They act on the venture of the task, so an agent cannot write outside its scope by choosing a different id.

## Task lifecycle

`created, planned, awaiting_approval, queued, running, completed, failed, cancelled`. The legal transitions are one table in `domain.js` and every move goes through `transition()`, which writes the task log and the audit event. `failed` can return to `queued` for an automatic or manual retry. Tool errors marked non-retryable (unavailable integrations, invalid input) fail at once.

## Data model

Venture-owned tables carry `venture_id`. Portfolio scope uses a NULL venture on agents, tasks, risks, reports and approvals, and is founder-only.

- Identity: `users`, `sessions`, `venture_members`
- Portfolio: `ventures` (stage, status, intake answers, unknowns, budgets, demo flag), `objectives`, `key_results`, `experiments`, `evidence`, `risks`, `documents`, `reports`
- Product: `products`, `requirements` (optional `evidence_id`), `roadmap_items`, `roadmap_requirements`, `releases`, `deployments`
- Go to market: `contacts` (with `consent_basis`), `deals`, `deal_events`, `tickets`, `ticket_messages` (`is_draft`, `sent_by_hand_at`)
- Agents and work: `agents`, `tasks`, `task_dependencies`, `task_logs`, `tool_calls`, `model_usage`, `approvals`, `ai_company_jobs`
- Business: `customers`, `subscriptions`, `revenue_records`, `expense_records`, `fx_rates`
- Platform: `audit_events`, `integrations`, `notifications`

Not yet modelled from the master prompt: Campaign, Incident, KnowledgeSource, and Permission and Role as rows (roles are fixed in code).

## Invariants the model enforces

These rules are what make the records mean something. Each has a test.

- A requirement is proposed when it is created, whoever created it. An agent cannot accept its own proposal.
- A roadmap item reaches in_build only when every linked requirement is accepted, and shipped only against a release already marked released. Shipping marks those requirements built.
- A deployment is live only with the URL it is live at. When the AI Company adapter reports deployed without a URL, the deployment stays pending and says so.
- Closing a deal writes a pipeline outcome, never a revenue record. A lost deal needs a reason.
- An outbound contact cannot claim explicit opt-in.
- A ticket cannot be resolved before a non-customer message has actually been sent. An agent draft is not a reply until a person marks it sent by hand.
- Weighted pipeline value carries basis estimate, because the probability is a number a person typed.

## Security model

- Authentication: bearer token or an HttpOnly, SameSite=Strict session cookie. Tokens are stored as SHA-256 hashes. Login is rate limited per IP.
- Authorisation: server-side. A user with no role on a venture gets 404 for it. A user with a role but not the capability gets 403. Capabilities map to venture roles in `auth.js`. Approvals, agents, integrations, FX, users and the full audit log are founder-only.
- Mutating requests with a mismatched `Origin` are refused.
- Secrets: integrations store only the name of an environment variable. The audit log redacts keys that look like secrets. Static files are served with a restrictive CSP.
- Untrusted input: agent tool inputs are validated by Zod schemas. Web pages, documents and messages are never concatenated into instructions, because no language model reads them yet. When one is added, it must go through the same typed tools.
- Known limits: the audit chain detects edits but an attacker with database write access can rebuild it. SQLite is not encrypted at rest. There is no CSRF token beyond SameSite and Origin checks. There is no HTTPS termination. Treat this as a local or single-tenant deployment behind a TLS proxy.

## Metrics

Each finance metric returns its value, definition, period, basis (actual), source and last-updated time. Only `actual` records feed headline metrics. Amounts stay per currency. A converted total appears only when every needed exchange rate has been entered, and the rates used are returned with it.
