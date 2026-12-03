// FieldCap tickets into the app while FieldCap is still in use. Two ways in:
//   1. Upload a CSV export (Finance → FieldCap import).
//   2. Email: FieldCap's scheduled export (or a person) sends the CSV to the company's import address; an email relay
//      posts it to /api/inbound/fieldcap/<token>. The token is per company and can be rotated by an owner.
// Re-importing the same FieldCap ticket number updates it. A FieldCap ticket for work the app already ticketed
// (same customer, same truck, same day; or same customer, same day and amount within 2% when FieldCap has no truck)
// is kept for the record but marked as a duplicate, so revenue counts it once (the app's ticket wins).
import { Hono } from 'hono';
import type { Env, User } from '../env';
import { need, DEFAULT_SETTINGS, type Tenant } from './tenant';
import { parseCsv, parseDate } from './importer';
import { logEvent } from './timeline';
import { pushToUser } from '../push';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const fieldcap = new Hono<Ctx>();
const nowIso = () => new Date().toISOString();
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

const COLS: Record<string, string[]> = {
  ticket_no: ['ticket #', 'ticket no', 'ticket number', 'ticket', 'number', 'ticket id'],
  date: ['work date', 'date', 'service date', 'ticket date'],
  customer: ['customer', 'client', 'company', 'operator', 'bill to'],
  unit: ['unit', 'truck', 'unit #', 'equipment', 'asset'],
  service: ['service', 'service type', 'type', 'job type', 'line of business'],
  hours: ['hours', 'hrs', 'total hours'],
  amount: ['subtotal', 'amount', 'total', 'ticket total', 'value'],
  status: ['status', 'state'],
  location: ['location', 'lsd', 'site', 'well'],
  crew: ['crew', 'employee', 'operator name', 'tech', 'driver'],
  description: ['description', 'work', 'notes', 'scope'],
};
function mapHeaders(h: string[]) {
  const lower = h.map(x => x.toLowerCase().trim());
  const out: Record<string, number> = {};
  for (const [k, syn] of Object.entries(COLS)) {
    let i = -1;
    for (const s of syn) { i = lower.findIndex((x, j) => x === s && !Object.values(out).includes(j)); if (i >= 0) break; }
    if (i < 0) for (const s of syn) { i = lower.findIndex((x, j) => x.includes(s) && !Object.values(out).includes(j)); if (i >= 0) break; }
    if (i >= 0) out[k] = i;
  }
  return out;
}

export interface ImportResult { batch_id: string | null; rows: number; added: number; updated: number; duplicates: number; skipped: number; unknown_customers: string[]; unknown_units: string[]; preview: any[] }

export async function importFieldcap(t: Tenant, text: string, meta: { source: 'upload' | 'email'; file?: string; from?: string; subject?: string; actor: string; dryRun?: boolean; sample?: boolean }): Promise<ImportResult> {
  const db = t.db;
  if (text.length > 3_000_000) throw new Error('That file is too big (3 MB max).');
  const all = parseCsv(text.replace(/^﻿/, ''));
  const h = all.findIndex(r => r.filter(Boolean).length >= 3);
  if (h < 0 || all.length - h < 2) throw new Error('No rows found. The first row should be the column names.');
  const map = mapHeaders(all[h]);
  if (map.date == null || map.amount == null || map.customer == null) throw new Error('This doesn’t look like a FieldCap ticket export: it needs date, customer and amount columns.');
  const body = all.slice(h + 1).filter(r => r.some(Boolean));
  const [custs, units, existing] = await Promise.all([
    db.prepare('SELECT id, name FROM customers').all<any>().then(r => r.results),
    db.prepare('SELECT id, unit_no, type FROM units').all<any>().then(r => r.results),
    db.prepare('SELECT id FROM tickets').all<any>().then(r => new Set(r.results.map((x: any) => x.id))),
  ]);
  const custFor = (s: string) => { const n = norm(s); if (!n) return null; return custs.find((c: any) => norm(c.name) === n) ?? custs.find((c: any) => norm(c.name).startsWith(n) || n.startsWith(norm(c.name))) ?? custs.find((c: any) => norm(c.name.split(' ')[0]) === norm(s.split(' ')[0]) && norm(s.split(' ')[0]).length >= 4) ?? null; };
  const unitFor = (s: string) => { const n = norm(s); return n ? units.find((u: any) => norm(u.unit_no) === n) ?? null : null; };
  const get = (r: string[], k: string) => map[k] != null ? (r[map[k]] ?? '').trim() : '';
  const rows: any[] = []; const unknownC = new Set<string>(), unknownU = new Set<string>();
  let skipped = 0;
  for (const r of body) {
    const date = parseDate(get(r, 'date'));
    const amount = Number(get(r, 'amount').replace(/[$,\s]/g, ''));
    const customer = get(r, 'customer');
    if (!date || !Number.isFinite(amount) || !customer) { skipped++; continue; }
    const c = custFor(customer), u = unitFor(get(r, 'unit'));
    if (!c) unknownC.add(customer); if (get(r, 'unit') && !u) unknownU.add(get(r, 'unit'));
    const tno = get(r, 'ticket_no');
    const id = tno ? `fc-${norm(tno).toLowerCase()}` : `fc-${norm(date + customer + get(r, 'unit') + amount).toLowerCase().slice(0, 40)}`;
    rows.push({ id, ticket_no: tno, date, customer, customer_id: c?.id ?? null, unit_no: get(r, 'unit'), unit_id: u?.id ?? null, service: get(r, 'service') || u?.type || '', hours: Number(get(r, 'hours')) || 0, amount, status: get(r, 'status'), location: get(r, 'location'), crew: get(r, 'crew'), description: get(r, 'description') });
  }
  // Duplicates of the app's own tickets.
  const dates = [...new Set(rows.map(r => r.date))];
  const app = dates.length ? (await db.prepare(`SELECT id, number, customer_id, unit_id, work_date, subtotal FROM field_tickets WHERE status<>'void' AND work_date >= ? AND work_date <= ?`).bind(dates.reduce((a, b) => a < b ? a : b), dates.reduce((a, b) => a > b ? a : b)).all<any>()).results : [];
  const used = new Set<string>();
  for (const r of rows) {
    if (!r.customer_id) continue;
    const m = app.find((a: any) => !used.has(a.id) && a.customer_id === r.customer_id && a.work_date === r.date && (r.unit_id ? a.unit_id === r.unit_id : Math.abs(a.subtotal - r.amount) <= 0.02 * Math.max(1, a.subtotal)));
    if (m) { r.dup_of = m.id; r.dup_number = m.number; used.add(m.id); }
  }
  const added = rows.filter(r => !existing.has(r.id)).length, updated = rows.length - added, duplicates = rows.filter(r => r.dup_of).length;
  const preview = rows.slice(0, 200).map(r => ({ ticket_no: r.ticket_no, date: r.date, customer: r.customer, matched_customer: !!r.customer_id, unit: r.unit_no, matched_unit: !!r.unit_id, amount: r.amount, action: r.dup_of ? `Already in the app as ${r.dup_number}: counted once` : existing.has(r.id) ? 'Updates the earlier import' : 'New' }));
  const res: ImportResult = { batch_id: null, rows: rows.length, added, updated, duplicates, skipped, unknown_customers: [...unknownC].slice(0, 20), unknown_units: [...unknownU].slice(0, 20), preview };
  if (meta.dryRun) return res;
  const bid = `ib-${crypto.randomUUID().slice(0, 8)}`; const now = nowIso();
  const st: D1PreparedStatement[] = [db.prepare(`INSERT INTO import_batches (id,kind,source,file,from_addr,subject,rows,added,updated,duplicates,skipped,note,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(bid, 'fieldcap', meta.source, (meta.file ?? '').slice(0, 160), (meta.from ?? '').slice(0, 160), (meta.subject ?? '').slice(0, 200), rows.length, added, updated, duplicates, skipped, unknownC.size ? `Customers not matched: ${[...unknownC].slice(0, 6).join(', ')}` : '', meta.actor, meta.sample ? 1 : 0, now)];
  for (const r of rows) {
    st.push(db.prepare('DELETE FROM tickets WHERE id=?').bind(r.id));
    st.push(db.prepare(`INSERT INTO tickets (id,customer,location,facility_id,crew,work_date,hours,amount,status,description,imported_at,imported_by,ticket_no,unit_no,service,customer_id,unit_id,dup_of,batch_id,sample) VALUES (?,?,?,'',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(r.id, r.customer.slice(0, 160), r.location.slice(0, 160), r.crew.slice(0, 200), r.date, r.hours, r.amount, r.status.slice(0, 40), r.description.slice(0, 1000), now, meta.actor, r.ticket_no.slice(0, 60), r.unit_no.slice(0, 40), r.service.slice(0, 60), r.customer_id, r.unit_id, r.dup_of ?? null, bid, meta.sample ? 1 : 0));
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  await logEvent(db, { kind: 'import', actor: meta.actor, title: `FieldCap import${meta.source === 'email' ? ' by email' : ''}: ${rows.length} tickets`, body: `${added} new · ${updated} updated · ${duplicates} already in the app (counted once)${skipped ? ` · ${skipped} rows skipped` : ''}`, links: [] });
  return { ...res, batch_id: bid };
}

// ---------------- inbound address ----------------
async function inboxToken(t: Tenant): Promise<string | null> {
  const r = await t.db.prepare(`SELECT config FROM connectors WHERE company_id=? AND provider='fieldcap'`).bind(t.company.id).first<any>().catch(() => null);
  try { return JSON.parse(r?.config || '{}').inbound ?? null; } catch { return null; }
}

fieldcap.get('/', async c => {
  const t = need(c, 'import');
  const [batches, counts, token] = await Promise.all([
    t.db.prepare('SELECT * FROM import_batches WHERE kind=? ORDER BY created_at DESC LIMIT 30').bind('fieldcap').all<any>().then(r => r.results),
    t.db.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN dup_of IS NULL THEN amount ELSE 0 END) amount, SUM(CASE WHEN dup_of IS NOT NULL THEN 1 ELSE 0 END) dups, MIN(work_date) first, MAX(work_date) last FROM tickets`).first<any>(),
    can_admin(t) ? inboxToken(t) : Promise.resolve(null),
  ]);
  return c.json({ batches, totals: { tickets: Number(counts?.n) || 0, amount: Math.round(Number(counts?.amount) || 0), duplicates: Number(counts?.dups) || 0, first: counts?.first ?? null, last: counts?.last ?? null }, inbound: token ? { url: `${c.env.APP_URL}/api/inbound/fieldcap/${token}` } : null, can_manage: can_admin(t) });
});
const can_admin = (t: Tenant) => t.role === 'owner';
fieldcap.post('/import', async c => {
  const t = need(c, 'import');
  const b = await c.req.json<{ csv: string; file?: string; preview?: boolean }>();
  return c.json(await importFieldcap(t, String(b.csv ?? ''), { source: 'upload', file: b.file, actor: t.actor, dryRun: !!b.preview }));
});
fieldcap.post('/inbound', async c => {
  const t = need(c, 'admin');
  const token = `${t.company.id}.${crypto.randomUUID().replace(/-/g, '')}`;
  await t.db.prepare('DELETE FROM connectors WHERE company_id=? AND provider=?').bind(t.company.id, 'fieldcap').run();
  await t.db.prepare('INSERT INTO connectors (company_id,provider,status,config,last_sync,note,updated_at) VALUES (?,?,?,?,?,?,?)').bind(t.company.id, 'fieldcap', 'connected', JSON.stringify({ inbound: token }), null, 'FieldCap CSV by email', nowIso()).run();
  await logEvent(t.db, { kind: 'edit', actor: t.actor, title: 'FieldCap import address created (any earlier address stopped working)', links: [] });
  return c.json({ url: `${c.env.APP_URL}/api/inbound/fieldcap/${token}` });
});

/** Public: an email relay posts the forwarded message here. The token is the only key. */
export async function inboundFieldcap(env: Env, token: string, req: Request) {
  const coId = token.split('.')[0];
  const co = await env.DB.prepare('SELECT * FROM companies WHERE id=?').bind(coId).first<any>();
  const db = co ? companyDb(env, co.db_binding) : undefined;
  if (!co || !db) return { status: 404, body: { error: 'Unknown address' } };
  const row = await db.prepare(`SELECT config FROM connectors WHERE company_id=? AND provider='fieldcap'`).bind(co.id).first<any>().catch(() => null);
  let want = ''; try { want = JSON.parse(row?.config || '{}').inbound ?? ''; } catch { /* */ }
  if (!want || want !== token) return { status: 404, body: { error: 'Unknown address' } };
  let settings = DEFAULT_SETTINGS; try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(co.settings || '{}') }; } catch { /* */ }
  const t: Tenant = { company: { id: co.id, name: co.name, timezone: co.timezone }, role: 'owner', personId: null, customerId: null, viewing: null, db, settings, actor: 'FieldCap email' };
  // Accept: raw CSV; JSON {from, subject, attachments:[{filename, content (base64) | text}]}; or multipart form with file fields.
  const ct = req.headers.get('content-type') ?? '';
  const files: { name: string; text: string }[] = []; let from = '', subject = '';
  if (ct.includes('application/json')) {
    const j: any = await req.json().catch(() => ({}));
    from = String(j.from ?? ''); subject = String(j.subject ?? '');
    for (const a of j.attachments ?? []) { const name = String(a.filename ?? a.name ?? 'attachment.csv'); if (!/\.csv$/i.test(name) && !/csv/.test(a.contentType ?? '')) continue; files.push({ name, text: a.text ?? new TextDecoder().decode(Uint8Array.from(atob(String(a.content ?? '')), ch => ch.charCodeAt(0))) }); }
  } else if (ct.includes('multipart/form-data')) {
    const f = await req.formData();
    from = String(f.get('from') ?? f.get('sender') ?? ''); subject = String(f.get('subject') ?? '');
    for (const [, v] of f.entries()) if (typeof v !== 'string' && /\.csv$/i.test((v as File).name)) files.push({ name: (v as File).name, text: await (v as File).text() });
  } else files.push({ name: 'email.csv', text: await req.text() });
  if (!files.length) return { status: 400, body: { error: 'No CSV attachment found.' } };
  const results = [];
  for (const f of files) {
    try { results.push(await importFieldcap(t, f.text, { source: 'email', file: f.name, from, subject, actor: 'FieldCap email' })); }
    catch (e) { results.push({ file: f.name, error: (e as Error).message }); }
  }
  const owners = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','office')`).bind(co.id).all<any>()).results;
  const ok = results.filter((r: any) => !r.error) as ImportResult[];
  for (const o of owners) await pushToUser(env, o.user_id, { title: ok.length ? `FieldCap import: ${ok.reduce((n, r) => n + r.rows, 0)} tickets` : 'FieldCap import failed', body: ok.length ? `${ok.reduce((n, r) => n + r.added, 0)} new · ${ok.reduce((n, r) => n + r.duplicates, 0)} already in the app` : String((results[0] as any).error ?? ''), url: '/finance/fieldcap' }).catch(() => 0);
  return { status: 200, body: { results: results.map((r: any) => r.error ? r : { rows: r.rows, added: r.added, updated: r.updated, duplicates: r.duplicates, skipped: r.skipped }) } };
}
