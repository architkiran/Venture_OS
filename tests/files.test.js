import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from './helpers.js';
import { filesDir } from '../src/files.js';

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'vos-files-'));
  const t = await start({ now: () => new Date() });
  t.ctx.env = { ...t.ctx.env, VENTURE_OS_FILES: dir, VENTURE_OS_MAX_UPLOAD_BYTES: '2048' };
  const vid = (await t.f('POST', '/ventures', { name: 'Shiplog', description: 'Release notes for teams' })).data.id;
  const upload = (bytes, filename, type, extra = {}) => fetch(`${t.base}/ventures/${vid}/files`, {
    method: 'POST', body: bytes,
    headers: { authorization: `Bearer ${t.founderToken}`, 'content-type': type, 'x-filename': filename, ...extra },
  });
  return { t, vid, dir, upload };
}

test('an upload is stored under its own id, checksummed, and never under the name it arrived with', async () => {
  const { t, vid, dir, upload } = await setup();
  const bytes = Buffer.from('batch,lot,quantity\nB-1,L-9,240\n');
  const res = await upload(bytes, '../../etc/passwd', 'text/csv');
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.filename, 'passwd', 'the path is stripped off the name');
  assert.equal(out.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(readdirSync(dir), [`${out.id}.bin`], 'the file on disk is named by its row id, not by the uploader');
  assert.equal(filesDir(t.ctx), dir);

  const dl = await fetch(`${t.base}/ventures/${vid}/files/${out.id}/content`, { headers: { authorization: `Bearer ${t.founderToken}` } });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), bytes.toString());
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.match(dl.headers.get('content-disposition'), /inline; filename="passwd"/);

  const again = await (await upload(bytes, 'copy.csv', 'text/csv')).json();
  assert.equal(again.duplicate_of.id, out.id, 'an identical file is stored but reported as a duplicate');
  rmSync(dir, { recursive: true, force: true }); t.close();
});

test('a file that could run script on this origin is sent as a download, never rendered', async () => {
  const { t, vid, dir, upload } = await setup();
  const svg = await (await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'logo.svg', 'image/svg+xml')).json();
  const dl = await fetch(`${t.base}/ventures/${vid}/files/${svg.id}/content`, { headers: { authorization: `Bearer ${t.founderToken}` } });
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream', 'the declared type is not honoured for anything that could execute');
  assert.match(dl.headers.get('content-disposition'), /^attachment/);

  const html = await (await upload(Buffer.from('<h1>hi</h1>'), 'page.html', 'text/html')).json();
  const dl2 = await fetch(`${t.base}/ventures/${vid}/files/${html.id}/content`, { headers: { authorization: `Bearer ${t.founderToken}` } });
  assert.equal(dl2.headers.get('content-type'), 'application/octet-stream');

  const png = await (await upload(Buffer.from('\x89PNG\r\n\x1a\n'), 'shot.png', 'image/png')).json();
  const dl3 = await fetch(`${t.base}/ventures/${vid}/files/${png.id}/content`, { headers: { authorization: `Bearer ${t.founderToken}` } });
  assert.equal(dl3.headers.get('content-type'), 'image/png', 'an image still renders');
  rmSync(dir, { recursive: true, force: true }); t.close();
});

test('uploads respect the size cap, and the roles that cannot write documents cannot upload', async () => {
  const { t, vid, dir, upload } = await setup();
  const big = await upload(Buffer.alloc(4096, 'a'), 'big.bin', 'application/octet-stream');
  assert.ok(big.status === 400 || big.status === 413, `the cap is enforced, got ${big.status}`);
  const empty = await upload(Buffer.alloc(0), 'nothing.txt', 'text/plain');
  assert.equal(empty.status, 400);

  const cfoToken = (await t.f('POST', '/users', { email: 'cfo@example.com', name: 'cfo' })).data.token;
  await t.f('POST', `/ventures/${vid}/members`, { email: 'cfo@example.com', role: 'finance_viewer' });
  const asCfo = await fetch(`${t.base}/ventures/${vid}/files`, { method: 'POST', body: Buffer.from('x'),
    headers: { authorization: `Bearer ${cfoToken}`, 'content-type': 'text/plain', 'x-filename': 'a.txt' } });
  assert.equal(asCfo.status, 403, 'a finance viewer does not add documents');
  assert.equal((await t.as(cfoToken)('GET', `/ventures/${vid}/files`)).status, 200, 'but they can see what exists');
  const stranger = (await t.f('POST', '/users', { email: 'nobody@example.com', name: 'nobody' })).data.token;
  const asStranger = await fetch(`${t.base}/ventures/${vid}/files`, { method: 'POST', body: Buffer.from('x'),
    headers: { authorization: `Bearer ${stranger}`, 'content-type': 'text/plain', 'x-filename': 'a.txt' } });
  assert.equal(asStranger.status, 404, 'someone with no role on the venture is not told it exists');
  rmSync(dir, { recursive: true, force: true }); t.close();
});

test('deleting a file removes the bytes and keeps the record of what was there', async () => {
  const { t, vid, dir, upload } = await setup();
  const f = await (await upload(Buffer.from('confidential'), 'contract.txt', 'text/plain')).json();
  assert.ok(existsSync(join(dir, `${f.id}.bin`)));

  const del = (await t.f('DELETE', `/ventures/${vid}/files/${f.id}`, { reason: 'Sent to the wrong venture' })).data;
  assert.match(del.note, /bytes are gone from disk/);
  assert.equal(existsSync(join(dir, `${f.id}.bin`)), false);

  const list = (await t.f('GET', `/ventures/${vid}/files`)).data;
  assert.equal(list.count, 0, 'it no longer counts towards what is stored');
  assert.equal(list.files[0].deleted, true);
  assert.equal(list.files[0].sha256, f.sha256, 'the checksum stays, so the history still makes sense');
  assert.equal(list.files[0].delete_reason, 'Sent to the wrong venture');
  assert.equal((await t.f('GET', `/ventures/${vid}/files/${f.id}/content`)).status, 409);
  assert.equal((await t.f('DELETE', `/ventures/${vid}/files/${f.id}`, {})).status, 409);
  rmSync(dir, { recursive: true, force: true }); t.close();
});

test('files belong to their venture and the export carries their checksums but not their bytes', async () => {
  const { t, vid, dir, upload } = await setup();
  const f = await (await upload(Buffer.from('batch data'), 'batches.csv', 'text/csv')).json();
  const other = (await t.f('POST', '/ventures', { name: 'Elsewhere', description: 'A different venture entirely' })).data.id;
  assert.equal((await t.f('GET', `/ventures/${other}/files/${f.id}/content`)).status, 404, 'a file id from one venture is not reachable through another');

  const e = (await t.f('GET', '/export')).data;
  const mine = e.ventures.find((x) => x.venture.id === vid);
  assert.equal(mine.records.files.length, 1);
  assert.equal(mine.records.files[0].sha256, f.sha256);
  assert.equal(JSON.stringify(e).includes('batch data'), false, 'the bytes are not in the export');
  assert.match(e.excluded.join(' '), /file contents/);
  rmSync(dir, { recursive: true, force: true }); t.close();
});
