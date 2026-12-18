import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { all, get, run, id } from './db.js';
import { audit } from './audit.js';
import { bad, notFound, conflict } from './context.js';

export const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

// Types the browser may render in place. Everything else is sent as a download.
// SVG is deliberately absent: it can carry script, and it would run on this origin.
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain', 'text/csv']);

export const filesDir = (ctx) => resolve(ctx.env.VENTURE_OS_FILES || './data/files');
export const maxBytes = (ctx) => Number(ctx.env.VENTURE_OS_MAX_UPLOAD_BYTES) || DEFAULT_MAX_BYTES;

/** The stored name is the row id, never anything the uploader chose, so a filename cannot escape the folder. */
const pathFor = (ctx, fid) => join(filesDir(ctx), `${fid}.bin`);

const cleanName = (raw) => {
  const base = String(raw || 'file').split(/[\\/]/).pop().trim();
  const safe = base.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 180);
  return safe && safe !== '.' && safe !== '..' ? safe : 'file';
};

export function storeFile(ctx, actor, ventureId, { bytes, filename, content_type, document_id = null, note = null }) {
  if (!bytes?.length) throw bad('The upload was empty');
  if (bytes.length > maxBytes(ctx)) throw bad(`That file is larger than the ${Math.round(maxBytes(ctx) / 1024 / 1024)} MB limit`);
  if (document_id && !get(ctx.db, 'SELECT 1 x FROM documents WHERE id=? AND venture_id=?', document_id, ventureId)) throw bad('Unknown document for this venture');
  const name = cleanName(filename);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const existing = get(ctx.db, 'SELECT id, filename FROM files WHERE venture_id=? AND sha256=? AND deleted_at IS NULL', ventureId, sha256);
  const fid = id();
  mkdirSync(filesDir(ctx), { recursive: true });
  writeFileSync(pathFor(ctx, fid), bytes);
  run(ctx.db, 'INSERT INTO files (id,venture_id,document_id,filename,content_type,size_bytes,sha256,note,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    fid, ventureId, document_id, name, String(content_type || 'application/octet-stream').split(';')[0].trim(), bytes.length, sha256, note, actor.id ?? 'system', ctx.iso());
  audit(ctx, { actor, venture_id: ventureId, action: 'file.uploaded', entity_type: 'file', entity_id: fid, detail: { filename: name, size_bytes: bytes.length, sha256 } });
  return { id: fid, filename: name, size_bytes: bytes.length, sha256, duplicate_of: existing ? { id: existing.id, filename: existing.filename } : null };
}

export function readFile(ctx, ventureId, fid) {
  const f = get(ctx.db, 'SELECT * FROM files WHERE id=? AND venture_id=?', fid, ventureId);
  if (!f) throw notFound('File not found');
  if (f.deleted_at) throw conflict('That file was deleted');
  const path = pathFor(ctx, f.id);
  if (!existsSync(path)) throw notFound('The stored copy of that file is missing from disk');
  const bytes = readFileSync(path);
  const actual = createHash('sha256').update(bytes).digest('hex');
  const inline = INLINE_TYPES.has(f.content_type);
  return {
    bytes, filename: f.filename,
    content_type: inline ? f.content_type : 'application/octet-stream',
    disposition: inline ? 'inline' : 'attachment',
    integrity_ok: actual === f.sha256,
    sha256: f.sha256,
  };
}

export function deleteFile(ctx, actor, ventureId, fid, reason) {
  const f = get(ctx.db, 'SELECT * FROM files WHERE id=? AND venture_id=?', fid, ventureId);
  if (!f) throw notFound('File not found');
  if (f.deleted_at) throw conflict('That file is already deleted');
  rmSync(pathFor(ctx, f.id), { force: true });
  run(ctx.db, 'UPDATE files SET deleted_at=?, delete_reason=? WHERE id=?', ctx.iso(), reason ?? null, f.id);
  audit(ctx, { actor, venture_id: ventureId, action: 'file.deleted', entity_type: 'file', entity_id: f.id, detail: { filename: f.filename, reason: reason ?? null } });
  return { ok: true, note: 'The bytes are gone from disk. The record of the file and its checksum stay, so the history still makes sense.' };
}

export function listFiles(ctx, ventureId) {
  const files = all(ctx.db, 'SELECT * FROM files WHERE venture_id=? ORDER BY created_at DESC', ventureId);
  for (const f of files) { f.deleted = !!f.deleted_at; f.on_disk = !f.deleted_at && existsSync(pathFor(ctx, f.id)); }
  const live = files.filter((f) => !f.deleted);
  return {
    files, total_bytes: live.reduce((s, f) => s + f.size_bytes, 0), count: live.length,
    max_upload_bytes: maxBytes(ctx),
    missing_on_disk: live.filter((f) => !f.on_disk).length,
    note: 'Files are stored on this server\u2019s disk, not in the database and not in a cloud bucket. Back them up with the database. Anything that is not an image, a PDF or plain text is sent as a download rather than opened in the browser.',
  };
}
