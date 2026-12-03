// The billing loop: price book → field ticket (phone, works offline) → customer approval (signature on site,
// emailed link, or the portal) → office review with automatic checks → invoice → export to accounting.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { logEvent } from './timeline';
import { km } from './suggest';
import { localToday } from './sample';
import { sendEmail, esc, shell } from '../email';
import { pushToUser } from '../push';
import { publicOrigin } from './calendar';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const T = (c: Context<Ctx>) => c.get('tenant');
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = (n: number) => Math.round(n * 100) / 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const GST = 0.05;
const KINDS = ['equipment', 'labour', 'mileage', 'standby', 'material', 'fee'];
const UOMS = ['hr', 'day', 'km', 'each', 'm3', 'L', 'bbl'];
export const STATUS_LABEL: Record<string, string> = { draft: 'Draft', submitted: 'Waiting on customer', signed: 'Customer approved', approved: 'Ready to invoice', disputed: 'Disputed', invoiced: 'Invoiced', void: 'Void' };
const EDITABLE = ['draft', 'submitted', 'disputed'];
const hoursBetween = (a: string, b: string) => a && b ? Math.max(0, (Date.parse(b + ':00Z') - Date.parse(a + ':00Z')) / 3600_000) : 0;
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);

// ---------------- price book ----------------
export const STANDARD_PRICES: [string, string, string, string, string, number][] = [
  // code, label, kind, unit_type, uom, rate
  ['VAC', 'Vac truck', 'equipment', 'vac', 'hr', 165], ['HYDROVAC', 'Hydrovac', 'equipment', 'hydrovac', 'hr', 235],
  ['PRESSURE', 'Pressure truck', 'equipment', 'pressure', 'hr', 175], ['FLUSHBY', 'Flush-by unit', 'equipment', 'flushby', 'hr', 185],
  ['PICKER', 'Picker truck', 'equipment', 'picker', 'hr', 195], ['TRACTOR', 'Tractor', 'equipment', 'tractor', 'hr', 160],
  ['PICKUP', 'Pickup', 'equipment', 'pickup', 'hr', 85], ['TANK', 'Tank (400 bbl)', 'equipment', 'tank', 'day', 85],
  ['LIGHT', 'Light tower', 'equipment', 'lighttower', 'day', 95],
  ['STBY-VAC', 'Standby: vac truck', 'standby', 'vac', 'hr', 125], ['STBY-HYDRO', 'Standby: hydrovac', 'standby', 'hydrovac', 'hr', 175],
  ['SWAMPER', 'Swamper', 'labour', '', 'hr', 68], ['SUPER', 'Supervisor', 'labour', '', 'hr', 95], ['OT', 'Overtime premium (per person)', 'labour', '', 'hr', 34],
  ['KM', 'Mileage (unit, round trip)', 'mileage', '', 'km', 2.4],
  ['H2S', 'Personal H2S monitor', 'fee', '', 'day', 45], ['ENV', 'Environmental and safety fee', 'fee', '', 'each', 35],
  ['DISPOSAL', 'Fluid disposal', 'material', '', 'm3', 38], ['PADS', 'Absorbent pads (bale)', 'material', '', 'each', 95],
];
export async function ensurePriceBook(db: D1Database, sample = false) {
  const n = (await db.prepare(`SELECT COUNT(*) n FROM price_items WHERE customer_id=''`).first<{ n: number }>())?.n ?? 0;
  if (n > 0) return;
  const now = nowIso();
  await db.batch(STANDARD_PRICES.map(([code, label, kind, ut, uom, rate]) => db.prepare('INSERT INTO price_items (id,customer_id,code,label,kind,unit_type,uom,rate,active,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,?,?)').bind(nid('pi'), '', code, label, kind, ut, uom, rate, sample ? 1 : 0, now)));
}
/** The rates that apply to one customer: their own rows win over the standard rows with the same code. */
export async function priceList(db: D1Database, customerId: string) {
  await ensurePriceBook(db);
  const rows = (await db.prepare(`SELECT * FROM price_items WHERE active=1 AND (customer_id='' OR customer_id=?) ORDER BY kind, code`).bind(customerId).all<any>()).results;
  const out = new Map<string, any>();
  for (const r of rows) if (!out.has(r.code) || r.customer_id) out.set(r.code, { ...r, special: !!r.customer_id });
  return [...out.values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.label.localeCompare(b.label));
}

export const prices = new Hono<Ctx>();
prices.get('/', async c => {
  const t = need(c, 'ops.read'); await ensurePriceBook(t.db);
  const cust = c.req.query('customer') ?? '';
  const [items, customers] = await Promise.all([
    t.db.prepare(`SELECT p.*, c.name customer FROM price_items p LEFT JOIN customers c ON c.id=p.customer_id WHERE p.active=1 ${cust ? 'AND p.customer_id IN (\'\', ?)' : ''} ORDER BY p.customer_id<>'' , c.name, p.kind, p.code`).bind(...(cust ? [cust] : [])).all<any>().then(r => r.results),
    t.db.prepare('SELECT id,name FROM customers ORDER BY name').all<any>().then(r => r.results),
  ]);
  return c.json({ items, customers, kinds: KINDS, uoms: UOMS });
});
prices.post('/', async c => {
  const t = need(c, 'billing'); const b = await c.req.json<any>();
  const code = str(b.code, 24).toUpperCase().replace(/[^A-Z0-9-]/g, ''); const label = str(b.label, 80);
  if (!code || !label) throw new Error('Give the item a code and a name.');
  const rate = money(num(b.rate)); if (rate < 0) throw new Error('Rates can’t be negative.');
  const kind = KINDS.includes(b.kind) ? b.kind : 'equipment', uom = UOMS.includes(b.uom) ? b.uom : 'hr';
  const cust = str(b.customer_id, 40);
  if (b.id) {
    const old = await t.db.prepare('SELECT * FROM price_items WHERE id=?').bind(b.id).first<any>(); if (!old) throw new Error('Not found');
    await t.db.prepare('UPDATE price_items SET code=?,label=?,kind=?,unit_type=?,uom=?,rate=? WHERE id=?').bind(code, label, kind, str(b.unit_type, 30), uom, rate, b.id).run();
    return c.json({ id: b.id });
  }
  const dup = await t.db.prepare('SELECT id FROM price_items WHERE active=1 AND customer_id=? AND code=?').bind(cust, code).first<any>();
  if (dup) throw new Error(`${code} already has a ${cust ? 'rate for this customer' : 'standard rate'}. Edit that one.`);
  const id = nid('pi');
  await t.db.prepare('INSERT INTO price_items (id,customer_id,code,label,kind,unit_type,uom,rate,active,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,0,?)').bind(id, cust, code, label, kind, str(b.unit_type, 30), uom, rate, nowIso()).run();
  return c.json({ id });
});
prices.delete('/:id', async c => { const t = need(c, 'billing'); await t.db.prepare('UPDATE price_items SET active=0 WHERE id=?').bind(c.req.param('id')).run(); return c.json({ ok: true }); });

// ---------------- helpers ----------------
async function nextNumber(db: D1Database, table: 'field_tickets' | 'invoices', prefix: string, start: number) {
  const r = await db.prepare(`SELECT MAX(CAST(SUBSTR(number,${prefix.length + 1}) AS INTEGER)) n FROM ${table} WHERE number LIKE '${prefix}%'`).first<{ n: number }>();
  return `${prefix}${(r?.n ?? start) + 1}`;
}
export async function log(db: D1Database, ticketId: string, actor: string, action: string, detail = '') {
  await db.prepare('INSERT INTO ticket_log (ticket_id,at,actor,action,detail) VALUES (?,?,?,?,?)').bind(ticketId, nowIso(), actor, action, detail.slice(0, 1000)).run();
}
async function retotal(db: D1Database, id: string) {
  const s = (await db.prepare('SELECT COALESCE(SUM(amount),0) s FROM ticket_lines WHERE ticket_id=?').bind(id).first<{ s: number }>())?.s ?? 0;
  const sub = money(s), gst = money(sub * GST);
  await db.prepare('UPDATE field_tickets SET subtotal=?, gst=?, total=?, updated_at=? WHERE id=?').bind(sub, gst, money(sub + gst), nowIso(), id).run();
}
/** Is this person on the crew of the ticket's booking (or job)? Office roles always are. */
async function mayTouch(t: Tenant, tk: any) {
  if (['owner', 'dispatcher', 'office'].includes(t.role)) return true;
  if (t.role !== 'field' || !t.personId) return false;
  if (tk.created_by === t.actor) return true;
  try { if (JSON.parse(tk.crew || '[]').some((x: any) => x.person_id === t.personId)) return true; } catch { /* */ }
  return !!(tk.job_id && await t.db.prepare('SELECT 1 FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.job_id=? AND cr.person_id=?').bind(tk.job_id, t.personId).first());
}

/** A ticket pre-filled from a booking: hours from the board, the truck's rate, each extra crew member, round-trip km. */
export async function draftFromBooking(db: D1Database, bookingId: string) {
  const b = await db.prepare(`SELECT b.*, j.number, j.title, j.scope, j.po, j.customer_id, j.site_id, u.unit_no, u.type, u.yard_id, s.lat, s.lon, s.name site_name, s.lsd, y.lat ylat, y.lon ylon, c.name customer
    FROM bookings b JOIN jobs j ON j.id=b.job_id JOIN units u ON u.id=b.unit_id JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id LEFT JOIN yards y ON y.id=u.yard_id WHERE b.id=?`).bind(bookingId).first<any>();
  if (!b) throw new Error('That booking isn’t on a job.');
  const crew = (await db.prepare('SELECT cr.person_id, cr.role, p.name FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=? ORDER BY cr.role').bind(bookingId).all<any>()).results;
  const list = await priceList(db, b.customer_id);
  const hrs = Math.round(hoursBetween(b.start_at, b.end_at) * 4) / 4;
  const lines: any[] = [];
  const add = (p: any, qty: number, label?: string) => p && lines.push({ price_item_id: p.id, code: p.code, label: label ?? p.label, kind: p.kind, uom: p.uom, qty, rate: p.rate, book_rate: p.rate, amount: money(qty * p.rate) });
  const eq = list.find(p => p.kind === 'equipment' && p.unit_type === b.type);
  add(eq, eq?.uom === 'day' ? 1 : hrs, eq ? `${eq.label} ${b.unit_no}` : undefined);
  for (const p of crew.filter(x => x.role !== 'operator')) add(list.find(x => x.code === (p.role === 'supervisor' ? 'SUPER' : 'SWAMPER')), hrs, `${p.role === 'supervisor' ? 'Supervisor' : 'Swamper'}: ${p.name}`);
  const dist = b.lat != null && b.ylat != null ? Math.round(km({ lat: b.ylat, lon: b.ylon }, { lat: b.lat, lon: b.lon }) * 1.25 * 2) : 0;   // road ≈ 1.25 × straight line
  if (dist > 0) add(list.find(x => x.code === 'KM'), dist);
  if (crew.length) add(list.find(x => x.code === 'H2S'), crew.length, `Personal H2S monitor × ${crew.length}`);
  return {
    booking_id: b.id, job_id: b.job_id, customer_id: b.customer_id, customer: b.customer, site_id: b.site_id, unit_id: b.unit_id, unit_no: b.unit_no,
    work_date: b.start_at.slice(0, 10), start_at: b.start_at, end_at: b.end_at, km: dist, po: b.po ?? '', afe: '', cost_code: '',
    description: [b.title, b.scope].filter(Boolean).join('. ').slice(0, 1200), number: b.number, site: `${b.lsd ?? ''} ${b.site_name ?? ''}`.trim(),
    crew: crew.map(x => ({ person_id: x.person_id, name: x.name, role: x.role })), lines, prices: list,
  };
}

export async function insertTicket(t: Tenant, d: any, clientId: string | null = null) {
  const db = t.db; const now = nowIso();
  for (let tries = 0; tries < 4; tries++) {
    const id = nid('ft'); const number = await nextNumber(db, 'field_tickets', 'FT-', 10000);
    try {
      await db.prepare(`INSERT INTO field_tickets (id,number,client_id,job_id,booking_id,customer_id,site_id,unit_id,work_date,start_at,end_at,km,crew,po,afe,cost_code,description,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?)`)
        .bind(id, number, clientId, d.job_id ?? null, d.booking_id ?? null, d.customer_id, d.site_id ?? null, d.unit_id ?? null, d.work_date, d.start_at ?? '', d.end_at ?? '', num(d.km), JSON.stringify(d.crew ?? []), str(d.po, 60), str(d.afe, 60), str(d.cost_code, 60), str(d.description, 2000), t.actor, now, now).run();
      await writeLines(db, id, d.lines ?? []);
      await log(db, id, t.actor, 'created', d.booking_id ? 'Filled in from the board' : 'Started by hand');
      if (d.job_id) await logEvent(db, { kind: 'ticket_draft', actor: t.actor, title: `Field ticket ${number} started`, links: [['job', d.job_id], ['customer', d.customer_id], ['unit', d.unit_id], ['person', t.personId]] });
      return { id, number };
    } catch (e: any) { if (!/unique|duplicate/i.test(e.message)) throw e; if (clientId) { const ex = await db.prepare('SELECT id, number FROM field_tickets WHERE client_id=?').bind(clientId).first<any>(); if (ex) return ex; } }
  }
  throw new Error('Couldn’t number the ticket. Try again.');
}
async function writeLines(db: D1Database, id: string, lines: any[]) {
  const st = [db.prepare('DELETE FROM ticket_lines WHERE ticket_id=?').bind(id)];
  lines.slice(0, 60).forEach((l, i) => {
    const qty = Math.round(num(l.qty) * 100) / 100, rate = money(num(l.rate));
    if (!str(l.label)) return;
    st.push(db.prepare('INSERT INTO ticket_lines (id,ticket_id,price_item_id,code,label,kind,uom,qty,rate,amount,book_rate,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(nid('tl'), id, l.price_item_id ?? null, str(l.code, 24), str(l.label, 120), KINDS.includes(l.kind) ? l.kind : 'equipment', UOMS.includes(l.uom) ? l.uom : 'hr', qty, rate, money(qty * rate), l.book_rate == null ? null : num(l.book_rate), i));
  });
  await db.batch(st);
  await retotal(db, id);
}
const lineSummary = (ls: any[]) => ls.map(l => `${l.qty} ${l.uom} ${l.label} @ $${l.rate}`).join('; ');

/** What the office should look at before approving. Computed on read so it always reflects the current board. */
async function checks(db: D1Database, tk: any, lines: any[]) {
  const out: { level: 'warn' | 'block'; msg: string }[] = [];
  if (!lines.length) out.push({ level: 'block', msg: 'No line items.' });
  if (tk.booking_id) {
    const b = await db.prepare('SELECT start_at, end_at FROM bookings WHERE id=?').bind(tk.booking_id).first<any>();
    const eq = lines.find(l => l.kind === 'equipment' && l.uom === 'hr');
    if (b && eq) { const booked = hoursBetween(b.start_at, b.end_at); if (Math.abs(eq.qty - booked) > 0.5) out.push({ level: 'warn', msg: `${eq.qty} h billed on the truck, ${booked} h booked on the board.` }); }
    if (!b) out.push({ level: 'warn', msg: 'The booking this ticket came from was removed from the board.' });
  }
  for (const l of lines) if (l.book_rate != null && Math.abs(l.rate - l.book_rate) > 0.009) out.push({ level: 'warn', msg: `${l.label}: $${l.rate} instead of the price book’s $${l.book_rate}.` });
  const cu = await db.prepare('SELECT requires_po FROM customers WHERE id=?').bind(tk.customer_id).first<any>();
  if (cu?.requires_po && !tk.po && !tk.afe) out.push({ level: 'block', msg: 'This customer needs a PO or AFE on every ticket.' });
  if (['submitted', 'draft'].includes(tk.status) && !tk.signature && tk.status === 'submitted' && tk.updated_at < new Date(Date.now() - 3 * 86400_000).toISOString()) out.push({ level: 'warn', msg: 'Waiting on the customer for more than 3 days.' });
  if (tk.job_id) {
    const dup = await db.prepare(`SELECT number FROM field_tickets WHERE job_id=? AND COALESCE(unit_id,'')=COALESCE(?,'') AND work_date=? AND id<>? AND status<>'void' LIMIT 1`).bind(tk.job_id, tk.unit_id, tk.work_date, tk.id).first<any>().catch(() => null);
    if (dup) out.push({ level: 'warn', msg: `Possible duplicate of ${dup.number} (same job, truck and day).` });
    const flha = await db.prepare(`SELECT 1 FROM safety_forms WHERE kind='flha' AND (booking_id=? OR (job_id=? AND form_date=?)) LIMIT 1`).bind(tk.booking_id ?? '-', tk.job_id, tk.work_date).first<any>().catch(() => ({}));
    if (!flha) out.push({ level: 'warn', msg: 'No signed hazard assessment (FLHA) on file for this job that day. Most operators ask for one with the ticket.' });
  }
  return out;
}

async function full(db: D1Database, id: string) {
  const tk = await db.prepare(`SELECT t.*, c.name customer, c.billing_email, c.requires_po, u.unit_no, u.type unit_type, j.number job_number, j.title job_title, s.name site_name, s.lsd, i.number invoice_number
    FROM field_tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN jobs j ON j.id=t.job_id LEFT JOIN sites s ON s.id=t.site_id LEFT JOIN invoices i ON i.id=t.invoice_id WHERE t.id=? OR t.number=?`).bind(id, id).first<any>();
  if (!tk) return null;
  const [lines, photos, history] = await Promise.all([
    db.prepare('SELECT * FROM ticket_lines WHERE ticket_id=? ORDER BY sort').bind(tk.id).all<any>().then(r => r.results),
    db.prepare('SELECT id, caption, created_at FROM ticket_photos WHERE ticket_id=? ORDER BY created_at').bind(tk.id).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM ticket_log WHERE ticket_id=? ORDER BY id DESC').bind(tk.id).all<any>().then(r => r.results),
  ]);
  return { ...tk, crew: JSON.parse(tk.crew || '[]'), lines, photos, history, checks: await checks(db, tk, lines), status_label: STATUS_LABEL[tk.status] };
}
const publicView = (tk: any) => ({ id: tk.id, number: tk.number, customer: tk.customer, work_date: tk.work_date, start_at: tk.start_at, end_at: tk.end_at, unit_no: tk.unit_no, job_number: tk.job_number, job_title: tk.job_title, site: `${tk.lsd ?? ''} ${tk.site_name ?? ''}`.trim(), po: tk.po, afe: tk.afe, cost_code: tk.cost_code, description: tk.description, crew: tk.crew.map((x: any) => ({ name: x.name, role: x.role })), lines: tk.lines.map((l: any) => ({ label: l.label, uom: l.uom, qty: l.qty, rate: l.rate, amount: l.amount })), subtotal: tk.subtotal, gst: tk.gst, total: tk.total, status: tk.status, status_label: tk.status_label, signed_name: tk.signed_name, signed_at: tk.signed_at, signed_via: tk.signed_via, dispute_reason: tk.dispute_reason, photos: tk.photos.map((p: any) => p.id), invoice_number: tk.invoice_number });

async function markJob(db: D1Database, jobId: string | null, status: 'ticketed' | 'invoiced') {
  if (!jobId) return;
  const rank = ['requested', 'scheduled', 'dispatched', 'on_site', 'complete', 'ticketed', 'invoiced'];
  const j = await db.prepare('SELECT status FROM jobs WHERE id=?').bind(jobId).first<any>();
  if (j && rank.indexOf(j.status) < rank.indexOf(status)) await db.prepare('UPDATE jobs SET status=?, updated_at=? WHERE id=?').bind(status, nowIso(), jobId).run();
}
async function setSigned(db: D1Database, tk: any, name: string, data: string, via: string, actor: string) {
  if (!name) throw new Error('Type the name of the person approving.');
  if (data && !/^data:image\/(png|jpeg);base64,/.test(data)) throw new Error('Bad signature image.');
  if (data.length > 300_000) throw new Error('Signature image is too large.');
  await db.prepare(`UPDATE field_tickets SET status='signed', signed_name=?, signature=?, signed_at=?, signed_via=?, dispute_reason='', updated_at=? WHERE id=?`).bind(str(name, 80), data, nowIso(), via, nowIso(), tk.id).run();
  await log(db, tk.id, actor, 'customer approved', `${str(name, 80)} · ${via === 'onsite' ? 'signed on site' : via === 'email' ? 'approved from the emailed link' : 'approved in the customer portal'}`);
  await markJob(db, tk.job_id, 'ticketed');
  if (tk.job_id) await logEvent(db, { kind: 'ticket', actor, title: `Field ticket ${tk.number} approved by ${str(name, 80)}`, body: `$${tk.total.toFixed(2)} · ${via === 'onsite' ? 'signed on site' : via === 'email' ? 'approved by email' : 'approved in the portal'}`, links: [['job', tk.job_id], ['customer', tk.customer_id]] });
}

// ---------------- tickets (signed-in staff) ----------------
export const tickets = new Hono<Ctx>();

tickets.get('/', async c => {
  const t = need(c, 'ops.read'); const db = t.db;
  const status = c.req.query('status') ?? '', q = str(c.req.query('q'), 60), cust = c.req.query('customer') ?? '';
  const where: string[] = [], args: unknown[] = [];
  if (status) { where.push('t.status=?'); args.push(status); } else where.push(`t.status<>'void'`);
  if (cust) { where.push('t.customer_id=?'); args.push(cust); }
  if (q) { where.push('(UPPER(t.number) LIKE ? OR UPPER(c.name) LIKE ? OR UPPER(COALESCE(j.number,\'\')) LIKE ? OR UPPER(t.po) LIKE ? OR UPPER(COALESCE(u.unit_no,\'\')) LIKE ?)'); const p = `%${q.toUpperCase()}%`; args.push(p, p, p, p, p); }
  if (t.role === 'field') { where.push(`(t.created_by=? OR t.crew LIKE ?)`); args.push(t.actor, `%${t.personId ?? '~none~'}%`); }
  const rows = (await db.prepare(`SELECT t.id,t.number,t.status,t.work_date,t.total,t.po,t.afe,t.signed_name,t.signed_via,t.customer_id,t.job_id,t.booking_id,t.unit_id,t.updated_at,t.created_by,t.invoice_id,c.name customer,u.unit_no,j.number job_number,(SELECT COUNT(*) FROM ticket_lines l WHERE l.ticket_id=t.id) nlines
    FROM field_tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN jobs j ON j.id=t.job_id WHERE ${where.join(' AND ')} ORDER BY t.work_date DESC, t.number DESC LIMIT 400`).bind(...args).all<any>()).results;
  // Cheap checks for the list (the full set runs on the ticket page).
  const bk = rows.filter(r => r.booking_id).map(r => r.booking_id);
  const booked = bk.length ? (await db.prepare(`SELECT id, start_at, end_at FROM bookings WHERE id IN (${bk.map(() => '?').join(',')})`).bind(...bk).all<any>()).results : [];
  const eq = rows.length ? (await db.prepare(`SELECT ticket_id, qty FROM ticket_lines WHERE kind='equipment' AND uom='hr' AND ticket_id IN (${rows.map(() => '?').join(',')})`).bind(...rows.map(r => r.id)).all<any>()).results : [];
  const rateOff = rows.length ? new Set((await db.prepare(`SELECT DISTINCT ticket_id FROM ticket_lines WHERE book_rate IS NOT NULL AND ABS(rate-book_rate)>0.009 AND ticket_id IN (${rows.map(() => '?').join(',')})`).bind(...rows.map(r => r.id)).all<any>()).results.map(r => r.ticket_id)) : new Set();
  const out = rows.map(r => {
    const flags: string[] = [];
    if (!r.nlines) flags.push('No line items');
    const b = booked.find(x => x.id === r.booking_id), e = eq.find(x => x.ticket_id === r.id);
    if (b && e && Math.abs(e.qty - hoursBetween(b.start_at, b.end_at)) > 0.5) flags.push('Hours differ from the board');
    if (rateOff.has(r.id)) flags.push('Rate changed');
    return { ...r, flags, status_label: STATUS_LABEL[r.status] };
  });
  const counts = Object.fromEntries((await db.prepare(`SELECT status, COUNT(*) n, COALESCE(SUM(total),0) v FROM field_tickets ${t.role === 'field' ? 'WHERE created_by=? OR crew LIKE ?' : ''} GROUP BY status`).bind(...(t.role === 'field' ? [t.actor, `%${t.personId ?? '~none~'}%`] : [])).all<any>()).results.map(r => [r.status, { n: r.n, v: r.v }]));
  return c.json({ tickets: out, counts, labels: STATUS_LABEL });
});

/** Work done but never ticketed: the money that leaks. One row per truck per job. */
export async function unbilledWork(db: D1Database, today: string) {
  const rows = (await db.prepare(`SELECT b.id booking_id, b.start_at, b.end_at, j.id job_id, j.number, j.title, j.status, c.name customer, c.id customer_id, u.unit_no, u.type
    FROM bookings b JOIN jobs j ON j.id=b.job_id JOIN customers c ON c.id=j.customer_id JOIN units u ON u.id=b.unit_id
    WHERE b.kind='job' AND b.start_at < ? AND j.status IN ('on_site','complete','ticketed','dispatched')
      AND NOT EXISTS (SELECT 1 FROM field_tickets ft WHERE ft.booking_id=b.id AND ft.status<>'void')
      AND NOT EXISTS (SELECT 1 FROM field_tickets ft WHERE ft.job_id=j.id AND ft.unit_id=b.unit_id AND ft.work_date=SUBSTR(b.start_at,1,10) AND ft.status<>'void')
    ORDER BY b.start_at DESC LIMIT 200`).bind(today + 'T23:59').all<any>()).results;
  const books = new Map<string, any[]>();
  const list = await Promise.all(rows.map(async r => {
    if (!books.has(r.customer_id)) books.set(r.customer_id, await priceList(db, r.customer_id));
    const eq = books.get(r.customer_id)!.find(x => x.kind === 'equipment' && x.unit_type === r.type); const h = hoursBetween(r.start_at, r.end_at);
    return { ...r, hours: h, est: eq ? money((eq.uom === 'day' ? 1 : h) * eq.rate) : 0 };
  }));
  return { rows: list, total: money(list.reduce((s, r) => s + r.est, 0)) };
}
tickets.get('/unbilled', async c => { const t = need(c, 'tickets.approve'); return c.json(await unbilledWork(t.db, localToday(t.company.timezone))); });

/** Billing facts for the owner's home screen and brief. */
export async function billingFacts(db: D1Database, today: string) {
  const un = await unbilledWork(db, today);
  const stale = new Date(Date.now() - 3 * 86400_000).toISOString();
  const [byStatus, disputed, waiting, overdue] = await Promise.all([
    db.prepare(`SELECT status, COUNT(*) n, COALESCE(SUM(total),0) v FROM field_tickets WHERE status<>'void' GROUP BY status`).all<any>().then(r => r.results),
    db.prepare(`SELECT t.id, t.number, t.total, t.dispute_reason, c.name customer FROM field_tickets t JOIN customers c ON c.id=t.customer_id WHERE t.status='disputed' ORDER BY t.updated_at DESC LIMIT 5`).all<any>().then(r => r.results),
    db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM field_tickets WHERE status='submitted' AND updated_at < ?`).bind(stale).first<any>(),
    db.prepare(`SELECT i.id, i.number, i.total, i.due_date, c.name customer FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='sent' AND i.due_date < ? ORDER BY i.due_date LIMIT 5`).bind(today).all<any>().then(r => r.results),
  ]);
  const st = (k: string) => byStatus.find(r => r.status === k) ?? { n: 0, v: 0 };
  return {
    unbilled: { n: un.rows.length, value: un.total, top: un.rows.slice(0, 4).map(r => ({ booking_id: r.booking_id, job_id: r.job_id, number: r.number, customer: r.customer, unit_no: r.unit_no, day: r.start_at.slice(0, 10), est: r.est })) },
    toReview: { n: st('signed').n, value: money(st('signed').v) }, readyToInvoice: { n: st('approved').n, value: money(st('approved').v) },
    withCrew: { n: st('draft').n, value: money(st('draft').v) }, waitingOnCustomer: { n: st('submitted').n, stale: waiting?.n ?? 0 },
    disputed, overdueInvoices: overdue,
  };
}

/** What was ticketed and invoiced, by customer, over a date range. Feeds Ask ("what did we bill X last month?"). */
tickets.get('/summary', async c => {
  const t = need(c, 'billing'); const db = t.db; const today = localToday(t.company.timezone);
  const from = DAY.test(c.req.query('from') ?? '') ? c.req.query('from')! : today.slice(0, 8) + '01';
  const to = DAY.test(c.req.query('to') ?? '') ? c.req.query('to')! : today;
  const q = str(c.req.query('customer'), 80);
  const cust = q ? (await db.prepare(`SELECT id, name FROM customers WHERE id=? OR UPPER(name) LIKE ? ORDER BY name LIMIT 1`).bind(q, `%${q.toUpperCase()}%`).first<any>()) : null;
  if (q && !cust) throw new Error(`No customer matches “${q}”.`);
  const cf = cust ? ' AND t.customer_id=?' : '', ca = cust ? [cust.id] : [];
  const [tks, invs, lines] = await Promise.all([
    db.prepare(`SELECT t.number, t.work_date, t.status, t.total, t.subtotal, t.po, t.afe, t.signed_name, c.name customer, u.unit_no, j.number job, i.number invoice FROM field_tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN jobs j ON j.id=t.job_id LEFT JOIN invoices i ON i.id=t.invoice_id WHERE t.status<>'void' AND t.work_date BETWEEN ? AND ?${cf} ORDER BY t.work_date`).bind(from, to, ...ca).all<any>().then(r => r.results),
    db.prepare(`SELECT i.number, i.issue_date, i.due_date, i.status, i.total, i.po, c.name customer FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status<>'void' AND i.issue_date BETWEEN ? AND ?${cust ? ' AND i.customer_id=?' : ''} ORDER BY i.issue_date`).bind(from, to, ...ca).all<any>().then(r => r.results),
    db.prepare(`SELECT l.kind, COALESCE(NULLIF(l.code,''), l.label) item, MIN(l.label) example, l.uom, SUM(l.qty) qty, SUM(l.amount) amount FROM ticket_lines l JOIN field_tickets t ON t.id=l.ticket_id WHERE t.status<>'void' AND t.work_date BETWEEN ? AND ?${cf} GROUP BY l.kind, COALESCE(NULLIF(l.code,''), l.label), l.uom ORDER BY amount DESC LIMIT 25`).bind(from, to, ...ca).all<any>().then(r => r.results),
  ]);
  const byCust = new Map<string, any>();
  for (const x of tks) { const r = byCust.get(x.customer) ?? { customer: x.customer, tickets: 0, ticketed: 0, invoiced: 0, approved_not_invoiced: 0, waiting_or_draft: 0, disputed: 0 }; r.tickets++; r.ticketed += x.total; if (x.status === 'invoiced') r.invoiced += x.total; else if (x.status === 'approved' || x.status === 'signed') r.approved_not_invoiced += x.total; else if (x.status === 'disputed') r.disputed += x.total; else r.waiting_or_draft += x.total; byCust.set(x.customer, r); }
  const round = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? money(v) : v]));
  return c.json({
    from, to, customer: cust?.name ?? 'all customers', amounts_include_gst: true,
    totals: round({ ticketed: tks.reduce((s, x) => s + x.total, 0), invoiced_in_range: invs.reduce((s, x) => s + x.total, 0), paid: invs.filter(x => x.status === 'paid').reduce((s, x) => s + x.total, 0), outstanding: invs.filter(x => x.status === 'sent').reduce((s, x) => s + x.total, 0) }),
    by_customer: [...byCust.values()].map(round).sort((a: any, b: any) => b.ticketed - a.ticketed),
    by_item: lines.map(l => ({ ...l, amount: money(l.amount) })),
    invoices: invs, tickets: tks.slice(-60),
  });
});

tickets.get('/draft/:bookingId', async c => { need(c, 'tickets.write'); return c.json(await draftFromBooking(T(c).db, c.req.param('bookingId'))); });

tickets.post('/from-booking', async c => {
  const t = need(c, 'tickets.write'); const { booking_id } = await c.req.json<{ booking_id: string }>();
  const ex = await t.db.prepare(`SELECT id, number FROM field_tickets WHERE booking_id=? AND status<>'void' ORDER BY created_at LIMIT 1`).bind(booking_id).first<any>();
  if (ex) return c.json({ ...ex, existing: true });
  const d = await draftFromBooking(t.db, booking_id);
  if (!(await mayTouch(t, { crew: JSON.stringify(d.crew), job_id: d.job_id }))) throw Object.assign(new Error('Only the crew on this job can start its ticket.'), { status: 403 });
  return c.json(await insertTicket(t, d));
});

tickets.post('/', async c => {
  const t = need(c, 'tickets.approve'); const b = await c.req.json<any>();
  if (!b.customer_id) throw new Error('Pick a customer.'); if (!DAY.test(b.work_date ?? '')) throw new Error('Pick the work date.');
  return c.json(await insertTicket(t, { ...b, lines: [] }));
});

/** One call from a phone that was offline: create-or-update by client_id, with lines, photos and a signature. */
tickets.post('/sync', async c => {
  const t = need(c, 'tickets.write'); const db = t.db; const b = await c.req.json<any>();
  const clientId = str(b.client_id, 60); if (!clientId) throw new Error('Missing client id');
  let tk = await db.prepare('SELECT * FROM field_tickets WHERE client_id=?').bind(clientId).first<any>();
  if (!tk && b.booking_id) tk = await db.prepare(`SELECT * FROM field_tickets WHERE booking_id=? AND status<>'void' ORDER BY created_at LIMIT 1`).bind(b.booking_id).first<any>();
  let id: string;
  if (!tk) {
    const base = b.booking_id ? await draftFromBooking(db, b.booking_id) : null;
    const d = { ...(base ?? {}), ...b.ticket, lines: b.lines ?? base?.lines ?? [] };
    if (!d.customer_id || !DAY.test(d.work_date ?? '')) throw new Error('Ticket is missing its customer or date.');
    if (!(await mayTouch(t, { crew: JSON.stringify(d.crew ?? []), job_id: d.job_id }))) throw Object.assign(new Error('Only the crew on this job can write its ticket.'), { status: 403 });
    id = (await insertTicket(t, d, clientId)).id;
    await log(db, id, t.actor, 'synced', 'Written offline on the phone, uploaded when signal came back');
  } else {
    id = tk.id;
    if (!(await mayTouch(t, tk))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
    if (!EDITABLE.includes(tk.status)) return c.json({ id, number: tk.number, skipped: `Already ${STATUS_LABEL[tk.status].toLowerCase()}; offline changes not applied.` });
    const x = b.ticket ?? {};
    await db.prepare('UPDATE field_tickets SET start_at=?, end_at=?, km=?, po=?, afe=?, cost_code=?, description=?, client_id=COALESCE(client_id, ?), updated_at=? WHERE id=?').bind(x.start_at ?? tk.start_at, x.end_at ?? tk.end_at, num(x.km ?? tk.km), str(x.po ?? tk.po, 60), str(x.afe ?? tk.afe, 60), str(x.cost_code ?? tk.cost_code, 60), str(x.description ?? tk.description, 2000), clientId, nowIso(), id).run();
    if (Array.isArray(b.lines)) await writeLines(db, id, b.lines);
    await log(db, id, t.actor, 'synced', 'Offline changes uploaded');
  }
  for (const p of (b.photos ?? []).slice(0, 8)) if (typeof p === 'string' && p.startsWith('data:image/') && p.length < 900_000) await db.prepare('INSERT INTO ticket_photos (id,ticket_id,data,caption,created_at) VALUES (?,?,?,?,?)').bind(nid('tp'), id, p, '', nowIso()).run();
  if (b.signature?.name) { const fresh = await full(db, id); await setSigned(db, fresh, str(b.signature.name, 80), b.signature.data ?? '', 'onsite', t.actor); }
  const out = await db.prepare('SELECT id, number, status FROM field_tickets WHERE id=?').bind(id).first<any>();
  return c.json(out);
});

tickets.get('/export.csv', async c => {
  const t = need(c, 'billing'); const status = c.req.query('status') ?? '';
  const rows = (await t.db.prepare(`SELECT t.number, t.work_date, t.status, c.name customer, j.number job, u.unit_no, t.po, t.afe, t.cost_code, l.code, l.label, l.qty, l.uom, l.rate, l.amount, t.signed_name, t.signed_at
    FROM field_tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN jobs j ON j.id=t.job_id LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN ticket_lines l ON l.ticket_id=t.id
    WHERE t.status<>'void' ${status ? 'AND t.status=?' : ''} ORDER BY t.work_date, t.number, l.sort`).bind(...(status ? [status] : [])).all<any>()).results;
  return csv(c, `field-tickets-${localToday(t.company.timezone)}.csv`, ['Ticket', 'Date', 'Status', 'Customer', 'Job', 'Unit', 'PO', 'AFE', 'Cost code', 'Item', 'Description', 'Qty', 'UOM', 'Rate', 'Amount', 'Approved by', 'Approved at'], rows.map(r => [r.number, r.work_date, STATUS_LABEL[r.status], r.customer, r.job, r.unit_no, r.po, r.afe, r.cost_code, r.code, r.label, r.qty, r.uom, r.rate, r.amount, r.signed_name, r.signed_at]));
});

tickets.post('/batch-approve', async c => {
  const t = need(c, 'tickets.approve'); const { ids } = await c.req.json<{ ids: string[] }>();
  let ok = 0; const skipped: string[] = [];
  for (const id of (ids ?? []).slice(0, 200)) {
    const tk = await full(t.db, id); if (!tk) continue;
    if (!['signed', 'submitted'].includes(tk.status) || tk.checks.some((x: any) => x.level === 'block')) { skipped.push(tk.number); continue; }
    await approve(t, tk); ok++;
  }
  return c.json({ approved: ok, skipped });
});
async function approve(t: Tenant, tk: any) {
  await t.db.prepare(`UPDATE field_tickets SET status='approved', approved_by=?, approved_at=?, updated_at=? WHERE id=?`).bind(t.actor, nowIso(), nowIso(), tk.id).run();
  await log(t.db, tk.id, t.actor, 'approved for invoicing', tk.status === 'submitted' ? 'Approved by the office without a customer signature' : '');
  await markJob(t.db, tk.job_id, 'ticketed');
}

tickets.get('/:id', async c => {
  const t = need(c, 'ops.read'); const tk = await full(t.db, c.req.param('id'));
  if (!tk) throw Object.assign(new Error('Ticket not found'), { status: 404 });
  if (t.role === 'field' && !(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  const prices = await priceList(t.db, tk.customer_id);
  const { signature, approval_token, ...rest } = tk;
  return c.json({ ...rest, has_signature: !!signature, signature: signature || null, approval_link: approval_token ? `/approve/${approval_token}` : null, prices, can: { edit: EDITABLE.includes(tk.status) || (['signed', 'approved'].includes(tk.status) && ['owner', 'office', 'dispatcher'].includes(t.role)), approve: ['owner', 'office', 'dispatcher'].includes(t.role), bill: ['owner', 'office'].includes(t.role) } });
});

tickets.put('/:id', async c => {
  const t = need(c, 'tickets.write'); const db = t.db;
  const tk = await full(db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (!(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  const office = ['owner', 'office', 'dispatcher'].includes(t.role);
  if (!EDITABLE.includes(tk.status) && !(office && ['signed', 'approved'].includes(tk.status))) throw new Error(`This ticket is ${STATUS_LABEL[tk.status].toLowerCase()} and can’t be changed.`);
  const b = await c.req.json<any>();
  const changes: string[] = [];
  const f = (k: string, label: string, v: unknown) => { if (v !== undefined && String(v) !== String(tk[k] ?? '')) changes.push(`${label}: ${tk[k] || '—'} → ${v || '—'}`); };
  f('po', 'PO', b.po); f('afe', 'AFE', b.afe); f('cost_code', 'Cost code', b.cost_code); f('start_at', 'Start', b.start_at); f('end_at', 'End', b.end_at); f('km', 'km', b.km);
  if (b.description !== undefined && b.description !== tk.description) changes.push('Description edited');
  await db.prepare('UPDATE field_tickets SET po=?, afe=?, cost_code=?, description=?, start_at=?, end_at=?, km=?, updated_at=? WHERE id=?')
    .bind(str(b.po ?? tk.po, 60), str(b.afe ?? tk.afe, 60), str(b.cost_code ?? tk.cost_code, 60), str(b.description ?? tk.description, 2000), b.start_at ?? tk.start_at, b.end_at ?? tk.end_at, num(b.km ?? tk.km), nowIso(), tk.id).run();
  if (Array.isArray(b.lines)) {
    const before = lineSummary(tk.lines), after = lineSummary(b.lines.map((l: any) => ({ ...l, qty: Math.round(num(l.qty) * 100) / 100, rate: money(num(l.rate)) })));
    if (before !== after) { await writeLines(db, tk.id, b.lines); changes.push(`Lines: ${after || 'none'}`); }
  }
  if (changes.length) {
    await log(db, tk.id, t.actor, 'edited', changes.join('\n'));
    // A change after the customer approved voids that approval: they approved different numbers.
    if (['signed', 'approved'].includes(tk.status)) {
      await db.prepare(`UPDATE field_tickets SET status='draft', signed_name='', signature='', signed_at='', signed_via='', approved_by='', approved_at='' WHERE id=?`).bind(tk.id).run();
      await log(db, tk.id, t.actor, 'approval cleared', 'The ticket changed after the customer approved it, so it needs approving again.');
    }
  }
  return c.json({ ok: true, changed: changes.length });
});

tickets.post('/:id/photos', async c => {
  const t = need(c, 'tickets.write'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (!(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  const { data, caption } = await c.req.json<{ data: string; caption?: string }>();
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(data ?? '') || data.length > 900_000) throw new Error('Photo must be an image under about 650 KB.');
  if (tk.photos.length >= 12) throw new Error('12 photos per ticket is the limit.');
  const id = nid('tp'); await t.db.prepare('INSERT INTO ticket_photos (id,ticket_id,data,caption,created_at) VALUES (?,?,?,?,?)').bind(id, tk.id, data, str(caption, 120), nowIso()).run();
  await log(t.db, tk.id, t.actor, 'photo added', str(caption, 120));
  return c.json({ id });
});
tickets.get('/:id/photos/:pid', async c => {
  const t = need(c, 'ops.read'); const p = await t.db.prepare('SELECT data FROM ticket_photos WHERE id=? AND ticket_id=?').bind(c.req.param('pid'), c.req.param('id')).first<any>();
  if (!p) return c.text('Not found', 404);
  return imgResponse(p.data);
});
tickets.delete('/:id/photos/:pid', async c => {
  const t = need(c, 'tickets.write'); const tk = await full(t.db, c.req.param('id')); if (!tk || !EDITABLE.includes(tk.status)) throw new Error('Can’t change this ticket.');
  if (!(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  await t.db.prepare('DELETE FROM ticket_photos WHERE id=? AND ticket_id=?').bind(c.req.param('pid'), tk.id).run(); await log(t.db, tk.id, t.actor, 'photo removed');
  return c.json({ ok: true });
});

tickets.post('/:id/copy', async c => {
  const t = need(c, 'tickets.write'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (!(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  const { date } = await c.req.json<{ date?: string }>().catch(() => ({} as { date?: string }));
  const day = date && DAY.test(date) ? date : addDays(tk.work_date, 1);
  const shift = (iso: string) => iso ? day + iso.slice(10) : '';
  const prices = await priceList(t.db, tk.customer_id);
  const r = await insertTicket(t, { ...tk, booking_id: null, work_date: day, start_at: shift(tk.start_at), end_at: shift(tk.end_at), lines: tk.lines.map((l: any) => ({ ...l, rate: prices.find(p => p.code === l.code)?.rate ?? l.rate, book_rate: prices.find(p => p.code === l.code)?.rate ?? l.book_rate })) });
  await log(t.db, r.id, t.actor, 'copied', `From ${tk.number}`);
  return c.json(r);
});

tickets.post('/:id/sign', async c => {
  const t = need(c, 'tickets.write'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (!(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  if (!EDITABLE.includes(tk.status)) throw new Error(`Already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  if (!tk.lines.length) throw new Error('Add at least one line before the customer signs.');
  const { name, data } = await c.req.json<{ name: string; data: string }>();
  if (!data) throw new Error('Have the customer sign in the box.');
  await setSigned(t.db, tk, str(name, 80), data, 'onsite', t.actor);
  await tellOffice(c.env, t, `Ticket ${tk.number} signed`, `${tk.customer} · $${tk.total.toFixed(2)} · ${str(name, 40)}`, `/tickets/${tk.id}`);
  return c.json({ ok: true });
});

tickets.post('/:id/submit', async c => {
  const t = need(c, 'tickets.write'); const db = t.db; const tk = await full(db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (!(await mayTouch(t, { ...tk, crew: JSON.stringify(tk.crew) }))) throw Object.assign(new Error('Not your ticket.'), { status: 403 });
  if (!EDITABLE.includes(tk.status)) throw new Error(`Already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  if (!tk.lines.length) throw new Error('Add at least one line first.');
  const { email } = await c.req.json<{ email?: string }>().catch(() => ({} as { email?: string }));
  const to = str(email, 120);
  if (to && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('That email address doesn’t look right.');
  const token = `${t.company.id}~${crypto.randomUUID().replace(/-/g, '')}`;
  await db.prepare(`UPDATE field_tickets SET status='submitted', approval_token=?, approval_email=?, updated_at=? WHERE id=?`).bind(token, to, nowIso(), tk.id).run();
  const origin = publicOrigin(c.req.url); const link = `${origin}/approve/${encodeURIComponent(token)}`;
  let emailed = false, emailError = '';
  if (to && c.env.MAIL_FROM && !t.viewing) {
    try {
      await sendEmail(c.env, [to], `Field ticket ${tk.number} from ${t.company.name}: please approve`,
        shell(`Field ticket ${tk.number}`, `<p>${esc(t.company.name)} sent you field ticket <b>${esc(tk.number)}</b> for ${esc(tk.work_date)}${tk.unit_no ? `, unit ${esc(tk.unit_no)}` : ''}${tk.job_number ? `, job ${esc(tk.job_number)}` : ''}.</p><p>Total <b>$${tk.total.toFixed(2)}</b> including GST.</p><p><a href="${esc(link)}" style="display:inline-block;background:#1d1b16;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Review and approve</a></p><p style="color:#777;font-size:12px">You can approve or dispute it from that page. No sign-in needed.</p>`),
        `${t.company.name} sent you field ticket ${tk.number} (${tk.work_date}), total $${tk.total.toFixed(2)}. Review and approve: ${link}`);
      emailed = true;
    } catch (e: any) { emailError = e.message.slice(0, 120); }
  }
  await log(db, tk.id, t.actor, 'sent for approval', to ? (emailed ? `Emailed to ${to}` : `Link made for ${to}${emailError ? ' (email failed)' : ''}`) : 'Waiting on the customer in their portal');
  return c.json({ ok: true, link, emailed, emailError });
});

tickets.post('/:id/approve', async c => {
  const t = need(c, 'tickets.approve'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (!['signed', 'submitted', 'draft', 'disputed'].includes(tk.status)) throw new Error(`Already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  const block = tk.checks.find((x: any) => x.level === 'block'); if (block) throw new Error(block.msg);
  await approve(t, tk); return c.json({ ok: true });
});
tickets.post('/:id/dispute', async c => {
  const t = need(c, 'tickets.approve'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (['invoiced', 'void'].includes(tk.status)) throw new Error(`Already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  const { reason } = await c.req.json<{ reason: string }>();
  await t.db.prepare(`UPDATE field_tickets SET status='disputed', dispute_reason=?, updated_at=? WHERE id=?`).bind(str(reason, 500), nowIso(), tk.id).run();
  await log(t.db, tk.id, t.actor, 'disputed', str(reason, 500)); return c.json({ ok: true });
});
tickets.post('/:id/reopen', async c => {
  const t = need(c, 'tickets.approve'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (['invoiced'].includes(tk.status)) throw new Error('It’s on an invoice. Void the invoice first.');
  await t.db.prepare(`UPDATE field_tickets SET status='draft', approved_by='', approved_at='', updated_at=? WHERE id=?`).bind(nowIso(), tk.id).run();
  await log(t.db, tk.id, t.actor, 'reopened', `Was ${STATUS_LABEL[tk.status].toLowerCase()}`); return c.json({ ok: true });
});
tickets.post('/:id/void', async c => {
  const t = need(c, 'tickets.approve'); const tk = await full(t.db, c.req.param('id')); if (!tk) throw new Error('Ticket not found');
  if (tk.status === 'invoiced') throw new Error('It’s on an invoice. Void the invoice first.');
  const { reason } = await c.req.json<{ reason?: string }>().catch(() => ({} as { reason?: string }));
  await t.db.prepare(`UPDATE field_tickets SET status='void', updated_at=? WHERE id=?`).bind(nowIso(), tk.id).run();
  await log(t.db, tk.id, t.actor, 'voided', str(reason, 300)); return c.json({ ok: true });
});

async function tellOffice(env: Env, t: Tenant, title: string, body: string, url: string) {
  if (t.viewing) return;
  const rows = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','office')`).bind(t.company.id).all<any>()).results;
  for (const r of rows) await pushToUser(env, r.user_id, { title, body, url }).catch(() => 0);
}

// ---------------- invoices ----------------
export const invoices = new Hono<Ctx>();
invoices.get('/', async c => {
  const t = need(c, 'billing');
  const [list, ready] = await Promise.all([
    t.db.prepare(`SELECT i.*, c.name customer, (SELECT COUNT(*) FROM field_tickets ft WHERE ft.invoice_id=i.id) ntickets FROM invoices i JOIN customers c ON c.id=i.customer_id ORDER BY i.issue_date DESC, i.number DESC LIMIT 300`).all<any>().then(r => r.results),
    t.db.prepare(`SELECT t.id, t.number, t.work_date, t.total, t.po, t.afe, t.customer_id, c.name customer, u.unit_no, j.number job_number FROM field_tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN jobs j ON j.id=t.job_id WHERE t.status='approved' ORDER BY c.name, t.po, t.work_date`).all<any>().then(r => r.results),
  ]);
  const today = localToday(t.company.timezone);
  return c.json({ invoices: list.map(i => ({ ...i, overdue: i.status === 'sent' && i.due_date < today })), ready, today });
});
/** Approved tickets → one invoice per customer per PO/AFE (what operators' AP teams expect). */
invoices.post('/', async c => {
  const t = need(c, 'billing'); const { ticket_ids } = await c.req.json<{ ticket_ids: string[] }>();
  return c.json({ invoices: await makeInvoices(t, ticket_ids) });
});
async function makeInvoices(t: Tenant, ticket_ids: string[]) {
  const db = t.db;
  if (!ticket_ids?.length) throw new Error('Pick the approved tickets to invoice.');
  const rows = (await db.prepare(`SELECT t.*, c.terms_days FROM field_tickets t JOIN customers c ON c.id=t.customer_id WHERE t.status='approved' AND t.id IN (${ticket_ids.map(() => '?').join(',')})`).bind(...ticket_ids).all<any>()).results;
  if (!rows.length) throw new Error('None of those tickets are approved.');
  const groups = new Map<string, any[]>();
  for (const r of rows) { const k = `${r.customer_id}|${r.po}|${r.afe}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const today = localToday(t.company.timezone); const made: { id: string; number: string }[] = [];
  for (const g of groups.values()) {
    const sub = money(g.reduce((s, r) => s + r.subtotal, 0)), gst = money(sub * GST);
    let number = ''; let id = '';
    for (let tries = 0; tries < 4 && !id; tries++) {
      number = await nextNumber(db, 'invoices', 'INV-', 5000); const cand = nid('inv'); const now = nowIso();
      try {
        await db.prepare('INSERT INTO invoices (id,number,customer_id,status,issue_date,due_date,po,afe,subtotal,gst,total,created_by,created_at,updated_at) VALUES (?,?,?,\'draft\',?,?,?,?,?,?,?,?,?,?)')
          .bind(cand, number, g[0].customer_id, today, addDays(today, g[0].terms_days ?? 30), g[0].po, g[0].afe, sub, gst, money(sub + gst), t.actor, now, now).run();
        id = cand;
      } catch (e: any) { if (!/unique|duplicate/i.test(e.message)) throw e; }
    }
    await db.batch(g.map(r => db.prepare(`UPDATE field_tickets SET status='invoiced', invoice_id=?, updated_at=? WHERE id=?`).bind(id, nowIso(), r.id)));
    for (const r of g) { await log(db, r.id, t.actor, 'invoiced', number); await markJob(db, r.job_id, 'invoiced'); }
    await logEvent(db, { kind: 'invoice', actor: t.actor, title: `Invoice ${number}: ${g.length} ticket${g.length > 1 ? 's' : ''}, $${money(sub + gst).toFixed(2)}`, links: [['customer', g[0].customer_id], ...g.filter(r => r.job_id).map(r => ['job', r.job_id] as ['job', string])] });
    made.push({ id, number });
  }
  return made;
}
invoices.get('/export.csv', async c => {
  const t = need(c, 'billing'); const ids = (c.req.query('ids') ?? '').split(',').filter(Boolean);
  const rows = (await t.db.prepare(`SELECT i.number, i.issue_date, i.due_date, i.po, i.afe, c.name customer, c.terms_days, ft.number ticket, ft.work_date, l.code, l.label, l.qty, l.uom, l.rate, l.amount
    FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN field_tickets ft ON ft.invoice_id=i.id JOIN ticket_lines l ON l.ticket_id=ft.id
    WHERE i.status<>'void' ${ids.length ? `AND i.id IN (${ids.map(() => '?').join(',')})` : ''} ORDER BY i.number, ft.work_date, ft.number, l.sort`).bind(...ids).all<any>()).results;
  if (ids.length) await t.db.prepare(`UPDATE invoices SET exported_at=? WHERE id IN (${ids.map(() => '?').join(',')})`).bind(nowIso(), ...ids).run();
  // Column names match the QuickBooks Online invoice import; Sage 50 and most others map them directly.
  return csv(c, `invoices-${localToday(t.company.timezone)}.csv`, ['InvoiceNo', 'Customer', 'InvoiceDate', 'DueDate', 'Terms', 'Memo', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', 'ItemAmount', 'ItemTaxCode', 'ServiceDate'],
    rows.map(r => [r.number, r.customer, r.issue_date, r.due_date, `Net ${r.terms_days}`, [r.po && (/^PO\b/i.test(r.po) ? r.po : `PO ${r.po}`), r.afe && (/^AFE\b/i.test(r.afe) ? r.afe : `AFE ${r.afe}`)].filter(Boolean).join(' · '), r.code || r.label, `${r.ticket} · ${r.label} (${r.uom})`, r.qty, r.rate, r.amount, 'GST', r.work_date]));
});
invoices.get('/:id', async c => {
  const t = need(c, 'billing'); const i = await t.db.prepare(`SELECT i.*, c.name customer, c.billing_email, c.terms_days FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? OR i.number=?`).bind(c.req.param('id'), c.req.param('id')).first<any>();
  if (!i) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  const tks = (await t.db.prepare(`SELECT ft.id, ft.number, ft.work_date, ft.subtotal, ft.signed_name, u.unit_no, j.number job_number, s.lsd FROM field_tickets ft LEFT JOIN units u ON u.id=ft.unit_id LEFT JOIN jobs j ON j.id=ft.job_id LEFT JOIN sites s ON s.id=ft.site_id WHERE ft.invoice_id=? ORDER BY ft.work_date, ft.number`).bind(i.id).all<any>()).results;
  const lines = tks.length ? (await t.db.prepare(`SELECT * FROM ticket_lines WHERE ticket_id IN (${tks.map(() => '?').join(',')}) ORDER BY sort`).bind(...tks.map(x => x.id)).all<any>()).results : [];
  return c.json({ ...i, company: t.company.name, tickets: tks.map(x => ({ ...x, lines: lines.filter(l => l.ticket_id === x.id) })) });
});
invoices.post('/:id/status', async c => {
  const t = need(c, 'billing'); const { status } = await c.req.json<{ status: string }>();
  if (!['draft', 'sent', 'paid', 'void'].includes(status)) throw new Error('Unknown status');
  const i = await t.db.prepare('SELECT * FROM invoices WHERE id=?').bind(c.req.param('id')).first<any>(); if (!i) throw new Error('Invoice not found');
  if (i.status === 'void') throw new Error('This invoice is void.');
  await t.db.prepare(`UPDATE invoices SET status=?, updated_at=?, paid_at=? WHERE id=?`).bind(status, nowIso(), status === 'paid' ? (i.paid_at || nowIso()) : '', i.id).run();
  if (status === 'void') {
    const tks = (await t.db.prepare('SELECT id FROM field_tickets WHERE invoice_id=?').bind(i.id).all<any>()).results;
    await t.db.batch(tks.map(x => t.db.prepare(`UPDATE field_tickets SET status='approved', invoice_id=NULL, updated_at=? WHERE id=?`).bind(nowIso(), x.id)));
    for (const x of tks) await log(t.db, x.id, t.actor, 'back to ready', `Invoice ${i.number} voided`);
  }
  await logEvent(t.db, { kind: 'invoice', actor: t.actor, title: `Invoice ${i.number} marked ${status}`, links: [['customer', i.customer_id]] });
  return c.json({ ok: true });
});

// ---------------- customer portal ----------------
export const portalTickets = new Hono<Ctx>();
portalTickets.get('/', async c => {
  const t = need(c, 'portal');
  const rows = (await t.db.prepare(`SELECT t.id, t.number, t.status, t.work_date, t.total, t.po, t.afe, t.signed_name, t.dispute_reason, u.unit_no, j.number job_number, s.lsd FROM field_tickets t LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN jobs j ON j.id=t.job_id LEFT JOIN sites s ON s.id=t.site_id WHERE t.customer_id=? AND t.status NOT IN ('draft','void') ORDER BY t.status='submitted' DESC, t.work_date DESC LIMIT 200`).bind(t.customerId).all<any>()).results;
  const inv = (await t.db.prepare(`SELECT id, number, status, issue_date, due_date, total, po, afe FROM invoices WHERE customer_id=? AND status IN ('sent','paid') ORDER BY issue_date DESC LIMIT 60`).bind(t.customerId).all<any>()).results;
  return c.json({ tickets: rows.map(r => ({ ...r, status_label: r.status === 'submitted' ? 'Needs your approval' : STATUS_LABEL[r.status] })), invoices: inv });
});
async function portalTicket(t: Tenant, id: string) {
  const tk = await full(t.db, id);
  if (!tk || tk.customer_id !== t.customerId || ['draft', 'void'].includes(tk.status)) throw Object.assign(new Error('Ticket not found'), { status: 404 });
  return tk;
}
portalTickets.get('/:id', async c => { const t = need(c, 'portal'); return c.json(publicView(await portalTicket(t, c.req.param('id')))); });
portalTickets.get('/:id/photos/:pid', async c => { const t = need(c, 'portal'); const tk = await portalTicket(t, c.req.param('id')); const p = await t.db.prepare('SELECT data FROM ticket_photos WHERE id=? AND ticket_id=?').bind(c.req.param('pid'), tk.id).first<any>(); return p ? imgResponse(p.data) : c.text('Not found', 404); });
portalTickets.post('/batch-approve', async c => {
  const t = need(c, 'portal'); const { ids, name } = await c.req.json() as { ids: string[]; name: string }; let n = 0;
  for (const id of (ids ?? []).slice(0, 100)) { const tk = await portalTicket(t, id).catch(() => null); if (tk?.status === 'submitted') { await setSigned(t.db, tk, str(name, 80) || t.actor, '', 'portal', t.actor); n++; } }
  if (n) await tellOffice(c.env, t, `${n} ticket${n > 1 ? 's' : ''} approved in the portal`, t.actor, '/tickets?status=signed');
  return c.json({ approved: n });
});
portalTickets.post('/:id/approve', async c => {
  const t = need(c, 'portal'); const tk = await portalTicket(t, c.req.param('id'));
  if (tk.status !== 'submitted') throw new Error(`Already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  const { name, data } = await c.req.json() as { name?: string; data?: string };
  await setSigned(t.db, tk, str(name, 80) || t.actor, data ?? '', 'portal', t.actor);
  await tellOffice(c.env, t, `Ticket ${tk.number} approved`, `${tk.customer} · ${str(name, 40) || t.actor}`, `/tickets/${tk.id}`);
  return c.json({ ok: true });
});
portalTickets.post('/:id/dispute', async c => {
  const t = need(c, 'portal'); const tk = await portalTicket(t, c.req.param('id'));
  if (tk.status !== 'submitted') throw new Error(`Already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  const { reason } = await c.req.json<{ reason: string }>(); if (!str(reason)) throw new Error('Say what’s wrong so the office can fix it.');
  await t.db.prepare(`UPDATE field_tickets SET status='disputed', dispute_reason=?, updated_at=? WHERE id=?`).bind(str(reason, 500), nowIso(), tk.id).run();
  await log(t.db, tk.id, t.actor, 'disputed by the customer', str(reason, 500));
  await tellOffice(c.env, t, `Ticket ${tk.number} disputed`, `${tk.customer}: ${str(reason, 80)}`, `/tickets/${tk.id}`);
  return c.json({ ok: true });
});

// ---------------- public approval link (no sign-in) ----------------
export const approveLink = new Hono<{ Bindings: Env }>();
async function byToken(env: Env, token: string) {
  const [companyId] = token.split('~');
  if (!companyId || token.length < 30) throw Object.assign(new Error('This link isn’t valid.'), { status: 404 });
  const co = await env.DB.prepare('SELECT id, name, db_binding FROM companies WHERE id=?').bind(companyId).first<any>();
  const db: D1Database | undefined = co ? companyDb(env, co.db_binding) : undefined;
  if (!db) throw Object.assign(new Error('This link isn’t valid.'), { status: 404 });
  const row = await db.prepare('SELECT id FROM field_tickets WHERE approval_token=?').bind(token).first<any>();
  if (!row) throw Object.assign(new Error('This link has expired or was replaced by a newer one.'), { status: 404 });
  return { db, company: co.name as string, companyId: co.id as string, tk: (await full(db, row.id))! };
}
approveLink.onError((e, c) => c.json({ error: e.message }, ((e as any).status ?? 400) as any));
approveLink.get('/:token', async c => { const { company, tk } = await byToken(c.env, c.req.param('token')); return c.json({ company, ticket: publicView(tk) }); });
approveLink.get('/:token/photos/:pid', async c => { const { db, tk } = await byToken(c.env, c.req.param('token')); const p = await db.prepare('SELECT data FROM ticket_photos WHERE id=? AND ticket_id=?').bind(c.req.param('pid'), tk.id).first<any>(); return p ? imgResponse(p.data) : c.text('Not found', 404); });
approveLink.post('/:token', async c => {
  const { db, tk, companyId } = await byToken(c.env, c.req.param('token'));
  if (tk.status !== 'submitted') throw new Error(`This ticket is already ${STATUS_LABEL[tk.status].toLowerCase()}.`);
  const b = await c.req.json<{ decision: 'approve' | 'dispute'; name: string; reason?: string; data?: string }>();
  const name = str(b.name, 80); if (!name) throw new Error('Type your name.');
  const who = `${name} (${tk.approval_email || 'email link'})`;
  if (b.decision === 'dispute') {
    if (!str(b.reason)) throw new Error('Say what’s wrong so they can fix it.');
    await db.prepare(`UPDATE field_tickets SET status='disputed', dispute_reason=?, updated_at=? WHERE id=?`).bind(str(b.reason, 500), nowIso(), tk.id).run();
    await log(db, tk.id, who, 'disputed by the customer', str(b.reason, 500));
  } else await setSigned(db, tk, name, b.data ?? '', 'email', who);
  const rows = (await c.env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','office')`).bind(companyId).all<any>()).results;
  for (const r of rows) await pushToUser(c.env, r.user_id, { title: `Ticket ${tk.number} ${b.decision === 'dispute' ? 'disputed' : 'approved'}`, body: `${tk.customer} · ${name}`, url: `/tickets/${tk.id}` }).catch(() => 0);
  return c.json({ ok: true });
});

// ---------------- shared ----------------
function imgResponse(data: string) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(data); if (!m) return new Response('Bad image', { status: 500 });
  const bin = Uint8Array.from(atob(m[2]), ch => ch.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': m[1], 'cache-control': 'private, max-age=86400' } });
}
function csv(c: Context<any>, name: string, head: string[], rows: unknown[][]) {
  const cell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return new Response([head, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n', { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` } });
}

// ---------------- sample data ----------------
/** Tickets for the sample company's finished jobs, spread across every stage, plus a few invoices. */
export async function seedSampleTickets(t: Tenant) {
  const db = t.db; await ensurePriceBook(db, true);
  if (((await db.prepare('SELECT COUNT(*) n FROM field_tickets').first<{ n: number }>())?.n ?? 0) > 0) return;
  const today = localToday(t.company.timezone);
  const custs = (await db.prepare('SELECT id, name FROM customers WHERE sample=1 ORDER BY name LIMIT 3').all<any>()).results;
  const now = nowIso();
  // A couple of customer-specific rates, so the price book shows how overrides work.
  if (custs[0]) await db.batch([
    db.prepare('INSERT INTO price_items (id,customer_id,code,label,kind,unit_type,uom,rate,active,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,1,?)').bind(nid('pi'), custs[0].id, 'VAC', 'Vac truck (MSA rate)', 'equipment', 'vac', 'hr', 155, now),
    db.prepare('INSERT INTO price_items (id,customer_id,code,label,kind,unit_type,uom,rate,active,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,1,?)').bind(nid('pi'), custs[0].id, 'HYDROVAC', 'Hydrovac (MSA rate)', 'equipment', 'hydrovac', 'hr', 220, now),
    db.prepare('UPDATE customers SET requires_po=1 WHERE id=?').bind(custs[0].id),
  ]);
  const bks = (await db.prepare(`SELECT b.id, b.start_at, j.id job_id, j.status FROM bookings b JOIN jobs j ON j.id=b.job_id WHERE b.kind='job' AND j.sample=1 AND b.start_at < ? AND j.status IN ('complete','ticketed') ORDER BY b.start_at`).bind(today + 'T00:00').all<any>()).results;
  const made: { id: string; job_id: string; customer_id: string; status: string; date: string }[] = [];
  let i = 0;
  const sys: Tenant = { ...t, actor: 'Field crew' } as Tenant;
  for (const b of bks.slice(-70)) {
    i++;
    if (i % 11 === 0) continue;   // a few finished jobs nobody ticketed: the money that leaks
    const d = await draftFromBooking(db, b.id).catch(() => null); if (!d) continue;
    if (!d.po) d.po = `PO-${4100 + (i * 37) % 900}`;
    if (i % 9 === 0 && d.lines[0]) d.lines[0].qty = Math.round((d.lines[0].qty + 1.5) * 4) / 4;    // hours that don't match the board
    if (i % 13 === 0 && d.lines[0]) d.lines[0].rate = d.lines[0].rate + 15;                         // a rate someone typed over
    const r = await insertTicket(sys, d, null);
    const age = Math.round((Date.parse(today) - Date.parse(d.work_date)) / 86400_000);
    // Oldest third invoiced, then ready to invoice, then customer-approved; the newest still with the crew or the customer.
    const pos = (i - 1) / Math.max(1, Math.min(70, bks.length) - 1);
    let status = b.status === 'complete' || pos > 0.86 ? (age <= 1 || pos > 0.95 ? 'draft' : 'submitted') : pos < 0.34 ? 'invoiced' : pos < 0.55 ? 'approved' : i % 5 === 0 ? 'disputed' : 'signed';
    if (status !== 'draft') {
      const signer = ['R. Okafor', 'D. Lavoie', 'M. Chen', 'J. Whitford', 'S. Bains'][i % 5];
      const via = ['onsite', 'onsite', 'email', 'portal'][i % 4];
      if (['signed', 'approved', 'invoiced'].includes(status)) await db.prepare(`UPDATE field_tickets SET status='signed', signed_name=?, signed_at=?, signed_via=?, sample=1 WHERE id=?`).bind(signer, `${d.work_date}T${d.end_at.slice(11) || '17:00'}:00.000Z`, via, r.id).run();
      if (status === 'submitted') await db.prepare(`UPDATE field_tickets SET status='submitted', approval_token=?, sample=1 WHERE id=?`).bind(`${t.company.id}~${crypto.randomUUID().replace(/-/g, '')}`, r.id).run();
      if (status === 'disputed') await db.prepare(`UPDATE field_tickets SET status='disputed', dispute_reason=?, sample=1 WHERE id=?`).bind('Crew left site at 3:30, ticket says 5:00. Please correct hours.', r.id).run();
      if (status === 'approved' || status === 'invoiced') await db.prepare(`UPDATE field_tickets SET status='approved', approved_by='Office', approved_at=? WHERE id=?`).bind(now, r.id).run();
    }
    await db.prepare('UPDATE field_tickets SET sample=1 WHERE id=?').bind(r.id).run();
    made.push({ id: r.id, job_id: b.job_id, customer_id: d.customer_id, status, date: d.work_date });
  }
  // Invoice the oldest approved ones through the real path.
  const old = made.filter(m => m.status === 'invoiced');
  if (old.length) {
    for (const inv of await makeInvoices({ ...t, actor: 'Office' } as Tenant, old.map(o => o.id))) await db.prepare(`UPDATE invoices SET status=?, sample=1 WHERE id=?`).bind(Math.random() < 0.5 ? 'paid' : 'sent', inv.id).run();
  }
  await db.prepare(`UPDATE ticket_log SET actor='Field crew' WHERE ticket_id IN (SELECT id FROM field_tickets WHERE sample=1) AND action='created'`).run();
}
export async function clearSampleTickets(db: D1Database) {
  await db.batch([
    db.prepare('DELETE FROM ticket_lines WHERE ticket_id IN (SELECT id FROM field_tickets WHERE sample=1 OR job_id IN (SELECT id FROM jobs WHERE sample=1))'),
    db.prepare('DELETE FROM ticket_photos WHERE ticket_id IN (SELECT id FROM field_tickets WHERE sample=1 OR job_id IN (SELECT id FROM jobs WHERE sample=1))'),
    db.prepare('DELETE FROM ticket_log WHERE ticket_id IN (SELECT id FROM field_tickets WHERE sample=1 OR job_id IN (SELECT id FROM jobs WHERE sample=1))'),
    db.prepare('DELETE FROM field_tickets WHERE sample=1 OR job_id IN (SELECT id FROM jobs WHERE sample=1)'),
    db.prepare('DELETE FROM invoices WHERE sample=1'),
    db.prepare('DELETE FROM price_items WHERE sample=1 AND customer_id<>\'\''),
  ]);
}
