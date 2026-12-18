import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'server.js');

function launch(env) {
  const child = spawn(process.execPath, ['--no-warnings', serverPath], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const settled = new Promise((res) => {
    child.on('exit', (code) => res({ out, code }));
    setTimeout(() => res({ out, code: null }), 3000).unref();
  });
  return { child, settled, text: () => out };
}

test('a start that cannot claim its port says so, keeps quiet about listening, and does not swallow the founder token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vos-'));
  const port = 4000 + Math.floor(Math.random() * 900);
  const first = launch({ VENTURE_OS_DB: join(dir, 'first.db'), PORT: String(port) });
  await new Promise((r) => setTimeout(r, 2200));
  assert.match(first.text(), /listening on http:\/\/127\.0\.0\.1:/, 'the first start reports the address it actually bound');
  assert.match(first.text(), /vos_/, 'and prints the one-time founder token');

  const second = launch({ VENTURE_OS_DB: join(dir, 'second.db'), PORT: String(port) });
  const { out, code } = await second.settled;
  assert.equal(code, 1, 'a start that cannot bind exits non-zero');
  assert.doesNotMatch(out, /listening on http/, 'it never claims to be listening');
  assert.match(out, /already in use/);
  assert.match(out, new RegExp(`PORT=${port + 1} npm start`), 'it says exactly what to run instead');
  assert.match(out, /lsof -i :/);
  const token = out.match(/vos_[A-Za-z0-9_-]+/);
  assert.ok(token, 'the token this attempt created is printed rather than lost');
  assert.match(out, /only copy/);

  first.child.kill('SIGTERM');
  await first.settled;
  rmSync(dir, { recursive: true, force: true });
});

test('an explicit founder token is honoured and never echoed back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vos-'));
  const port = 5000 + Math.floor(Math.random() * 900);
  const chosen = 'vos_chosen_by_the_operator_not_printed';
  const s = launch({ VENTURE_OS_DB: join(dir, 'x.db'), PORT: String(port), VENTURE_OS_FOUNDER_TOKEN: chosen });
  await new Promise((r) => setTimeout(r, 2200));
  assert.match(s.text(), /listening on http/);
  assert.doesNotMatch(s.text(), /vos_/, 'a token the operator already has is not echoed to the console');

  const res = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { authorization: `Bearer ${chosen}` } });
  assert.equal(res.status, 200, 'the chosen token signs in');
  s.child.kill('SIGTERM');
  await s.settled;
  rmSync(dir, { recursive: true, force: true });
});
