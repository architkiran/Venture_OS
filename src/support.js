import { z } from 'zod';
import { all, get, run, id, tx } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';

export const TICKET_TRANSITIONS = { new: ['open', 'resolved', 'closed'], open: ['waiting', 'resolved', 'closed'], waiting: ['open', 'resolved', 'closed'], resolved: ['open', 'closed'], closed: ['open'] };

export const TicketInput = z.object({
  subject: z.string().min(3).max(200), body: z.string().min(3).max(8000),
  channel: z.enum(['email', 'form', 'call', 'chat', 'other']),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  customer_id: z.string().optional(), contact_id: z.string().optional(),
});
export const MessageInput = z.object({ body: z.string().min(2).max(8000), author: z.enum(['customer', 'team']).default('team') });

export function createTicket(ctx, actor, ventureId, body) {
  const b = TicketInput.parse(body);
  for (const [k, table] of [['customer_id', 'customers'], ['contact_id', 'contacts']]) {
    if (b[k] && !get(ctx.db, `SELECT 1 x FROM ${table} WHERE id=? AND venture_id=?`, b[k], ventureId)) throw bad(`Unknown ${k.replace('_id', '')} for this venture`);
  }
  return tx(ctx.db, () => {
    const tid = id();
    run(ctx.db, 'INSERT INTO tickets (id,venture_id,customer_id,contact_id,subject,channel,priority,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      tid, ventureId, b.customer_id ?? null, b.contact_id ?? null, b.subject, b.channel, b.priority, actor.id ?? 'system', ctx.iso(), ctx.iso());
    run(ctx.db, 'INSERT INTO ticket_messages (id,ticket_id,venture_id,at,author,author_id,body) VALUES (?,?,?,?,?,?,?)', id(), tid, ventureId, ctx.iso(), 'customer', b.contact_id ?? null, b.body);
    audit(ctx, { actor, venture_id: ventureId, action: 'ticket.created', entity_type: 'ticket', entity_id: tid, detail: { channel: b.channel, priority: b.priority } });
    return { id: tid, status: 'new' };
  });
}

export function addMessage(ctx, actor, ventureId, ticketId, body) {
  const b = MessageInput.parse(body);
  const t = get(ctx.db, 'SELECT * FROM tickets WHERE id=? AND venture_id=?', ticketId, ventureId);
  if (!t) throw notFound('Ticket not found');
  return tx(ctx.db, () => {
    run(ctx.db, 'INSERT INTO ticket_messages (id,ticket_id,venture_id,at,author,author_id,body) VALUES (?,?,?,?,?,?,?)', id(), t.id, ventureId, ctx.iso(), b.author, actor.id ?? null, b.body);
    const first = b.author === 'team' && !t.first_response_at ? ctx.iso() : t.first_response_at;
    const status = b.author === 'customer' && ['waiting', 'resolved'].includes(t.status) ? 'open' : t.status === 'new' && b.author === 'team' ? 'open' : t.status;
    run(ctx.db, 'UPDATE tickets SET first_response_at=?, status=?, updated_at=? WHERE id=?', first, status, ctx.iso(), t.id);
    audit(ctx, { actor, venture_id: ventureId, action: 'ticket.message_added', entity_type: 'ticket', entity_id: t.id, detail: { author: b.author } });
    return { ok: true, status };
  });
}

/**
 * An agent reply is stored as a draft. Nothing in this build can send it, so a person copies it out
 * and marks it sent by hand. That keeps the record honest about what the customer actually received.
 */
export function draftReply(ctx, actor, ventureId, ticketId, body) {
  const t = get(ctx.db, 'SELECT * FROM tickets WHERE id=? AND venture_id=?', ticketId, ventureId);
  if (!t) throw notFound('Ticket not found');
  if (['closed'].includes(t.status)) throw conflict('That ticket is closed');
  const text = String(body?.body ?? '').trim();
  if (text.length < 2) throw bad('A draft reply needs text');
  const mid = id();
  run(ctx.db, 'INSERT INTO ticket_messages (id,ticket_id,venture_id,at,author,author_id,body,is_draft) VALUES (?,?,?,?,?,?,?,1)', mid, t.id, ventureId, ctx.iso(), 'agent', actor.id ?? null, text);
  audit(ctx, { actor, venture_id: ventureId, action: 'ticket.reply_drafted', entity_type: 'ticket', entity_id: t.id, detail: { message_id: mid } });
  return { message_id: mid, is_draft: true, note: 'Stored as a draft. This build cannot send it, so send it yourself and mark it sent.' };
}

export function markSentByHand(ctx, actor, ventureId, messageId) {
  const m = get(ctx.db, 'SELECT * FROM ticket_messages WHERE id=? AND venture_id=?', messageId, ventureId);
  if (!m) throw notFound('Message not found');
  if (!m.is_draft) throw conflict('That message is not a draft');
  const t = get(ctx.db, 'SELECT * FROM tickets WHERE id=?', m.ticket_id);
  run(ctx.db, 'UPDATE ticket_messages SET is_draft=0, sent_by_hand_at=? WHERE id=?', ctx.iso(), m.id);
  run(ctx.db, 'UPDATE tickets SET first_response_at=COALESCE(first_response_at,?), status=?, updated_at=? WHERE id=?', ctx.iso(), t.status === 'new' ? 'open' : t.status, ctx.iso(), t.id);
  audit(ctx, { actor, venture_id: ventureId, action: 'ticket.draft_sent_by_hand', entity_type: 'ticket', entity_id: t.id, detail: { message_id: m.id } });
  return { ok: true };
}

export function setTicketStatus(ctx, actor, ventureId, ticketId, { status, assigned_user_id }) {
  const t = get(ctx.db, 'SELECT * FROM tickets WHERE id=? AND venture_id=?', ticketId, ventureId);
  if (!t) throw notFound('Ticket not found');
  if (status && !(TICKET_TRANSITIONS[t.status] ?? []).includes(status)) throw conflict(`A ticket cannot go from ${t.status} to ${status}`);
  if (status === 'resolved' && !get(ctx.db, `SELECT 1 x FROM ticket_messages WHERE ticket_id=? AND author<>'customer' AND is_draft=0`, t.id)) throw conflict('Reply before resolving, so the record shows the customer heard something');
  if (assigned_user_id && !get(ctx.db, 'SELECT 1 x FROM users WHERE id=?', assigned_user_id)) throw bad('Unknown user');
  run(ctx.db, 'UPDATE tickets SET status=?, assigned_user_id=?, resolved_at=?, updated_at=? WHERE id=?',
    status ?? t.status, assigned_user_id ?? t.assigned_user_id, status === 'resolved' ? ctx.iso() : status === 'open' ? null : t.resolved_at, ctx.iso(), t.id);
  audit(ctx, { actor, venture_id: ventureId, action: `ticket.${status ?? 'assigned'}`, entity_type: 'ticket', entity_id: t.id, detail: { from: t.status, assigned_user_id: assigned_user_id ?? null } });
  return { ok: true, status: status ?? t.status };
}

const hours = (a, b) => (new Date(b) - new Date(a)) / 3600e3;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(1); };

export function supportOverview(ctx, ventureId) {
  const tickets = all(ctx.db, 'SELECT * FROM tickets WHERE venture_id=? ORDER BY updated_at DESC LIMIT 300', ventureId);
  const messages = all(ctx.db, 'SELECT * FROM ticket_messages WHERE venture_id=? ORDER BY at', ventureId);
  for (const t of tickets) t.messages = messages.filter((m) => m.ticket_id === t.id);
  const responded = tickets.filter((t) => t.first_response_at);
  const resolved = tickets.filter((t) => t.resolved_at);
  const open = tickets.filter((t) => !['resolved', 'closed'].includes(t.status));
  const drafts = messages.filter((m) => m.is_draft).length;
  return {
    tickets,
    counts: Object.fromEntries(['new', 'open', 'waiting', 'resolved', 'closed'].map((s) => [s, tickets.filter((t) => t.status === s).length])),
    open_count: open.length, awaiting_first_reply: open.filter((t) => !t.first_response_at).length, pending_drafts: drafts,
    median_first_response_hours: { value: median(responded.map((t) => hours(t.created_at, t.first_response_at))), basis: 'measured', definition: 'Median hours from ticket creation to the first non-customer message that was actually sent.', sample: responded.length },
    median_resolution_hours: { value: median(resolved.map((t) => hours(t.created_at, t.resolved_at))), basis: 'measured', definition: 'Median hours from creation to the resolved mark.', sample: resolved.length },
    notes: [
      drafts ? `${drafts} agent draft(s) are waiting. This build cannot send messages, so a person has to send them and mark them sent.` : null,
      tickets.length ? null : 'No tickets. Tickets are entered here by hand or by an agent; no inbox is connected.',
    ].filter(Boolean),
  };
}
