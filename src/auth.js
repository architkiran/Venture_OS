import { createHash, randomBytes } from 'node:crypto';
import { all, get, run, id } from './db.js';
import { audit } from './audit.js';
import { SYSTEM, forbidden, bad } from './context.js';

export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const newToken = () => 'vos_' + randomBytes(24).toString('base64url');

export const VENTURE_ROLES = ['venture_admin', 'product', 'marketing', 'sales', 'finance_viewer', 'support'];

// capability -> venture roles allowed (founder always allowed)
const CAPS = {
  view: VENTURE_ROLES,
  'finance.read': ['venture_admin', 'finance_viewer'],
  'finance.write': ['venture_admin'],
  'tasks.write': ['venture_admin', 'product', 'marketing', 'sales', 'support'],
  'documents.write': ['venture_admin', 'product', 'marketing', 'sales', 'support'],
  'evidence.write': ['venture_admin', 'product', 'marketing', 'sales'],
  'product.write': ['venture_admin', 'product'],
  'marketing.write': ['venture_admin', 'marketing'],
  'sales.write': ['venture_admin', 'sales'],
  'support.write': ['venture_admin', 'support'],
  'customers.read': ['venture_admin', 'sales', 'support'],
  'customers.write': ['venture_admin', 'sales', 'support'],
  manage: ['venture_admin'],
};

export function createUser(ctx, { email, name, role = 'member', token = newToken() }) {
  const uid = id();
  run(ctx.db, 'INSERT INTO users (id,email,name,role,token_hash,created_at) VALUES (?,?,?,?,?,?)',
    uid, email, name, role, sha(token), ctx.iso());
  audit(ctx, { actor: SYSTEM, action: 'user.created', entity_type: 'user', entity_id: uid, detail: { email, role } });
  return { user: get(ctx.db, 'SELECT id,email,name,role FROM users WHERE id=?', uid), token };
}

export function login(ctx, token) {
  const u = get(ctx.db, 'SELECT * FROM users WHERE token_hash = ?', sha(String(token ?? '')));
  if (!u) return null;
  const sid = randomBytes(32).toString('base64url');
  const exp = new Date(ctx.now().getTime() + 12 * 3600e3).toISOString();
  run(ctx.db, 'INSERT INTO sessions (id_hash,user_id,expires_at) VALUES (?,?,?)', sha(sid), u.id, exp);
  audit(ctx, { actor: { type: 'user', id: u.id }, action: 'auth.login' });
  return { sid, user: publicUser(u) };
}

export const logout = (ctx, sid) => run(ctx.db, 'DELETE FROM sessions WHERE id_hash = ?', sha(sid));
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export function authenticate(ctx, { sid, bearer }) {
  if (bearer) {
    const u = get(ctx.db, 'SELECT * FROM users WHERE token_hash = ?', sha(bearer));
    return u ? publicUser(u) : null;
  }
  if (!sid) return null;
  const row = get(ctx.db, `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?`, sha(sid), ctx.iso());
  return row ? publicUser(row) : null;
}

export const isFounder = (u) => u?.role === 'founder';

export function ventureRole(ctx, user, ventureId) {
  if (isFounder(user)) return 'founder';
  return get(ctx.db, 'SELECT role FROM venture_members WHERE venture_id=? AND user_id=?', ventureId, user.id)?.role ?? null;
}

export function can(ctx, user, ventureId, cap) {
  const role = ventureRole(ctx, user, ventureId);
  if (role === 'founder') return true;
  return !!role && (CAPS[cap] ?? []).includes(role);
}

export function requireCap(ctx, user, ventureId, cap) {
  if (!can(ctx, user, ventureId, cap)) throw forbidden(`Missing capability ${cap} for this venture`);
}

export function requireFounder(user) {
  if (!isFounder(user)) throw forbidden('Founder only');
}

export function visibleVentureIds(ctx, user) {
  if (isFounder(user)) return all(ctx.db, 'SELECT id FROM ventures').map((r) => r.id);
  return all(ctx.db, 'SELECT venture_id AS id FROM venture_members WHERE user_id=?', user.id).map((r) => r.id);
}

export function addMember(ctx, actor, ventureId, userId, role) {
  if (!VENTURE_ROLES.includes(role)) throw bad('Unknown venture role');
  run(ctx.db, 'INSERT OR REPLACE INTO venture_members (venture_id,user_id,role) VALUES (?,?,?)', ventureId, userId, role);
  audit(ctx, { actor, venture_id: ventureId, action: 'member.set', entity_type: 'user', entity_id: userId, detail: { role } });
}
