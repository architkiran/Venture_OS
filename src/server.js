import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bootstrap } from './app.js';
import { buildRouter, errorHandler } from './routes.js';
import { tick } from './runtime.js';
import { accessLog } from './ops.js';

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
  app.use(accessLog(ctx));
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
  const port = Number(process.env.PORT) || 4600;
  const host = process.env.HOST || '127.0.0.1';
  const dbPath = process.env.VENTURE_OS_DB || 'venture-os.db';
  const showToken = founderToken && !process.env.VENTURE_OS_FOUNDER_TOKEN;
  // The listening line is printed from the 'listening' event, not from a listen() callback.
  // A listen() callback is invoked even when the bind then fails, which would announce a server that is not there.
  const server = app.listen(port, host);
  server.on('listening', () => {
    console.log(`Venture OS listening on http://${host}:${port}`);
    if (showToken) console.log(`\nFounder login token (shown once, not stored in plain text):\n  ${founderToken}\n`);
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${port} on ${host} is already in use by another program.\n\nStart Venture OS on a free port:   PORT=${port + 1} npm start\nTo see what is holding this one:  lsof -i :${port}`);
    else if (e.code === 'EACCES') console.error(`Not allowed to listen on port ${port}. Ports below 1024 need elevated rights. Try a higher one:  PORT=4600 npm start`);
    else console.error(`Could not start Venture OS: ${e.message}`);
    // The database was created before the port was claimed, so the token exists whether or not we started.
    // Printing it here is the only way it is not lost, because it is never shown again.
    if (showToken) console.error(`\nThis attempt created the database at ${dbPath}, and this is the only copy of its founder login token:\n  ${founderToken}\nKeep it somewhere safe. It is not shown again, even on a successful start.`);
    process.exit(1);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); });
  let busy = false;
  setInterval(async () => { if (busy) return; busy = true; try { await tick(ctx); } catch (e) { console.error('[tick]', e); } finally { busy = false; } }, 2000).unref();
}
