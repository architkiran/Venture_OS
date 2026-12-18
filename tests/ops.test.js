import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from './helpers.js';
import { all, get } from '../src/db.js';
import { runHousekeeping } from '../src/runtime.js';

test('a cookie session must echo the CSRF token, and a bearer token does not need to', async () => {
  const t = await start();
  const login = await fetch(`${t.base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: t.founderToken }) });
  assert.equal(login.status, 200);
  const body = await login.json();
  assert.ok(body.csrf_token, 'login hands back a CSRF token');
  const cookies = login.headers.getSetCookie();
  assert.ok(cookies.some((c) => /^vos_sid=/.test(c) && /HttpOnly/.test(c)), 'the session cookie stays unreadable to script');
  const csrfCookie = cookies.find((c) => /^vos_csrf=/.test(c));
  assert.ok(csrfCookie && !/HttpOnly/i.test(csrfCookie), 'the CSRF cookie is readable, which is the point of it');
  assert.ok(/SameSite=Strict/i.test(csrfCookie));

  const jar = cookies.map((c) => c.split(';')[0]).join('; ');
  const post = (headers) => fetch(`${t.base}/ventures`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: jar, ...headers }, body: JSON.stringify({ name: 'Shiplog', description: 'Release notes for teams' }) });

  const without = await post({});
  assert.equal(without.status, 403, 'a cookie-authenticated write with no token is refused');
  assert.match((await without.json()).error, /CSRF/);
  assert.equal((await post({ 'x-csrf-token': 'wrong-token-entirely' })).status, 403);
  assert.equal((await post({ 'x-csrf-token': body.csrf_token })).status, 200);

  assert.equal((await t.f('POST', '/ventures', { name: 'By token', description: 'Created with a bearer token instead' })).status, 200, 'a bearer token needs no CSRF header');
  assert.equal((await fetch(`${t.base}/ventures`, { headers: { cookie: jar } })).status, 200, 'reads are unaffected');
  t.close();
});

test('retention deletes nothing until a period is set, and never touches the audit log', async () => {
  const t = await start({ now: () => new Date() });
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const agent = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Ops', role: 'operations', objective: 'Rhythm', autonomy_level: 2, tools: ['venture.read_summary'] })).data;
  await t.f('POST', '/tasks', { venture_id: vid, title: 'Read the summary', agent_id: agent.id, tool_name: 'venture.read_summary' });
  await t.f('POST', '/runtime/tick', {});

  const before = (await t.f('GET', '/ops/retention')).data;
  assert.ok(before.policies.every((p) => p.keep_days === null), 'nothing is set by default');
  assert.ok(before.policies.find((p) => p.kind === 'task_logs').rows > 0);
  assert.match(before.note, /audit log is never covered/);
  assert.equal((await t.f('POST', '/ops/retention/apply', {})).data.total, 0);

  const tooShort = await t.f('PUT', '/ops/retention', { kind: 'task_logs', keep_days: 1 });
  assert.equal(tooShort.status, 400);
  assert.match(tooShort.data.error, /at least 7 day/);

  await t.f('PUT', '/ops/retention', { kind: 'task_logs', keep_days: 7 });
  const auditBefore = all(t.ctx.db, 'SELECT id FROM audit_events').length;
  assert.equal((await t.f('POST', '/ops/retention/apply', {})).data.total, 0, 'recent logs are kept');

  t.ctx.now = () => new Date(Date.now() + 30 * 864e5);
  const swept = (await t.f('POST', '/ops/retention/apply', {})).data;
  assert.ok(swept.deleted.task_logs > 0, 'logs past the window go');
  assert.equal(get(t.ctx.db, 'SELECT COUNT(*) n FROM tasks').n, 1, 'the task itself stays');
  assert.ok(all(t.ctx.db, 'SELECT id FROM audit_events').length > auditBefore, 'and the audit log only grew');
  t.close();
});

test('a backup is written, recorded, pruned, and honest about what it is not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vos-bk-'));
  const t = await start({ now: () => new Date() });
  t.ctx.env = { ...t.ctx.env, VENTURE_OS_BACKUPS: dir };
  await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' });

  const b = (await t.f('POST', '/ops/backups', {})).data;
  assert.ok(b.size_bytes > 0);
  assert.equal(b.chain_verified, true);
  assert.match(b.note, /not an off-box backup/);
  assert.match(b.note, /does not include uploaded file contents/);
  assert.equal(readdirSync(dir).length, 1);

  const st = (await t.f('GET', '/ops/backups')).data;
  assert.equal(st.backups.length, 1);
  assert.equal(st.stale, false);
  assert.equal(st.directory, dir);

  t.ctx.now = () => new Date(Date.now() + 5 * 864e5);
  assert.equal((await t.f('GET', '/ops/backups')).data.stale, true, 'an old backup is reported stale rather than assumed fine');
  assert.ok(runHousekeeping(t.ctx), 'the tick writes one when it is due');
  assert.equal((await t.f('GET', '/ops/backups')).data.stale, false);
  assert.equal(runHousekeeping(t.ctx), null, 'and not again within the window');
  rmSync(dir, { recursive: true, force: true }); t.close();
});

test('metrics report what is actually happening, and only to the founder', async () => {
  const t = await start();
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const sales = (await t.f('POST', `/ventures/${vid}/agents`, { name: 'Sales', role: 'sales', objective: 'Pipeline', autonomy_level: 2, tools: ['outreach.send_email'] })).data;
  await t.f('POST', '/tasks', { venture_id: vid, title: 'Send it', agent_id: sales.id, tool_name: 'outreach.send_email', tool_input: { to: ['a@example.com'], subject: 'Hi', body: 'Hello there' }, approval: { rationale: 'They asked', expected_benefit: 'A pilot', downside: 'Email is not implemented' } });
  const appr = (await t.f('GET', '/approvals')).data[0];
  await t.f('POST', `/approvals/${appr.id}/approve`, { note: 'go' });
  await t.f('POST', '/runtime/tick', {});

  const m = (await t.f('GET', '/ops/metrics')).data;
  assert.equal(m.ventures, 1);
  assert.equal(m.tasks.failed, 1);
  assert.equal(m.tasks_failed_24h, 1);
  assert.equal(m.tool_errors_24h, 1, 'the failed send is counted as a tool error');
  assert.ok(m.audit_events > 0);
  assert.ok(m.uptime_seconds >= 0);
  assert.equal(m.node_version, process.version);

  const member = await t.member('admin@example.com', vid, 'venture_admin');
  assert.equal((await member('GET', '/ops/metrics')).status, 403);
  assert.equal((await member('GET', '/ops/backups')).status, 403);
  t.close();
});
