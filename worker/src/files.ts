// Files (photos and uploads) live in one table, out of the records that point at them.
// With BLOB_SAS_URL set (an Azure Blob container URL with a SAS token, Canada Central), the bytes go to blob
// storage and the row only keeps the key. Without it they stay in the row as a data URL, as before.
import type { Env } from './env';

const MAX = 6_000_000;
const DATA = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

export function isImageDataUrl(v: unknown): v is string { return typeof v === 'string' && v.length < MAX && DATA.test(v); }

function blobUrl(env: Env, key: string) {
  const base = (env as any).BLOB_SAS_URL as string | undefined; if (!base) return null;
  const [u, q] = base.split('?'); return `${u.replace(/\/$/, '')}/${key}?${q ?? ''}`;
}

export async function putFile(env: Env, db: D1Database, dataUrl: string, sample = false): Promise<string> {
  const m = DATA.exec(dataUrl); if (!m || dataUrl.length > MAX) throw new Error('Send a JPEG, PNG or WebP photo under about 4 MB.');
  const [, mime, b64] = m; const bytes = Math.floor(b64.length * 3 / 4);
  const id = `f-${crypto.randomUUID()}`; const now = new Date().toISOString();
  const key = `${now.slice(0, 7)}/${id}`; const url = sample ? null : blobUrl(env, key);
  if (url) {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const r = await fetch(url, { method: 'PUT', headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': mime }, body: bin });
    if (!r.ok) throw new Error(`Couldn't store the photo (${r.status}).`);
    await db.prepare('INSERT INTO files (id,mime,bytes,data,blob_key,sample,created_at) VALUES (?,?,?,?,?,?,?)').bind(id, mime, bytes, '', key, 0, now).run();
  } else {
    await db.prepare('INSERT INTO files (id,mime,bytes,data,blob_key,sample,created_at) VALUES (?,?,?,?,?,?,?)').bind(id, mime, bytes, dataUrl, '', sample ? 1 : 0, now).run();
  }
  return id;
}

export async function getFile(env: Env, db: D1Database, id: string): Promise<{ mime: string; body: Uint8Array } | null> {
  const f = await db.prepare('SELECT mime, data, blob_key FROM files WHERE id=?').bind(id).first<any>(); if (!f) return null;
  if (f.blob_key) {
    const url = blobUrl(env, f.blob_key); if (!url) return null;
    const r = await fetch(url); if (!r.ok) return null;
    return { mime: f.mime, body: new Uint8Array(await r.arrayBuffer()) };
  }
  const m = DATA.exec(f.data); if (!m) return null;
  return { mime: m[1], body: Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)) };
}

/** Base64 of a file, for sending to the AI. */
export async function fileBase64(env: Env, db: D1Database, id: string) {
  const f = await getFile(env, db, id); if (!f) return null;
  let s = ''; for (let i = 0; i < f.body.length; i += 0x8000) s += String.fromCharCode(...f.body.subarray(i, i + 0x8000));
  return { mime: f.mime, data: btoa(s) };
}

export const fileResponse = (f: { mime: string; body: Uint8Array }) => new Response(f.body as unknown as BodyInit, { headers: { 'content-type': f.mime, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
