import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, all, get, run } from '../src/db.js';

/** A database made by an older build: the tables exist, so CREATE TABLE IF NOT EXISTS will skip them. */
function olderDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('founder','member')), token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
    CREATE TABLE expense_records (id TEXT PRIMARY KEY, venture_id TEXT NOT NULL, category TEXT NOT NULL,
      amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, occurred_on TEXT NOT NULL, description TEXT,
      source TEXT NOT NULL DEFAULT 'manual', basis TEXT NOT NULL DEFAULT 'actual',
      is_demo INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL);
    INSERT INTO users VALUES ('u1','founder@local','Founder','founder','hash','2026-12-01T00:00:00.000Z');
    INSERT INTO expense_records VALUES ('e1','v1','hosting',4500,'USD','2026-12-01','Servers','manual','actual',0,'u1','2026-12-01T00:00:00.000Z');
  `);
  db.close();
}

test('a database from an older build gains the new columns and keeps its rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vos-mig-'));
  const path = join(dir, 'old.db');
  olderDatabase(path);

  const db = openDb(path);
  const cols = (t) => all(db, `PRAGMA table_info(${t})`).map((c) => c.name);
  assert.ok(cols('users').includes('is_demo'), 'a column added after this database was made is applied');
  assert.ok(cols('expense_records').includes('campaign_id'));
  assert.ok(cols('tasks').includes('retryable'), 'and tables created fresh have everything');
  assert.ok(cols('approvals').includes('policy_note'));
  assert.ok(cols('contacts').includes('campaign_id'));
  assert.ok(cols('ai_company_jobs').includes('product_id'));

  assert.equal(get(db, 'SELECT email FROM users').email, 'founder@local', 'existing rows survive');
  assert.equal(get(db, 'SELECT amount_cents a FROM expense_records').a, 4500);
  assert.equal(get(db, 'SELECT is_demo FROM users').is_demo, 0, 'the new column takes its declared default');
  assert.equal(get(db, 'SELECT campaign_id FROM expense_records').campaign_id, null);

  run(db, `INSERT INTO expense_records (id,venture_id,category,amount_cents,currency,occurred_on,campaign_id,created_at) VALUES ('e2','v1','marketing',100,'USD','2026-12-18','c1','2026-12-18T00:00:00.000Z')`);
  assert.equal(get(db, `SELECT campaign_id FROM expense_records WHERE id='e2'`).campaign_id, 'c1', 'and writes to it work');

  assert.deepEqual(migrate(db), [], 'running it again changes nothing');
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('a database that cannot be brought up to date says so instead of failing later', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vos-mig2-'));
  const path = join(dir, 'bad.db');
  const db = new DatabaseSync(path);
  // A table whose shape cannot be reconciled: SQLite refuses to add a NOT NULL column with no default.
  db.exec(`CREATE TABLE fx_rates (from_currency TEXT NOT NULL, to_currency TEXT NOT NULL, PRIMARY KEY (from_currency, to_currency))`);
  db.close();

  assert.throws(() => openDb(path), /cannot be brought up to date automatically/, 'it names the problem rather than breaking on the first query');
  rmSync(dir, { recursive: true, force: true });
});
