import { createContext } from './context.js';
import { TOOLS } from './tools.js';
import { get, run } from './db.js';
import { createUser, newToken } from './auth.js';
import { recoverStale } from './runtime.js';
import { createAgent } from './ventures.js';
import { SYSTEM } from './context.js';
import { PORTFOLIO_AGENT_ROLES } from './domain.js';

export const INTEGRATION_KINDS = [
  ['ai_company', 'AI Company (build engine)'], ['model_provider', 'AI model providers'], ['email_calendar', 'Email and calendar'],
  ['crm_support', 'CRM and customer support'], ['analytics', 'Analytics'], ['payments', 'Payment providers'], ['accounting', 'Accounting / financial data'],
  ['hosting', 'Cloud hosting and deployment'], ['comms', 'Communication channels'], ['storage', 'File storage'], ['web_research', 'Web research providers'],
];

/** Create context, register tools, and make sure a founder and the portfolio agents exist. Returns a one-time founder token only on first run. */
export function bootstrap(opts = {}) {
  const ctx = createContext(opts);
  ctx.tools = TOOLS;
  let founderToken = null;
  if (!get(ctx.db, `SELECT 1 x FROM users WHERE role='founder'`)) {
    founderToken = ctx.env.VENTURE_OS_FOUNDER_TOKEN || newToken();
    createUser(ctx, { email: ctx.env.VENTURE_OS_FOUNDER_EMAIL || 'founder@local', name: 'Founder', role: 'founder', token: founderToken });
  }
  for (const [kind] of INTEGRATION_KINDS) run(ctx.db, `INSERT OR IGNORE INTO integrations (kind, mode, updated_at) VALUES (?, 'disconnected', ?)`, kind, ctx.iso());
  // Per role, not all-or-nothing: a role added to a later build must still reach an existing database.
  for (const role of Object.keys(PORTFOLIO_AGENT_ROLES)) {
    if (!get(ctx.db, 'SELECT 1 x FROM agents WHERE venture_id IS NULL AND role=?', role)) createAgent(ctx, SYSTEM, null, { role });
  }
  recoverStale(ctx);
  return { ctx, founderToken };
}
