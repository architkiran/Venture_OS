import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bootstrap } from './app.js';
import { buildRouter, errorHandler } from './routes.js';
import { tick } from './runtime.js';

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin request blocked' });
    }
    next();
  });
  app.use('/api', buildRouter(ctx));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(express.static(join(dirname(fileURLToPath(import.meta.url)), '..', 'public')));
  app.use(errorHandler(ctx));
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ctx, founderToken } = bootstrap({ path: process.env.VENTURE_OS_DB || 'venture-os.db' });
  const app = createApp(ctx);
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  app.listen(port, host, () => {
    console.log(`Venture OS listening on http://${host}:${port}`);
    if (founderToken && !process.env.VENTURE_OS_FOUNDER_TOKEN) console.log(`\nFounder login token (shown once, not stored in plain text):\n  ${founderToken}\n`);
  });
  let busy = false;
  setInterval(async () => { if (busy) return; busy = true; try { await tick(ctx); } catch (e) { console.error('[tick]', e); } finally { busy = false; } }, 2000).unref();
}
