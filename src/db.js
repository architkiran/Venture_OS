import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export const id = () => randomUUID();

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('founder','member')),
  token_hash TEXT NOT NULL UNIQUE, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ventures (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  industry TEXT, target_customer TEXT, geography TEXT,
  stage TEXT NOT NULL DEFAULT 'intake' CHECK (stage IN ('intake','research','assessment','validation','specification','build_handoff','launch_readiness','operating')),
  status TEXT NOT NULL DEFAULT 'research' CHECK (status IN ('research','validation','building','launch','operating','paused','archived')),
  primary_objective TEXT, base_currency TEXT NOT NULL DEFAULT 'USD',
  monthly_budget_cents INTEGER NOT NULL DEFAULT 0, max_open_tasks INTEGER NOT NULL DEFAULT 50,
  intake_json TEXT, unknowns_json TEXT NOT NULL DEFAULT '[]',
  is_demo INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS venture_members (
  venture_id TEXT NOT NULL REFERENCES ventures(id), user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('venture_admin','product','marketing','sales','finance_viewer','support')),
  PRIMARY KEY (venture_id, user_id)
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, venture_id TEXT REFERENCES ventures(id), -- NULL = portfolio scope
  name TEXT NOT NULL, role TEXT NOT NULL, objective TEXT NOT NULL,
  autonomy_level INTEGER NOT NULL DEFAULT 1 CHECK (autonomy_level BETWEEN 0 AND 4),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','paused','retired')),
  tools_json TEXT NOT NULL DEFAULT '[]', monthly_budget_cents INTEGER NOT NULL DEFAULT 0,
  max_concurrent INTEGER NOT NULL DEFAULT 1, rate_limit_per_hour INTEGER NOT NULL DEFAULT 60,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, venture_id TEXT REFERENCES ventures(id), parent_task_id TEXT REFERENCES tasks(id),
  depth INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  agent_id TEXT REFERENCES agents(id), assigned_user_id TEXT REFERENCES users(id),
  priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','planned','awaiting_approval','queued','running','completed','failed','cancelled')),
  tool_name TEXT, tool_input_json TEXT, output_json TEXT, error TEXT,
  approval_context_json TEXT, due_at TEXT, source TEXT NOT NULL DEFAULT 'founder',
  attempt INTEGER NOT NULL DEFAULT 0, retryable INTEGER, max_attempts INTEGER NOT NULL DEFAULT 2, timeout_ms INTEGER NOT NULL DEFAULT 15000,
  idempotency_key TEXT, cost_cents INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
  UNIQUE (venture_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, priority);
CREATE INDEX IF NOT EXISTS idx_tasks_venture ON tasks(venture_id);
CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id), depends_on_id TEXT NOT NULL REFERENCES tasks(id),
  PRIMARY KEY (task_id, depends_on_id), CHECK (task_id <> depends_on_id)
);
CREATE TABLE IF NOT EXISTS task_logs (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), at TEXT NOT NULL,
  level TEXT NOT NULL, message TEXT NOT NULL, data_json TEXT
);
CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), agent_id TEXT, venture_id TEXT,
  tool_name TEXT NOT NULL, input_json TEXT NOT NULL, output_json TEXT, error TEXT,
  started_at TEXT NOT NULL, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS model_usage (
  id TEXT PRIMARY KEY, at TEXT NOT NULL, venture_id TEXT, agent_id TEXT, task_id TEXT,
  provider TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0, cost_cents INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, venture_id TEXT REFERENCES ventures(id), task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT, action_summary TEXT NOT NULL, rationale TEXT NOT NULL, expected_benefit TEXT NOT NULL,
  downside TEXT NOT NULL, est_cost_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
  payload_json TEXT NOT NULL, reversible INTEGER, evidence_json TEXT NOT NULL DEFAULT '[]', policy_note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','changes_requested')),
  decided_by TEXT, decided_at TEXT, decision_note TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);

CREATE TABLE IF NOT EXISTS audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL,
  actor_type TEXT NOT NULL, actor_id TEXT, venture_id TEXT, action TEXT NOT NULL,
  entity_type TEXT, entity_id TEXT, detail_json TEXT NOT NULL DEFAULT '{}', prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_venture ON audit_events(venture_id, seq);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), name TEXT NOT NULL, email TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('lead','active','churned')),
  source_experiment_id TEXT, started_at TEXT, churned_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), customer_id TEXT REFERENCES customers(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), currency TEXT NOT NULL,
  interval TEXT NOT NULL CHECK (interval IN ('month','year')), status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  started_at TEXT NOT NULL, cancelled_at TEXT, source TEXT NOT NULL DEFAULT 'manual'
);
CREATE TABLE IF NOT EXISTS revenue_records (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), customer_id TEXT REFERENCES customers(id),
  kind TEXT NOT NULL CHECK (kind IN ('recurring','one_time','refund','fee')),
  amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, occurred_on TEXT NOT NULL,
  description TEXT, source TEXT NOT NULL DEFAULT 'manual', basis TEXT NOT NULL DEFAULT 'actual' CHECK (basis IN ('actual','estimated','forecast')),
  is_demo INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS expense_records (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id),
  category TEXT NOT NULL CHECK (category IN ('hosting','ai_models','marketing','software','contractors','payment_fees','other')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), currency TEXT NOT NULL, occurred_on TEXT NOT NULL,
  description TEXT, source TEXT NOT NULL DEFAULT 'manual', basis TEXT NOT NULL DEFAULT 'actual' CHECK (basis IN ('actual','estimated','forecast')),
  campaign_id TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fx_rates (
  from_currency TEXT NOT NULL, to_currency TEXT NOT NULL, rate REAL NOT NULL CHECK (rate > 0),
  as_of TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY (from_currency, to_currency)
);

CREATE TABLE IF NOT EXISTS objectives (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), title TEXT NOT NULL, quarter TEXT NOT NULL,
  owner TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS key_results (
  id TEXT PRIMARY KEY, objective_id TEXT NOT NULL REFERENCES objectives(id), venture_id TEXT NOT NULL REFERENCES ventures(id),
  title TEXT NOT NULL, baseline REAL NOT NULL, target REAL NOT NULL, current REAL NOT NULL, unit TEXT,
  deadline TEXT NOT NULL, measurement_source TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), hypothesis TEXT NOT NULL,
  target_segment TEXT, intervention TEXT NOT NULL, budget_cents INTEGER NOT NULL DEFAULT 0, duration_days INTEGER,
  success_metric TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','running','concluded')),
  result_json TEXT, decision TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), claim TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('primary','secondary','vendor_claim','assumption','hypothesis')),
  source_url TEXT, source_note TEXT, observed_on TEXT, confidence TEXT NOT NULL CHECK (confidence IN ('low','medium','high')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, source_id TEXT
);
CREATE TABLE IF NOT EXISTS risks (
  id TEXT PRIMARY KEY, venture_id TEXT REFERENCES ventures(id), title TEXT NOT NULL, category TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')), status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','mitigating','closed')),
  needs_professional_review INTEGER NOT NULL DEFAULT 0, notes TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), title TEXT NOT NULL, kind TEXT NOT NULL,
  body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, venture_id TEXT REFERENCES ventures(id), kind TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  data_json TEXT NOT NULL, markdown TEXT NOT NULL, generated_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS integrations (
  kind TEXT PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'disconnected', config_json TEXT NOT NULL DEFAULT '{}',
  credential_ref TEXT, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_company_jobs (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), approval_id TEXT, task_id TEXT,
  external_id TEXT NOT NULL, adapter TEXT NOT NULL, brief_json TEXT NOT NULL, status TEXT NOT NULL,
  handover_json TEXT, product_id TEXT, poll_count INTEGER NOT NULL DEFAULT 0, last_polled_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'concept' CHECK (status IN ('concept','building','live','sunset')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (venture_id, name)
);
CREATE TABLE IF NOT EXISTS requirements (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), product_id TEXT NOT NULL REFERENCES products(id),
  title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('functional','non_functional','constraint')),
  priority TEXT NOT NULL CHECK (priority IN ('must','should','could','wont')),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','built','dropped')),
  evidence_id TEXT REFERENCES evidence(id), acceptance_criteria TEXT,
  source TEXT NOT NULL DEFAULT 'founder', created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_req_product ON requirements(product_id, status);
CREATE TABLE IF NOT EXISTS roadmap_items (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), product_id TEXT NOT NULL REFERENCES products(id),
  title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  horizon TEXT NOT NULL CHECK (horizon IN ('now','next','later')),
  status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea','planned','in_build','shipped','dropped')),
  target_quarter TEXT, release_id TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS roadmap_requirements (
  roadmap_item_id TEXT NOT NULL REFERENCES roadmap_items(id), requirement_id TEXT NOT NULL REFERENCES requirements(id),
  PRIMARY KEY (roadmap_item_id, requirement_id)
);
CREATE TABLE IF NOT EXISTS releases (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), product_id TEXT REFERENCES products(id),
  version TEXT NOT NULL, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','building','released','rolled_back')),
  ai_company_job_id TEXT, released_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (venture_id, version)
);
CREATE TABLE IF NOT EXISTS deployments (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), release_id TEXT NOT NULL REFERENCES releases(id),
  environment TEXT NOT NULL CHECK (environment IN ('staging','production')),
  url TEXT, status TEXT NOT NULL CHECK (status IN ('pending','live','failed','rolled_back')),
  source TEXT NOT NULL DEFAULT 'manual', note TEXT, detail_json TEXT, deployed_at TEXT, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), name TEXT NOT NULL,
  email TEXT, phone TEXT, company TEXT, role_title TEXT,
  source TEXT NOT NULL CHECK (source IN ('inbound','referral','event','outbound','existing_customer','other')),
  consent_basis TEXT NOT NULL CHECK (consent_basis IN ('explicit_opt_in','existing_customer','inbound_request','public_business_contact','none_recorded')),
  customer_id TEXT REFERENCES customers(id), campaign_id TEXT, notes TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deals (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), contact_id TEXT REFERENCES contacts(id),
  title TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new','qualified','evaluating','proposal','closed')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0), currency TEXT NOT NULL,
  probability INTEGER NOT NULL DEFAULT 10 CHECK (probability BETWEEN 0 AND 100),
  expected_close_on TEXT, closed_on TEXT, lost_reason TEXT, customer_id TEXT REFERENCES customers(id),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deals_venture ON deals(venture_id, status);
CREATE TABLE IF NOT EXISTS deal_events (
  id TEXT PRIMARY KEY, deal_id TEXT NOT NULL REFERENCES deals(id), venture_id TEXT NOT NULL REFERENCES ventures(id),
  at TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('created','stage_change','note','meeting','proposal_sent','won','lost')),
  note TEXT NOT NULL DEFAULT '', actor_type TEXT NOT NULL, actor_id TEXT
);
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), customer_id TEXT REFERENCES customers(id),
  contact_id TEXT REFERENCES contacts(id), subject TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','form','call','chat','other')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','open','waiting','resolved','closed')),
  assigned_user_id TEXT REFERENCES users(id), first_response_at TEXT, resolved_at TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_venture ON tickets(venture_id, status);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), venture_id TEXT NOT NULL REFERENCES ventures(id),
  at TEXT NOT NULL, author TEXT NOT NULL CHECK (author IN ('customer','team','agent')), author_id TEXT,
  body TEXT NOT NULL, is_draft INTEGER NOT NULL DEFAULT 0, sent_by_hand_at TEXT
);

CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY, venture_id TEXT REFERENCES ventures(id), agent_id TEXT NOT NULL REFERENCES agents(id),
  tool_name TEXT NOT NULL, name TEXT NOT NULL, reason TEXT NOT NULL,
  max_per_day INTEGER NOT NULL CHECK (max_per_day > 0),
  max_amount_cents INTEGER, max_spend_cents_per_month INTEGER, allowed_values_json TEXT,
  starts_on TEXT NOT NULL, expires_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT, revoked_by TEXT, revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_policies_agent ON policies(agent_id, tool_name, status);
CREATE TABLE IF NOT EXISTS policy_uses (
  id TEXT PRIMARY KEY, policy_id TEXT NOT NULL REFERENCES policies(id), task_id TEXT NOT NULL REFERENCES tasks(id),
  venture_id TEXT REFERENCES ventures(id), at TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_policy_uses ON policy_uses(policy_id, at);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cadence TEXT NOT NULL DEFAULT 'manual' CHECK (cadence IN ('manual','weekly','fortnightly','monthly')),
  auto_start INTEGER NOT NULL DEFAULT 0, next_due_on TEXT, last_run_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (venture_id, name)
);
CREATE TABLE IF NOT EXISTS workflow_steps (
  id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id), position INTEGER NOT NULL,
  title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', agent_id TEXT REFERENCES agents(id),
  tool_name TEXT, tool_input_json TEXT, assignee_user_id TEXT REFERENCES users(id),
  waits_for_previous INTEGER NOT NULL DEFAULT 1, due_days INTEGER, priority INTEGER NOT NULL DEFAULT 3
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id), venture_id TEXT NOT NULL REFERENCES ventures(id),
  trigger TEXT NOT NULL DEFAULT 'manual', note TEXT, started_by TEXT NOT NULL, started_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_run_steps (
  run_id TEXT NOT NULL REFERENCES workflow_runs(id), step_id TEXT NOT NULL REFERENCES workflow_steps(id),
  task_id TEXT NOT NULL REFERENCES tasks(id), PRIMARY KEY (run_id, step_id)
);

CREATE TABLE IF NOT EXISTS criteria (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id),
  stage TEXT NOT NULL, title TEXT NOT NULL,
  measure TEXT NOT NULL CHECK (measure IN ('paying_customers','active_subscriptions','mrr_cents','revenue_cents','won_deals','customer_interviews','shipped_releases','judgement')),
  comparator TEXT NOT NULL DEFAULT 'at_least' CHECK (comparator IN ('at_least','at_most')),
  target_value INTEGER, currency TEXT, due_on TEXT,
  judged TEXT CHECK (judged IN ('met','not_met')), judged_note TEXT, judged_by TEXT REFERENCES users(id), judged_at TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS criteria_venture ON criteria (venture_id, stage);

CREATE TABLE IF NOT EXISTS venture_decisions (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id),
  kind TEXT NOT NULL CHECK (kind IN ('stage_gate','portfolio_review')),
  from_stage TEXT NOT NULL, to_stage TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('advance','revise','hold','scale','pause','stop')),
  rationale TEXT NOT NULL,
  unmet_acknowledged INTEGER NOT NULL DEFAULT 0,
  evidence_json TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  -- No foreign key: the build engine advances stages too, and the system is
  -- not a row in users.
  decided_by TEXT NOT NULL, decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS decisions_venture ON venture_decisions (venture_id, decided_at);

CREATE TABLE IF NOT EXISTS allocations (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id),
  amount_cents INTEGER NOT NULL, currency TEXT NOT NULL,
  period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS allocations_venture ON allocations (venture_id, period_start);

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id),
  name TEXT NOT NULL, normalized_name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('ai_model','hosting','data','analytics','payments','crm','support','email','storage','design','security','accounting','other')),
  purpose TEXT NOT NULL DEFAULT '',
  billing TEXT NOT NULL CHECK (billing IN ('monthly','annual','usage','free')),
  cost_cents INTEGER, currency TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trial','cancelled')),
  renews_on TEXT, owner_user_id TEXT REFERENCES users(id),
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (venture_id, normalized_name)
);
CREATE INDEX IF NOT EXISTS vendors_norm ON vendors (normalized_name);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), name TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL CHECK (channel IN ('content','search_ads','social_ads','social_organic','events','partnerships','direct_outreach','other')),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','running','paused','finished')),
  starts_on TEXT, ends_on TEXT, budget_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (venture_id, name)
);
CREATE TABLE IF NOT EXISTS campaign_results (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id), venture_id TEXT NOT NULL REFERENCES ventures(id),
  measured_on TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('reach','clicks','signups','replies','meetings','other')),
  value REAL NOT NULL CHECK (value >= 0), source_note TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '', severity TEXT NOT NULL CHECK (severity IN ('sev1','sev2','sev3','sev4')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','mitigated','resolved')),
  detected_at TEXT NOT NULL, mitigated_at TEXT, resolved_at TEXT,
  customer_impact TEXT, root_cause TEXT, suspected_release_id TEXT REFERENCES releases(id),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incidents ON incidents(venture_id, status);
CREATE TABLE IF NOT EXISTS incident_updates (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), venture_id TEXT NOT NULL REFERENCES ventures(id),
  at TEXT NOT NULL, note TEXT NOT NULL, status_at_time TEXT NOT NULL, author_type TEXT NOT NULL, author_id TEXT
);
CREATE TABLE IF NOT EXISTS knowledge_sources (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('interview','survey','report','dataset','article','vendor_doc','regulation','internal','other')),
  url TEXT, publisher TEXT, published_on TEXT, accessed_on TEXT,
  credibility TEXT NOT NULL DEFAULT 'unknown' CHECK (credibility IN ('high','medium','low','unknown')),
  paywalled INTEGER NOT NULL DEFAULT 0, notes TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, venture_id TEXT NOT NULL REFERENCES ventures(id), document_id TEXT REFERENCES documents(id),
  filename TEXT NOT NULL, content_type TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL, note TEXT, uploaded_by TEXT NOT NULL, created_at TEXT NOT NULL,
  deleted_at TEXT, delete_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_files ON files(venture_id, created_at);

CREATE TABLE IF NOT EXISTS retention_policies (
  kind TEXT PRIMARY KEY, keep_days INTEGER, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, size_bytes INTEGER NOT NULL, ventures INTEGER NOT NULL,
  chain_verified INTEGER NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, user_id TEXT, venture_id TEXT, kind TEXT NOT NULL, message TEXT NOT NULL,
  entity_type TEXT, entity_id TEXT, read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif ON notifications(venture_id, created_at);
CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id TEXT NOT NULL REFERENCES notifications(id), user_id TEXT NOT NULL REFERENCES users(id),
  read_at TEXT NOT NULL, PRIMARY KEY (notification_id, user_id)
);
`;

/**
 * CREATE TABLE IF NOT EXISTS skips a table that already exists, so a column added to SCHEMA later never
 * reaches a database made before it. Rather than keep a hand-written migration list that someone will
 * forget to update, the wanted shape is derived from SCHEMA itself in a scratch database and the real
 * one is brought up to it. Only additive changes are applied: a new table, a new index, a new column.
 */
export function migrate(db) {
  const reference = new DatabaseSync(':memory:');
  reference.exec(SCHEMA);
  const tables = (d) => d.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all().map((r) => r.name);
  const columns = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all();
  const existing = new Set(tables(db));
  const added = [];
  const refused = [];
  for (const table of tables(reference)) {
    if (!existing.has(table)) continue; // SCHEMA already created it above
    const have = new Set(columns(db, table).map((c) => c.name));
    for (const c of columns(reference, table)) {
      if (have.has(c.name)) continue;
      // SQLite cannot add a NOT NULL column without a default, and will not add a UNIQUE or PRIMARY KEY one.
      if (c.notnull && c.dflt_value === null) { refused.push(`${table}.${c.name} is NOT NULL with no default`); continue; }
      const parts = [c.name, c.type || 'TEXT'];
      if (c.notnull) parts.push('NOT NULL');
      if (c.dflt_value !== null) parts.push(`DEFAULT ${c.dflt_value}`);
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${parts.join(' ')}`);
      added.push(`${table}.${c.name}`);
    }
  }
  reference.close();
  if (refused.length) throw new Error(`This database cannot be brought up to date automatically: ${refused.join('; ')}. Export your data, start a new database, and import it.`);
  return added;
}

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  const added = migrate(db);
  if (added.length && path !== ':memory:') console.log(`Database brought up to date: added ${added.join(', ')}.`);
  return db;
}

export const all = (db, sql, ...p) => db.prepare(sql).all(...p);
export const get = (db, sql, ...p) => db.prepare(sql).get(...p);
export const run = (db, sql, ...p) => db.prepare(sql).run(...p);

const open = new WeakSet();
export function tx(db, fn) {
  if (open.has(db)) return fn();
  open.add(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    open.delete(db);
  }
}

export const json = (v) => JSON.stringify(v ?? null);
export const parse = (s, fallback = null) => {
  if (s == null) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};
