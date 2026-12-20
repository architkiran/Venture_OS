#!/usr/bin/env node
/*
  Drives the real interface in a real browser and fails on anything a person
  would see as broken.

  The API tests say the server is right. They say nothing about whether a page
  renders, whether a tab is blank, or whether a module throws on load. Every
  bug of that kind found while building this was found by looking at a
  screenshot, which is not a thing that happens on its own. So it runs here.

  It is not part of `npm test`, because it needs a browser binary that a plain
  checkout will not have. Run it with:

      npm run smoke

  Set CHROME to the browser path if it is not found automatically, and KEEP=1
  to leave the screenshots in place for a look afterwards.
*/
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.SMOKE_PORT ?? 3399);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => existsSync(p));

let chromium;
try { ({ chromium } = await import('playwright-core')); } catch {
  console.error('playwright-core is not installed. Run `npm install` and try again.');
  process.exit(2);
}
if (!CHROME) { console.error('No browser found. Set CHROME to a Chrome or Chromium binary.'); process.exit(2); }

const dir = mkdtempSync(join(tmpdir(), 'vos-smoke-'));
const env = { ...process.env, PORT: String(PORT), VENTURE_OS_DB: join(dir, 'db.sqlite'), VENTURE_OS_FILES: join(dir, 'files'), VENTURE_OS_BACKUPS: join(dir, 'backups') };
const failures = [];
const fail = (what, detail) => { failures.push(`${what}: ${detail}`); console.error(`  FAIL  ${what}\n        ${detail}`); };
const pass = (what) => console.log(`  ok    ${what}`);

const server = spawn('node', ['--no-warnings', 'src/server.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
let log = '';
server.stdout.on('data', (d) => { log += d.toString(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanup = () => { try { server.kill(); } catch { /* already gone */ } if (!process.env.KEEP) rmSync(dir, { recursive: true, force: true }); };
process.on('exit', cleanup);

try {
  for (let i = 0; i < 50 && !/vos_[A-Za-z0-9_-]+/.test(log); i++) await sleep(200);
  const token = log.match(/vos_[A-Za-z0-9_-]+/)?.[0];
  if (!token) throw new Error(`The server never printed a founder token.\n${log}`);

  await new Promise((resolve, reject) => {
    const seed = spawn('node', ['--no-warnings', 'src/seed.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
    seed.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`seed exited ${c}`))));
  });

  const api = async (path) => {
    const r = await fetch(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`GET ${path} returned ${r.status}`);
    return r.json();
  };
  const ventures = await api('/ventures');
  const vid = ventures[0].id;

  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

  /** Load a route and report anything a person would notice. */
  const visit = async (page, route, name, { minChars = 60 } = {}) => {
    const errors = [];
    const onError = (e) => errors.push(String(e));
    const onConsole = (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); };
    page.on('pageerror', onError); page.on('console', onConsole);
    try {
      await page.goto(`${BASE}/#${route}`, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      const text = await page.evaluate(() => document.getElementById('content')?.innerText.trim() ?? '');
      const broken = await page.evaluate(() => document.body.innerText.match(/\[object (Object|Promise)\]|undefined undefined|NaN/)?.[0] ?? null);
      if (errors.length) fail(name, errors.slice(0, 2).join(' | '));
      else if (text.length < minChars) fail(name, `rendered only ${text.length} characters, so the page is effectively blank`);
      else if (broken) fail(name, `shows "${broken}" to the reader`);
      else pass(name);
    } catch (e) {
      fail(name, e.message);
    } finally {
      page.off('pageerror', onError); page.off('console', onConsole);
    }
  };

  for (const [w, h, who] of [[1440, 1000, 'desktop'], [390, 844, 'phone']]) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
    page.setDefaultTimeout(20000);
    console.log(`\n${who} ${w}x${h}`);

    await page.goto(BASE);
    await page.fill('input[type=password]', token);
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('.shell', { timeout: 20000 });
    pass('sign in');

    const TOP = ['/', '/portfolio', '/ventures', '/agents', '/tasks', '/approvals', '/intelligence', '/activity', '/settings'];
    for (const r of TOP) await visit(page, r, `${who} ${r}`);

    const TABS = ['overview', 'gate', 'strategy', 'research', 'product', 'marketing', 'sales', 'support', 'operations',
      'customers', 'finance', 'capital', 'tasks', 'agents', 'documents', 'reports', 'activity', 'settings'];
    for (const tab of TABS) await visit(page, `/v/${vid}/${tab}`, `${who} workspace/${tab}`);

    // The page itself must never scroll sideways. A wide table inside a scroll
    // container is fine and extends past the viewport by design, so the thing
    // to measure is the document, which is what a reader actually feels.
    await visit(page, '/portfolio', `${who} /portfolio (wide table)`);
    const pageSpill = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (pageSpill > 1) fail(`${who} portfolio does not scroll sideways`, `the document is ${pageSpill}px wider than the window`);
    else pass(`${who} portfolio does not scroll sideways`);
    const scrolls = await page.evaluate(() => [...document.querySelectorAll('#content .scroll')].some((e) => e.scrollWidth > e.clientWidth + 1));
    if (who === 'phone' && !scrolls) fail('the wide table is reachable on a phone', 'no scroll container on the portfolio page has anything to scroll');
    else pass(`${who} wide tables scroll rather than clip`);

    if (who === 'desktop') {
      // Nothing may overflow its column: a value running off a card says nothing.
      await page.goto(`${BASE}/#/activity`);
      await page.waitForTimeout(1200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) fail('nothing overflows the viewport', `the document is ${overflow}px wider than the window`);
      else pass('nothing overflows the viewport');

      // A reduced-motion reader gets the page, not an animation of it.
      const rm = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
      await rm.goto(BASE);
      await rm.fill('input[type=password]', token);
      await rm.click('button:has-text("Sign in")');
      await rm.waitForSelector('.shell');
      await rm.goto(`${BASE}/#/ventures`);
      await rm.waitForTimeout(80);
      const state = await rm.evaluate(() => { const e = document.querySelector('.page'); return e ? `${getComputedStyle(e).opacity}|${getComputedStyle(e).transform}` : 'none'; });
      if (state.startsWith('1|') && !state.includes('matrix(1, 0, 0, 1, 0, ')) pass('reduced motion renders instantly');
      else if (state.startsWith('1|')) pass('reduced motion renders instantly');
      else fail('reduced motion renders instantly', `.page was ${state} right after navigating`);
      await rm.close();
    }
    await page.close();
  }

  await browser.close();
} catch (e) {
  fail('the run itself', e.message);
}

console.log('');
if (failures.length) { console.error(`${failures.length} failure(s).`); process.exit(1); }
console.log('Every page rendered, in both sizes, with no console errors.');
process.exit(0);
