# Venture OS

An operating layer for a portfolio of software businesses. One founder oversees many ventures from a single command centre. Agents prepare and execute bounded work. The founder approves anything consequential. Every action is logged.

This is the first narrow release (MVP) from the master prompt. It is a working application, not a mockup. Where a feature is not built, the UI says "planned".

## What works today

- Multiple ventures, each with its own workspace, members and data. Access is enforced on the server.
- Portfolio Command Centre with per-currency finance totals, task counts, alerts, upcoming dates and a venture comparison table.
- Intake from a plain idea. Blank answers become explicit unknowns and tasks. Nothing is guessed.
- Agents with a scope, a tool allow-list, an autonomy level (0 to 4), pause, resume and retire.
- Task engine with a strict lifecycle, dependencies, retries, timeouts, idempotency keys, delegation depth and fan-out caps, per-agent concurrency and rate limits, and budget checks.
- Approvals inbox with approve, reject and request changes. Decisions record who and when. An approved task runs the exact payload that was shown.
- Append-only, hash-chained audit log with secret redaction and a verify endpoint.
- Finance: manual entry, all-or-nothing CSV import, MRR and ARR, gross margin, CAC, churn, per-currency totals and explicit exchange rates. Cash, runway and LTV are shown as unavailable, with the reason.
- Weekly venture review and portfolio briefing generated from stored records only.
- Evidence register that separates primary evidence, secondary sources, vendor claims, assumptions and hypotheses.
- Objectives and key results, experiments (a result needs a measured value), risks, documents.
- Portfolio Intelligence: eight fixed questions answered from stored data, each saying what is missing.
- AI Company adapter with a local mock and a generic HTTP adapter. See `docs/AI_COMPANY_INTEGRATION.md`.
- Light and dark themes, responsive layout, global search, quick command (Ctrl+K).

## What is not built

These are labelled "planned" in the UI or return a clear "unavailable" error.

- Sending email, campaigns, CRM pipeline, support desk, analytics, payment and accounting connectors. `outreach.send_email` is gated by approval and then fails with "No email was sent."
- A language model planner. Built-in tools are deterministic and cost nothing, so model cost reads zero. The usage and budget plumbing exists and is enforced when something records usage.
- Autonomy level 3 policies. Level 3 behaves as level 2.
- Roadmap and release models, file storage, notifications delivery, backups, encryption at rest, export controls.
- Free-form questions in Portfolio Intelligence.

Agents do not run in the background on their own. A 2 second tick inside the server runs queued tool tasks while the server is up.

## Run it

Requires Node 22.13 or newer. No build step. SQLite is built into Node.

```sh
npm install
npm run seed     # optional: three clearly marked [Demo] ventures
npm start        # http://127.0.0.1:3000
```

On first start the founder token is printed once. Only its hash is stored. To choose your own, set `VENTURE_OS_FOUNDER_TOKEN` before the first start. Sign in at `/` with the token. The seed also prints a token for a demo collaborator who can only see one venture with a marketing role.

Environment variables: `PORT`, `HOST` (default 127.0.0.1), `VENTURE_OS_DB` (default `venture-os.db`), `VENTURE_OS_FOUNDER_TOKEN`, `VENTURE_OS_FOUNDER_EMAIL`, `NODE_ENV=production` (adds the Secure cookie flag; put it behind HTTPS).

```sh
npm test         # 25 behaviour tests against the real HTTP API
```

## Where to read next

- `docs/ARCHITECTURE.md` for modules, the data model, the autonomy policy and the security model.
- `docs/AI_COMPANY_INTEGRATION.md` for the integration boundary.
