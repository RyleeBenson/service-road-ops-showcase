// Calendar: one view of jobs, shop days, time off and expiries; moving a job moves its trucks with it;
// and subscription links so anyone's schedule shows up in Google, Apple or Outlook calendar and stays in sync.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { localToday } from './sample';
import { checkBooking } from './rules';
import { logEvent } from './timeline';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
const shift = (iso: string, days: number) => new Date(Date.parse(iso + ':00Z') + days * 86400_000).toISOString().slice(0, 16);
const nowIso = () => new Date().toISOString();
const INTERNAL = ['owner', 'dispatcher', 'office'];

export interface CalEvent { id: string; kind: 'job' | 'shop' | 'off' | 'expiry' | 'invoice'; date: string; end_date?: string; start?: string; end?: string; title: string; sub?: string; tone?: string; link?: string; job_id?: string; status?: string; movable?: boolean }

/** Events between two dates as the given role/person/customer may see them. */
export async function calendarEvents(db: D1Database, from: string, to: string, who: { role: string; personId: string | null; customerId: string | null }): Promise<CalEvent[]> {
  const out: CalEvent[] = [];
  const internal = INTERNAL.includes(who.role) || who.role === 'sales';
  // Jobs: internal roles see all; field see jobs they're crewed on; customers see their own.
  let jobs: any[] = [];
  if (who.role === 'field') jobs = (await db.prepare(`SELECT DISTINCT j.*, c.name customer, s.lsd FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id JOIN bookings b ON b.job_id=j.id JOIN crew cr ON cr.booking_id=b.id WHERE cr.person_id=? AND j.req_date BETWEEN ? AND ? AND j.status<>'cancelled'`).bind(who.personId ?? '~', from, to).all<any>()).results;
  else if (who.role === 'customer') jobs = (await db.prepare(`SELECT j.*, c.name customer, s.lsd FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE j.customer_id=? AND j.req_date BETWEEN ? AND ? AND j.status<>'cancelled'`).bind(who.customerId ?? '~', from, to).all<any>()).results;
  else jobs = (await db.prepare(`SELECT j.*, c.name customer, s.lsd FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE j.req_date BETWEEN ? AND ? AND j.status<>'cancelled'`).bind(from, to).all<any>()).results;
  const units = jobs.length ? (await db.prepare(`SELECT b.job_id, b.start_at, b.end_at, u.unit_no FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.job_id IN (${jobs.map(() => '?').join(',')})`).bind(...jobs.map(j => j.id)).all<any>()).results : [];
  for (const j of jobs) {
    const mine = units.filter(u => u.job_id === j.id);
    const needs = JSON.parse(j.needs || '[]').reduce((s: number, n: any) => s + n.qty, 0);
    const end = new Date(Date.parse(`${j.req_date}T${j.req_start}:00Z`) + j.hours * 3600_000).toISOString().slice(11, 16);
    out.push({ id: `job:${j.id}`, kind: 'job', date: j.req_date, start: j.req_start, end, title: `${j.number} ${j.customer}`, sub: [j.title, j.lsd, mine.length ? mine.map(u => u.unit_no).join(', ') : who.role === 'customer' ? '' : `needs ${needs} unit${needs > 1 ? 's' : ''}`].filter(Boolean).join(' · '), tone: j.priority === 'urgent' && mine.length < needs ? 'red' : mine.length < needs ? 'amber' : ['complete', 'ticketed', 'invoiced'].includes(j.status) ? 'done' : 'ink', link: who.role === 'customer' ? '/portal' : `/jobs/${j.id}`, job_id: j.id, status: j.status, movable: INTERNAL.includes(who.role) && !['complete', 'ticketed', 'invoiced'].includes(j.status) });
  }
  if (who.role === 'customer') return out;
  // Shop days.
  const shop = (await db.prepare(`SELECT b.id, b.start_at, b.end_at, b.note, u.unit_no, u.id unit_id FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.kind='maintenance' AND b.start_at <= ? AND b.end_at >= ?`).bind(to + 'T23:59', from + 'T00:00').all<any>()).results;
  for (const s of shop) out.push({ id: `shop:${s.id}`, kind: 'shop', date: s.start_at.slice(0, 10), end_date: s.end_at.slice(0, 10), start: s.start_at.slice(11), end: s.end_at.slice(11), title: `${s.unit_no} in the shop`, sub: s.note, tone: 'blue', link: `/fleet/${s.unit_id}` });
  // Time off (field see only their own).
  const off = (await db.prepare(`SELECT t.*, p.name FROM time_off t JOIN people p ON p.id=t.person_id WHERE t.start_date <= ? AND t.end_date >= ? ${who.role === 'field' ? 'AND t.person_id=?' : ''}`).bind(to, from, ...(who.role === 'field' ? [who.personId ?? '~'] : [])).all<any>()).results;
  for (const o of off) out.push({ id: `off:${o.id}`, kind: 'off', date: o.start_date, end_date: o.end_date, title: `${o.name} off`, sub: o.reason, tone: 'grey', link: internal ? `/people/${o.person_id}` : undefined });
  if (!internal && who.role !== 'field') return out;
  // Expiries: tickets (certs), CVIP, registration, service due. Field see their own certs only.
  const certs = (await db.prepare(`SELECT c.name, c.expires, c.person_id, p.name person FROM certifications c JOIN people p ON p.id=c.person_id WHERE c.expires BETWEEN ? AND ? ${who.role === 'field' ? 'AND c.person_id=?' : ''}`).bind(from, to, ...(who.role === 'field' ? [who.personId ?? '~'] : [])).all<any>()).results;
  for (const c of certs) out.push({ id: `cert:${c.person_id}:${c.name}`, kind: 'expiry', date: c.expires, title: `${c.person}: ${c.name} expires`, tone: 'amber', link: internal ? `/people/${c.person_id}` : undefined });
  if (internal) {
    const u = (await db.prepare(`SELECT id, unit_no, cvip_expiry, reg_expiry, service_due_date FROM units WHERE status<>'retired'`).all<any>()).results;
    for (const x of u) for (const [k, label] of [['cvip_expiry', 'CVIP'], ['reg_expiry', 'registration'], ['service_due_date', 'service due']] as const) if (x[k] && x[k] >= from && x[k] <= to) out.push({ id: `${k}:${x.id}`, kind: 'expiry', date: x[k], title: `${x.unit_no} ${label}`, tone: 'amber', link: `/fleet/${x.id}` });
  }
  if (['owner', 'office'].includes(who.role)) {
    const inv = (await db.prepare(`SELECT i.id, i.number, i.total, i.due_date, c.name customer FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='sent' AND i.due_date BETWEEN ? AND ?`).bind(from, to).all<any>().catch(() => ({ results: [] as any[] }))).results;
    for (const i of inv) out.push({ id: `inv:${i.id}`, kind: 'invoice', date: i.due_date, title: `${i.number} due · ${i.customer}`, sub: `$${i.total.toFixed(2)}`, tone: 'green', link: `/invoices/${i.id}` });
  }
  return out;
}

export const calendar = new Hono<Ctx>();
calendar.get('/', async c => {
  const t = c.get('tenant'); const today = localToday(t.company.timezone);
  const from = DAY.test(c.req.query('from') ?? '') ? c.req.query('from')! : addDays(today, -7);
  const to = DAY.test(c.req.query('to') ?? '') ? c.req.query('to')! : addDays(from, 42);
  if (Date.parse(to) - Date.parse(from) > 100 * 86400_000) throw new Error('Pick a shorter range.');
  return c.json({ from, to, today, events: await calendarEvents(t.db, from, to, t) });
});

/** Move a job to another day; its trucks and crew move with it, checked against the same rules as the board. */
calendar.post('/move', async c => {
  const t = need(c, 'book'); const db = t.db;
  const { job_id, date, force } = await c.req.json<{ job_id: string; date: string; force?: boolean }>();
  if (!DAY.test(date ?? '')) throw new Error('Bad date');
  const j = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(job_id).first<any>(); if (!j) throw new Error('Job not found');
  if (['complete', 'ticketed', 'invoiced'].includes(j.status)) throw new Error('That job is already done.');
  const days = Math.round((Date.parse(date) - Date.parse(j.req_date)) / 86400_000); if (!days) return c.json({ ok: true });
  const bks = (await db.prepare('SELECT * FROM bookings WHERE job_id=?').bind(j.id).all<any>()).results;
  const issues: any[] = []; const blocked = new Set<string>();
  for (const b of bks) {
    const crew = (await db.prepare('SELECT person_id, role FROM crew WHERE booking_id=?').bind(b.id).all<any>()).results;
    const cf = await checkBooking(db, t.settings, { booking_id: b.id, unit_id: b.unit_id, job_id: j.id, kind: 'job', start_at: shift(b.start_at, days), end_at: shift(b.end_at, days), crew });
    issues.push(...cf); if (cf.some(x => x.level === 'block')) blocked.add(b.id);
  }
  const blocks = issues.filter(x => x.level === 'block');
  if (blocks.length && !force) return c.json({ error: 'Conflicts', conflicts: issues, canUnbook: true }, 409);
  const st: D1PreparedStatement[] = [db.prepare('UPDATE jobs SET req_date=?, updated_at=? WHERE id=?').bind(date, nowIso(), j.id)];
  // force = move the job and take off any truck that can't go on the new day, so dispatch rebooks it.
  for (const b of bks) {
    if (force && blocked.has(b.id)) st.push(db.prepare('DELETE FROM crew WHERE booking_id=?').bind(b.id), db.prepare('DELETE FROM bookings WHERE id=?').bind(b.id));
    else st.push(db.prepare('UPDATE bookings SET start_at=?, end_at=? WHERE id=?').bind(shift(b.start_at, days), shift(b.end_at, days), b.id));
  }
  await db.batch(st);
  await logEvent(db, { kind: 'status', actor: t.actor, title: `${j.number} moved from ${j.req_date} to ${date}`, body: bks.length ? `${bks.length} booking${bks.length > 1 ? 's' : ''} moved with it${force && blocks.length ? `; trucks with conflicts were taken off: ${blocks.map(x => x.msg).join(' ')}` : ''}` : '', links: [['job', j.id], ['customer', j.customer_id]] });
  return c.json({ ok: true, warnings: issues.filter(x => x.level === 'warn') });
});

// ---------- subscription feeds ----------
calendar.get('/feeds', async c => {
  const t = c.get('tenant'); const u = c.get('user');
  const rows = (await t.db.prepare('SELECT token, kind, ref_id, label, created_at FROM cal_feeds WHERE user_id=? ORDER BY created_at DESC').bind(u.id).all<any>()).results;
  const origin = publicOrigin(c.req.url);
  return c.json({ feeds: rows.map(r => ({ ...r, url: `${origin}/api/cal/${r.token}.ics` })) });
});
calendar.post('/feeds', async c => {
  const t = c.get('tenant'); const u = c.get('user'); const db = t.db;
  const { kind, ref_id } = await c.req.json<{ kind: string; ref_id?: string }>();
  let ref = '', label = '';
  if (kind === 'me') { if (t.role === 'customer') { ref = t.customerId ?? ''; label = 'Our jobs'; } else if (t.personId) { ref = t.personId; label = 'My work'; } else if (INTERNAL.includes(t.role)) { label = 'All jobs'; } else throw new Error('Your sign-in isn’t linked to an employee record yet.'); }
  else if (kind === 'company') { if (!INTERNAL.includes(t.role)) throw Object.assign(new Error('Only office roles can subscribe to every job.'), { status: 403 }); label = 'All jobs'; }
  else if (kind === 'unit') { if (!INTERNAL.includes(t.role)) throw Object.assign(new Error('Not for your role.'), { status: 403 }); const x = await db.prepare('SELECT id, unit_no FROM units WHERE id=?').bind(ref_id).first<any>(); if (!x) throw new Error('Truck not found'); ref = x.id; label = `Truck ${x.unit_no}`; }
  else if (kind === 'person') { if (!INTERNAL.includes(t.role)) throw Object.assign(new Error('Not for your role.'), { status: 403 }); const x = await db.prepare('SELECT id, name FROM people WHERE id=?').bind(ref_id).first<any>(); if (!x) throw new Error('Person not found'); ref = x.id; label = x.name; }
  else throw new Error('Unknown feed');
  const realKind = kind === 'me' ? (t.role === 'customer' ? 'customer' : t.personId ? 'person' : 'company') : kind;
  const ex = await db.prepare('SELECT token FROM cal_feeds WHERE user_id=? AND kind=? AND ref_id=?').bind(u.id, realKind, ref).first<any>();
  const token = ex?.token ?? `${t.company.id}~${crypto.randomUUID().replace(/-/g, '')}`;
  if (!ex) await db.prepare('INSERT INTO cal_feeds (token,kind,ref_id,label,user_id,created_at) VALUES (?,?,?,?,?,?)').bind(token, realKind, ref, label, u.id, nowIso()).run();
  const origin = publicOrigin(c.req.url); const url = `${origin}/api/cal/${token}.ics`;
  return c.json({ token, url, webcal: url.replace(/^https?:/, 'webcal:'), google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(url.replace(/^https?:/, 'webcal:'))}`, label });
});
calendar.delete('/feeds/:token', async c => { const t = c.get('tenant'); await t.db.prepare('DELETE FROM cal_feeds WHERE token=? AND user_id=?').bind(c.req.param('token'), c.get('user').id).run(); return c.json({ ok: true }); });

/** Public .ics (no sign-in; the token is the key). Company timezone, refreshed whenever the calendar app polls. */
export const icsFeed = new Hono<{ Bindings: Env }>();
icsFeed.get('/:file', async c => {
  const token = c.req.param('file').replace(/\.ics$/, ''); const [companyId] = token.split('~');
  const co = companyId ? await c.env.DB.prepare('SELECT id, name, timezone, db_binding FROM companies WHERE id=?').bind(companyId).first<any>() : null;
  const db: D1Database | undefined = co ? companyDb(c.env, co.db_binding) : undefined;
  const feed = db ? await db.prepare('SELECT * FROM cal_feeds WHERE token=?').bind(token).first<any>() : null;
  if (!db || !feed) return c.text('Calendar not found', 404);
  const today = localToday(co.timezone); const from = addDays(today, -30), to = addDays(today, 90);
  let events: CalEvent[];
  if (feed.kind === 'unit') {
    const rows = (await db.prepare(`SELECT b.*, j.number, j.title, c.name customer, s.lsd FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE b.unit_id=? AND b.start_at >= ? AND b.start_at <= ?`).bind(feed.ref_id, from + 'T00:00', to + 'T23:59').all<any>()).results;
    events = rows.map(b => ({ id: `bk:${b.id}`, kind: b.kind === 'maintenance' ? 'shop' : 'job', date: b.start_at.slice(0, 10), end_date: b.end_at.slice(0, 10), start: b.start_at.slice(11), end: b.end_at.slice(11), title: b.kind === 'maintenance' ? `Shop: ${b.note || 'maintenance'}` : `${b.number} ${b.customer}`, sub: [b.title, b.lsd].filter(Boolean).join(' · ') } as CalEvent));
  } else if (feed.kind === 'person') {
    // A person's own bookings with their real times, plus their time off and ticket expiries.
    const rows = (await db.prepare(`SELECT b.*, j.number, j.title, c.name customer, s.lsd, s.name site_name, s.lat, s.lon, u.unit_no, cr.role FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE cr.person_id=? AND b.start_at >= ? AND b.start_at <= ?`).bind(feed.ref_id, from + 'T00:00', to + 'T23:59').all<any>()).results;
    events = rows.map(b => ({ id: `bk:${b.id}`, kind: 'job', date: b.start_at.slice(0, 10), end_date: b.end_at.slice(0, 10), start: b.start_at.slice(11), end: b.end_at.slice(11), title: `${b.unit_no} · ${b.number ?? ''} ${b.customer ?? ''}`.trim(), sub: [b.title, b.lsd && `${b.lsd} ${b.site_name ?? ''}`, b.lat != null && `https://www.google.com/maps/dir/?api=1&destination=${b.lat},${b.lon}`, `You: ${b.role}`].filter(Boolean).join('\n') } as CalEvent));
    const other = await calendarEvents(db, from, to, { role: 'field', personId: feed.ref_id, customerId: null });
    events.push(...other.filter(e => e.kind !== 'job'));
  } else events = await calendarEvents(db, from, to, feed.kind === 'customer' ? { role: 'customer', personId: null, customerId: feed.ref_id } : { role: 'dispatcher', personId: null, customerId: null });
  return new Response(ics(co.name, feed.label, co.timezone, events, publicOrigin(c.req.url)), { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=600' } });
});
function ics(company: string, label: string, tz: string, evs: CalEvent[], origin: string) {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const fold = (l: string) => { const out: string[] = []; while (l.length > 74) { out.push(l.slice(0, 74)); l = ' ' + l.slice(74); } out.push(l); return out.join('\r\n'); };
  const d = (s: string) => s.replace(/-/g, ''); const dt = (day: string, hm: string) => `${d(day)}T${hm.replace(':', '')}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Service Road Ops//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(`${label} · ${company}`)}`, `X-WR-TIMEZONE:${tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT30M', 'X-PUBLISHED-TTL:PT30M'];
  for (const e of evs) {
    lines.push('BEGIN:VEVENT', `UID:${e.id.replace(/[^a-zA-Z0-9:_-]/g, '')}@serviceroad.ca`, `DTSTAMP:${stamp}`);
    if (e.start && e.kind !== 'off' && e.kind !== 'expiry') { lines.push(`DTSTART;TZID=${tz}:${dt(e.date, e.start)}`, `DTEND;TZID=${tz}:${dt(e.end_date ?? e.date, e.end ?? e.start)}`); }
    else { lines.push(`DTSTART;VALUE=DATE:${d(e.date)}`, `DTEND;VALUE=DATE:${d(addDays(e.end_date ?? e.date, 1))}`); }
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.sub) lines.push(`DESCRIPTION:${esc(e.sub)}`);
    if (e.link && e.link.startsWith('/')) lines.push(`URL:${origin}${e.link}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
/** The address people use: https unless it's a local dev server (Azure's proxy hands the app plain http). */
export function publicOrigin(url: string) { const u = new URL(url); return /^(localhost|127\.|\[::1\])/.test(u.host) ? u.origin : `https://${u.host}`; }
