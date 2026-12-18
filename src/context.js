import { openDb } from './db.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const bad = (m, e) => new HttpError(400, m, e);
export const forbidden = (m = 'Forbidden') => new HttpError(403, m);
export const notFound = (m = 'Not found') => new HttpError(404, m);
export const conflict = (m, e) => new HttpError(409, m, e);

export function createContext({ path = ':memory:', now = () => new Date(), env = process.env } = {}) {
  const db = openDb(path);
  // iso() reads ctx.now each call, so the clock can be replaced (tests advance it to check expiry).
  const ctx = { db, now, iso: () => ctx.now().toISOString(), env };
  return ctx;
}

export const SYSTEM = { type: 'system', id: 'venture-os' };
export const userActor = (u) => ({ type: 'user', id: u.id, name: u.name });
export const agentActor = (a) => ({ type: 'agent', id: a.id, name: a.name });
