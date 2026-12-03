// /api/ops/*: fleet, people, customers, jobs, the dispatch board, availability, import, crew sheets.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { tenantMiddleware, need, can, permissions, DEFAULT_SETTINGS, type Tenant } from './tenant';
import { audit, auditWrites } from './audit';
import { records, seedSampleRecords } from './records';
import { sites, seedSampleRoutes } from './sites';
import { marketGuard } from '../explore';
import { teamView } from '../dash';
import { smsRoutes } from './sms';
import { loadout, seedSampleLoadout, clearSampleLoadout } from './loadout';
import { checkBooking, serviceState, qualify, hoursOnDay, addDays, dateOf, type BookingIn, type Cert, type Person, type UnitType } from './rules';
import { logEvent, logEvents, timeline, type Entity, type EventIn } from './timeline';
import { suggest } from './suggest';
import { loadSample, clearSample, hasSample, ensureUnitTypes, localToday } from './sample';
import { parseCsv, fetchSheet, autoMap, FIELDS, KNOWN_TICKETS, typeFromText, parseDate, yes, slug } from './importer';
import { pushToUser } from '../push';
import { crm, mondaySalesReport, seedSampleCrm } from './crm';
import { home } from './home';
import { connect } from '../connectors/routes';
import { tests } from './testaccounts';
import { peek } from './peek';
import { tickets, prices, invoices, portalTickets, seedSampleTickets, clearSampleTickets } from './tickets';
import { capture, seedSampleCosts } from './capture';
import { rollDemo } from './demo';
import { roads, parseLsd, lsdLocation, fmtLsd } from './roads';
import { calendar } from './calendar';
import { space, comments, seedSampleSpace, clearSampleSpace } from './space';
import { safety, journeys, portalSafety, journeyFromStatus, seedSampleSafety, clearSampleSafety } from './safety';
import { timesheets, seedSampleTime, clearSampleTime } from './timesheets';
import { finance } from './finance';
import { accounts, seedSampleAccounts, clearSampleAccounts } from './accounts';
import { quotes, portalQuotes, seedSampleQuotes, clearSampleQuotes } from './quotes';
import { fieldcap } from './fieldcap';
import { reports, seedSampleReports, clearSampleReports } from './reports';
import { seedSampleFinance, clearSampleFinance } from './finance-sample';
import { field, portalReports, seedSampleField, clearSampleField } from './field';
import { companyDb } from '../db/companies';
import { sendEmail, shell, esc } from '../email';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const ops = new Hono<Ctx>();
ops.use('*', tenantMiddleware as any);
// Every change is written to the audit log after it runs, including the ones refused below.
ops.use('*', auditWrites as any);
// Customers (or an owner viewing as one) only ever reach the portal and the company meta.
ops.use('*', async (c, next) => {
  const t = c.get('tenant');
  const path = c.req.path.replace(/^\/api\/ops/, '');
  if (t.role === 'customer' && !(path === '/meta' || path === '/ai-policy/me' || path.startsWith('/portal'))) return c.json({ error: 'Not available in the customer portal.' }, 403);
  if (t.role === 'field' && /^\/(customers|import|admin|members|people$|jobs$|crm|connect|home|test-accounts|finance|fieldcap|reports|accounts|quotes)/.test(path)) return c.json({ error: 'Not available for field staff.' }, 403);
  if (path.startsWith('/portal') && t.role !== 'customer') return c.json({ error: 'The portal is for customers. Owners can preview it with View as → Customer.' }, 403);
  await next();
});
// Team mode mutes the market side: the facility browser and the AER prospect list are refused on the server.
ops.use('*', async (c, next) => {
  const path = c.req.path.replace(/^\/api\/ops/, '');
  if (/^\/(sites|crm\/prospects)(\/|$)/.test(path)) return marketGuard(c as any, next);
  await next();
});
ops.route('/audit', audit);
ops.route('/records', records);
ops.route('/sites', sites);
ops.route('/team-view', teamView);
ops.route('/crm', crm);
ops.route('/home', home);
ops.route('/connect', connect);
ops.route('/test-accounts', tests);
ops.route('/peek', peek);
ops.route('/tickets', tickets);
ops.route('/prices', prices);
ops.route('/invoices', invoices);
ops.route('/portal/tickets', portalTickets);
ops.route('/capture', capture);
ops.route('/roads', roads);
ops.route('/calendar', calendar);
ops.route('/portal/calendar', calendar);
ops.route('/space', space);
ops.route('/comments', comments);
ops.route('/portal/comments', comments);
ops.route('/safety', safety);
ops.route('/journeys', journeys);
ops.route('/portal/safety', portalSafety);
ops.route('/timesheets', timesheets);
ops.route('/finance', finance);
ops.route('/accounts', accounts);
ops.route('/quotes', quotes);
ops.route('/portal/quotes', portalQuotes);
ops.route('/fieldcap', fieldcap);
ops.route('/reports', reports);
ops.route('/field', field);
ops.route('/sms', smsRoutes);
ops.route('/loadout', loadout);
ops.route('/portal/reports', portalReports);
ops.onError((e, c) => c.json({ error: e.message }, ((e as any).status ?? 400) as any));

const T = (c: Context<Ctx>) => c.get('tenant');
const id = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const numOrNull = (v: unknown) => v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v);
const hm = (iso: string) => iso.slice(11, 16);

// ---------------- meta ----------------
ops.get('/meta', async c => {
  const t = T(c);
  await ensureUnitTypes(t.db);
  const [yards, types, sample, counts] = await Promise.all([
    t.db.prepare('SELECT * FROM yards ORDER BY name').all<any>().then(r => r.results),
    t.db.prepare('SELECT * FROM unit_types ORDER BY sort, label').all<any>().then(r => r.results),
    hasSample(t.db),
    t.db.prepare(`SELECT (SELECT COUNT(*) FROM units WHERE status<>'retired') units, (SELECT COUNT(*) FROM people WHERE status<>'inactive') people, (SELECT COUNT(*) FROM customers) customers, (SELECT COUNT(*) FROM jobs) jobs`).first<any>(),
  ]);
  return c.json({ viewing: t.viewing, personId: t.personId, customerId: t.customerId, company: t.company, role: t.role, permissions: permissions(t.role), settings: t.settings, today: localToday(t.company.timezone), yards, types, sample, counts });
});

// ---------------- the board (one day) ----------------
const DOWN_STATUS = ['out_of_service', 'in_shop'];
const JOB_DONE = ['complete', 'ticketed', 'invoiced', 'cancelled'];
/** Unfinished job bookings on a unit from today through the next week: what a truck going down puts at risk. */
export async function bookingsAtRisk(db: D1Database, unitId: string, today: string) {
  return (await db.prepare(`SELECT b.id, b.start_at, b.end_at, j.id job_id, j.number, c.name customer FROM bookings b JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id
    WHERE b.unit_id=? AND b.kind='job' AND b.end_at > ? AND b.start_at < ? AND j.status NOT IN ('complete','ticketed','invoiced','cancelled') ORDER BY b.start_at`).bind(unitId, today + 'T00:00', addDays(today, 7) + 'T00:00').all<any>()).results;
}
const riskWhen = (iso: string, today: string) => `${dateOf(iso) === today ? 'today' : dateOf(iso) === addDays(today, 1) ? 'tomorrow' : dateOf(iso).slice(5)} ${hm(iso)}`;
const riskLine = (rows: any[], today: string) => rows.length ? `Needs a replacement truck: ${rows.slice(0, 4).map(r => `${r.number} (${r.customer}) ${riskWhen(r.start_at, today)}`).join('; ')}${rows.length > 4 ? `; and ${rows.length - 4} more` : ''}.` : '';
/** Short form, today's jobs by number first: "J-24202 needs a truck today, 7 more this week". */
const riskTitle = (rows: any[], today: string) => {
  const now = rows.filter(r => dateOf(r.start_at) <= today), later = rows.length - now.length;
  if (!now.length) return rows.length === 1 ? `${rows[0].number} needs a truck ${riskWhen(rows[0].start_at, today).split(' ')[0]}` : `${rows.length} jobs this week need a truck`;
  return `${now.map(r => r.number).join(', ')} ${now.length === 1 ? 'needs' : 'need'} a truck today${later ? `, ${later} more this week` : ''}`;
};

ops.get('/board', async c => {
  const t = T(c); const db = t.db;
  const date = c.req.query('date') ?? localToday(t.company.timezone);
  if (!DAY.test(date)) throw new Error('Bad date');
  const next = addDays(date, 1);
  const [units, types, yards, people, certs, off, bookings, crew, jobs] = await Promise.all([
    db.prepare(`SELECT u.*, y.name yard FROM units u LEFT JOIN yards y ON y.id=u.yard_id WHERE u.status<>'retired'`).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM unit_types ORDER BY sort').all<UnitType & { sort: number }>().then(r => r.results),
    db.prepare('SELECT * FROM yards ORDER BY name').all<any>().then(r => r.results),
    db.prepare(`SELECT p.*, y.name yard FROM people p LEFT JOIN yards y ON y.id=p.yard_id WHERE p.status<>'inactive' ORDER BY p.name`).all<Person & any>().then(r => r.results),
    db.prepare('SELECT person_id,name,expires FROM certifications').all<Cert>().then(r => r.results),
    db.prepare('SELECT * FROM time_off WHERE start_date<=? AND end_date>=?').bind(date, date).all<any>().then(r => r.results),
    db.prepare(`SELECT b.*, j.number, j.title, j.status job_status, j.priority, c.name customer, s.lsd, s.name site_name, s.lat, s.lon FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`).bind(next + 'T00:00', date + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT cr.*, p.name FROM crew cr JOIN people p ON p.id=cr.person_id JOIN bookings b ON b.id=cr.booking_id WHERE b.start_at < ? AND b.end_at > ?`).bind(next + 'T00:00', date + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT j.*, c.name customer, s.lsd, s.name site_name, s.lat, s.lon FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id
      WHERE (j.req_date=? OR j.id IN (SELECT job_id FROM bookings WHERE start_at < ? AND end_at > ? AND job_id IS NOT NULL)) AND j.status<>'cancelled' ORDER BY j.priority='urgent' DESC, j.req_start`).bind(date, next + 'T00:00', date + 'T00:00').all<any>().then(r => r.results),
  ]);
  const unitType = new Map(units.map(u => [u.id, u.type]));
  const typeSort = new Map(types.map(x => [x.code, x.sort]));
  // A job booked on a truck that has since gone down (failed pre-trip, out of service, into the shop) needs a replacement.
  const downUnit = new Map(units.filter(u => DOWN_STATUS.includes(u.status)).map(u => [u.id, u]));
  const needsUnit = (b: any) => { const u = b.kind === 'job' && !JOB_DONE.includes(b.job_status ?? '') ? downUnit.get(b.unit_id) : null; return u ? { unit_no: u.unit_no as string, status: u.status as string, reason: (u.status_note || '') as string } : null; };
  const outBookings = bookings.map(b => ({ ...b, needs_unit: needsUnit(b), crew: crew.filter(x => x.booking_id === b.id).map(x => ({ person_id: x.person_id, name: x.name, role: x.role })) }));
  const outJobs = jobs.map(j => {
    const needs: { type: string; qty: number }[] = JSON.parse(j.needs || '[]');
    const mine = bookings.filter(b => b.job_id === j.id);
    const fill = needs.map(n => ({ ...n, booked: mine.filter(b => unitType.get(b.unit_id) === n.type).length }));
    const missingCrew = mine.filter(b => { const ty = types.find(x => x.code === unitType.get(b.unit_id)); return ty?.powered && !crew.some(x => x.booking_id === b.id && x.role === 'operator'); }).length;
    const down = mine.map(b => ({ b, u: needsUnit({ ...b, job_status: j.status }) })).filter(x => x.u).map(x => ({ booking_id: x.b.id as string, start_at: x.b.start_at as string, end_at: x.b.end_at as string, ...x.u! }));
    return { ...j, needs: fill, open: fill.reduce((n, f) => n + Math.max(0, f.qty - f.booked), 0), missingCrew, down };
  });
  const outUnits = units.map(u => {
    const blocks: string[] = [];
    if (u.status === 'in_shop') blocks.push('In shop');
    if (u.status === 'out_of_service') blocks.push('Out of service');
    const sv = serviceState(u, date);
    if (sv.blocked) blocks.push(`Service: ${sv.blocked}`);
    if (u.cvip_expiry && u.cvip_expiry < date) blocks.push('CVIP expired');
    if (u.reg_expiry && u.reg_expiry < date) blocks.push('Registration expired');
    const warns: string[] = [];
    if (sv.warn) warns.push(`Service: ${sv.warn}`);
    if (u.cvip_expiry && u.cvip_expiry >= date && u.cvip_expiry <= addDays(date, t.settings.expiryWarnDays)) warns.push(`CVIP ${u.cvip_expiry}`);
    return { id: u.id, unit_no: u.unit_no, type: u.type, yard_id: u.yard_id, yard: u.yard, make: u.make, model: u.model, status: u.status, status_note: u.status_note, sample: u.sample, blocks, warns, hours: bookings.filter(b => b.unit_id === u.id && b.kind === 'job').reduce((n, b) => n + hoursOnDay(b.start_at, b.end_at, date), 0) };
  }).sort((a, b) => (typeSort.get(a.type) ?? 99) - (typeSort.get(b.type) ?? 99) || a.unit_no.localeCompare(b.unit_no, 'en', { numeric: true }));
  const outPeople = people.map(p => {
    const mine = crew.filter(x => x.person_id === p.id).map(x => bookings.find(b => b.id === x.booking_id)!).filter(Boolean);
    const quals: Record<string, { ok: boolean; blocks: string[]; warns: string[] }> = {};
    for (const ty of types) if (ty.powered) quals[ty.code] = qualify(p, certs, ty, 'operator', date, t.settings.expiryWarnDays);
    const anyType = types.find(x => x.powered && x.code === 'pickup') ?? types[0];
    const swamper = anyType ? qualify(p, certs, { ...anyType, tickets: '["H2S Alive","Standard First Aid"]' }, 'swamper', date, t.settings.expiryWarnDays) : { ok: true, blocks: [], warns: [] };
    return { id: p.id, name: p.name, position: p.position, yard_id: p.yard_id, yard: p.yard, phone: p.phone, licence_class: p.licence_class, air_brake: p.air_brake, status: p.status, sample: p.sample,
      off: off.find(o => o.person_id === p.id) ?? null, hours: mine.reduce((n, b) => n + hoursOnDay(b.start_at, b.end_at, date), 0), bookings: mine.map(b => b.id), quals, swamper };
  });
  return c.json({ date, today: localToday(t.company.timezone), settings: t.settings, yards, types, units: outUnits, people: outPeople, bookings: outBookings, jobs: outJobs });
});

// ---------------- availability (a week at a glance) ----------------
ops.get('/availability', async c => {
  const t = T(c); const db = t.db;
  const from = c.req.query('from') ?? localToday(t.company.timezone);
  const days = Math.min(21, Math.max(1, Number(c.req.query('days') ?? 7)));
  if (!DAY.test(from)) throw new Error('Bad date');
  const to = addDays(from, days);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const [units, types, bookings, jobs, off, people] = await Promise.all([
    db.prepare(`SELECT u.*, y.name yard FROM units u LEFT JOIN yards y ON y.id=u.yard_id WHERE u.status<>'retired'`).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM unit_types ORDER BY sort').all<any>().then(r => r.results),
    db.prepare(`SELECT b.id,b.unit_id,b.kind,b.start_at,b.end_at,b.note,j.number,j.title,c.name customer FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.start_at < ? AND b.end_at > ?`).bind(to + 'T00:00', from + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT id,req_date,needs,status FROM jobs WHERE req_date>=? AND req_date<? AND status NOT IN ('cancelled')`).bind(from, to).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM time_off WHERE start_date<? AND end_date>=?').bind(to, from).all<any>().then(r => r.results),
    db.prepare(`SELECT COUNT(*) n FROM people WHERE status='active'`).first<{ n: number }>(),
  ]);
  const ws = t.settings.dayStart, we = t.settings.dayEnd, workday = we - ws;
  const typeSort = new Map(types.map((x: any) => [x.code, x.sort]));
  const unitsOut = units.map(u => ({
    id: u.id, unit_no: u.unit_no, type: u.type, yard: u.yard, yard_id: u.yard_id, make: u.make, model: u.model, status: u.status, status_note: u.status_note, sample: u.sample, service_due_date: u.service_due_date, cvip_expiry: u.cvip_expiry,
    days: dates.map(d => {
      const mine = bookings.filter(b => b.unit_id === u.id && b.start_at < addDays(d, 1) + 'T00:00' && b.end_at > d + 'T00:00');
      const segs = mine.map(b => {
        const s = Math.max(0, (Date.parse(b.start_at + ':00Z') - Date.parse(d + 'T00:00:00Z')) / 3600_000);
        const e = Math.min(24, (Date.parse(b.end_at + ':00Z') - Date.parse(d + 'T00:00:00Z')) / 3600_000);
        return { id: b.id, kind: b.kind, s, e, label: b.kind === 'job' ? `${b.number} · ${b.customer}` : b.note || b.kind, job: b.number ?? null };
      });
      const inWork = segs.reduce((n, g) => n + Math.max(0, Math.min(g.e, we) - Math.max(g.s, ws)), 0);
      let state: string = inWork === 0 ? 'free' : inWork >= Math.min(8, workday * 0.6) ? 'full' : 'partial';
      let reason = '';
      if (segs.some(g => g.kind === 'maintenance')) { state = 'shop'; reason = segs.find(g => g.kind === 'maintenance')!.label; }
      const sv = serviceState(u, d);
      if (sv.blocked && state !== 'shop') { state = 'service'; reason = `Service: ${sv.blocked}`; }
      if (u.cvip_expiry && u.cvip_expiry < d) { state = 'blocked'; reason = 'CVIP expired'; }
      if (u.status === 'in_shop' && state !== 'shop') { state = 'shop'; reason = u.status_note || 'In shop'; }
      if (u.status === 'out_of_service') { state = 'oos'; reason = u.status_note || 'Out of service'; }
      return { date: d, state, reason, booked: +inWork.toFixed(1), segs };
    }),
  })).sort((a, b) => (typeSort.get(a.type) ?? 99) - (typeSort.get(b.type) ?? 99) || a.unit_no.localeCompare(b.unit_no, 'en', { numeric: true }));
  const powered = new Set(types.filter((x: any) => x.powered).map((x: any) => x.code));
  const summary = dates.map((d, i) => {
    const us = unitsOut.filter(u => powered.has(u.type));
    const needed = jobs.filter(j => j.req_date === d).reduce((n, j) => n + JSON.parse(j.needs || '[]').reduce((m: number, x: any) => m + x.qty, 0), 0);
    const bookedUnits = new Set(bookings.filter(b => b.kind === 'job' && b.start_at < addDays(d, 1) + 'T00:00' && b.end_at > d + 'T00:00').map(b => b.unit_id));
    return { date: d, free: us.filter(u => u.days[i].state === 'free').length, partial: us.filter(u => u.days[i].state === 'partial').length, full: us.filter(u => u.days[i].state === 'full').length,
      down: us.filter(u => ['shop', 'service', 'oos', 'blocked'].includes(u.days[i].state)).length, total: us.length, jobs: jobs.filter(j => j.req_date === d).length, unitsNeeded: needed, unitsBooked: bookedUnits.size,
      peopleOff: off.filter(o => o.start_date <= d && o.end_date >= d).length, people: people?.n ?? 0 };
  });
  return c.json({ from, days, dates, workday: { start: ws, end: we }, types, units: unitsOut, summary });
});

// ---------------- booking ----------------
ops.post('/check', async c => {
  const t = T(c);
  const b = await c.req.json<BookingIn>();
  return c.json({ conflicts: await checkBooking(t.db, t.settings, b) });
});

async function bookingSummary(db: D1Database, bookingId: string) {
  return db.prepare(`SELECT b.*, u.unit_no, j.number, j.title, j.customer_id, c.name customer FROM bookings b JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.id=?`).bind(bookingId).first<any>();
}
async function names(db: D1Database, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const r = (await db.prepare(`SELECT id,name FROM people WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<any>()).results;
  return new Map(r.map(x => [x.id, x.name]));
}
async function refreshJobStatus(db: D1Database, jobId: string | null | undefined) {
  if (!jobId) return;
  const j = await db.prepare('SELECT status FROM jobs WHERE id=?').bind(jobId).first<any>();
  if (!j) return;
  const n = (await db.prepare('SELECT COUNT(*) n FROM bookings WHERE job_id=?').bind(jobId).first<{ n: number }>())!.n;
  if (n > 0 && j.status === 'requested') await db.prepare(`UPDATE jobs SET status='scheduled', updated_at=? WHERE id=?`).bind(nowIso(), jobId).run();
  if (n === 0 && j.status === 'scheduled') await db.prepare(`UPDATE jobs SET status='requested', updated_at=? WHERE id=?`).bind(nowIso(), jobId).run();
}

ops.post('/bookings', async c => {
  const t = need(c, 'book');
  const b = await c.req.json<BookingIn & { note?: string }>();
  const kind = ['job', 'maintenance', 'reserved'].includes(b.kind ?? 'job') ? (b.kind ?? 'job') : 'job';
  const crew = (b.crew ?? []).filter((x, i, a) => x.person_id && a.findIndex(y => y.person_id === x.person_id) === i).map(x => ({ person_id: x.person_id, role: ['operator', 'swamper', 'supervisor'].includes(x.role) ? x.role : 'swamper' }));
  const conflicts = await checkBooking(t.db, t.settings, { ...b, kind, crew });
  if (conflicts.some(x => x.level === 'block')) return c.json({ error: 'Conflicts', conflicts }, 409);
  const bid = id('bk');
  await t.db.batch([
    t.db.prepare('INSERT INTO bookings (id,unit_id,job_id,kind,start_at,end_at,note,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(bid, b.unit_id, kind === 'job' ? b.job_id ?? null : null, kind, b.start_at, b.end_at, str(b.note, 300), t.actor, nowIso()),
    ...crew.map(x => t.db.prepare('INSERT INTO crew (booking_id,person_id,role) VALUES (?,?,?)').bind(bid, x.person_id, x.role)),
  ]);
  await refreshJobStatus(t.db, b.job_id);
  const s = await bookingSummary(t.db, bid);
  const nm = await names(t.db, crew.map(x => x.person_id));
  const who = crew.map(x => `${nm.get(x.person_id)}${x.role !== 'operator' ? ` (${x.role})` : ''}`).join(', ');
  await logEvent(t.db, {
    kind: kind === 'job' ? 'booked' : 'maintenance', actor: t.actor,
    title: kind === 'job' ? `${s.unit_no} booked on ${s.number ?? 'a job'}${who ? ` with ${who}` : ''}` : `${s.unit_no} ${kind === 'maintenance' ? 'booked into the shop' : 'reserved'}${b.note ? `: ${b.note}` : ''}`,
    body: `${b.start_at.replace('T', ' ')} → ${dateOf(b.end_at) === dateOf(b.start_at) ? hm(b.end_at) : b.end_at.replace('T', ' ')}${s.customer ? ` · ${s.customer}` : ''}${conflicts.length ? `\nWarnings accepted: ${conflicts.map(x => x.msg).join(' ')}` : ''}`,
    links: [['unit', b.unit_id], ['job', s.job_id], ['customer', s.customer_id], ...crew.map(x => ['person', x.person_id] as [Entity, string])],
  });
  return c.json({ id: bid, conflicts });
});

ops.patch('/bookings/:id', async c => {
  const t = need(c, 'book');
  const cur = await bookingSummary(t.db, c.req.param('id'));
  if (!cur) throw new Error('Booking not found');
  const b = await c.req.json<Partial<BookingIn> & { note?: string }>();
  const oldCrew = (await t.db.prepare('SELECT person_id, role FROM crew WHERE booking_id=?').bind(cur.id).all<any>()).results;
  const next = { booking_id: cur.id, unit_id: b.unit_id ?? cur.unit_id, job_id: cur.job_id, kind: cur.kind, start_at: b.start_at ?? cur.start_at, end_at: b.end_at ?? cur.end_at, crew: b.crew ?? oldCrew };
  const conflicts = await checkBooking(t.db, t.settings, next);
  if (conflicts.some(x => x.level === 'block')) return c.json({ error: 'Conflicts', conflicts }, 409);
  await t.db.batch([
    t.db.prepare('UPDATE bookings SET unit_id=?, start_at=?, end_at=?, note=? WHERE id=?').bind(next.unit_id, next.start_at, next.end_at, b.note != null ? str(b.note, 300) : cur.note, cur.id),
    t.db.prepare('DELETE FROM crew WHERE booking_id=?').bind(cur.id),
    ...next.crew.map(x => t.db.prepare('INSERT INTO crew (booking_id,person_id,role) VALUES (?,?,?)').bind(cur.id, x.person_id, x.role)),
  ]);
  const s = await bookingSummary(t.db, cur.id);
  const nm = await names(t.db, [...new Set([...oldCrew, ...next.crew].map(x => x.person_id))]);
  const changes: string[] = [];
  if (next.unit_id !== cur.unit_id) changes.push(`moved to ${s.unit_no}`);
  if (next.start_at !== cur.start_at || next.end_at !== cur.end_at) changes.push(`now ${next.start_at.replace('T', ' ')}–${hm(next.end_at)}`);
  const added = next.crew.filter(x => !oldCrew.some(o => o.person_id === x.person_id)).map(x => nm.get(x.person_id));
  const removed = oldCrew.filter(o => !next.crew.some(x => x.person_id === o.person_id)).map(x => nm.get(x.person_id));
  if (added.length) changes.push(`added ${added.join(', ')}`);
  if (removed.length) changes.push(`removed ${removed.join(', ')}`);
  const moved = next.unit_id !== cur.unit_id;
  if (changes.length) await logEvent(t.db, { kind: 'booked', actor: t.actor, title: moved ? `${s.number ?? 'Booking'} moved from ${cur.unit_no} to ${s.unit_no}${changes.length > 1 ? `; ${changes.slice(1).join('; ')}` : ''}` : `${s.number ?? 'Booking'} on ${s.unit_no}: ${changes.join('; ')}`, body: s.customer ?? '',
    links: [['unit', cur.unit_id], ['unit', next.unit_id], ['job', cur.job_id], ['customer', cur.customer_id], ...[...oldCrew, ...next.crew].map(x => ['person', x.person_id] as [Entity, string])] });
  // A different truck for the same job: tell the crew on it, so the change reaches the phone that needs it.
  if (next.unit_id !== cur.unit_id && cur.kind === 'job' && next.crew.length && !t.viewing) {
    const linked = (await c.env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND person_id IN (${next.crew.map(() => '?').join(',')})`).bind(t.company.id, ...next.crew.map(x => x.person_id)).all<any>().catch(() => ({ results: [] as any[] }))).results;
    for (const l of linked) await pushToUser(c.env, l.user_id, { title: `${s.number ?? 'Your job'}: you are now on ${s.unit_no}`, body: `${cur.unit_no} is off this job. ${next.start_at.replace('T', ' ')}${s.customer ? ` · ${s.customer}` : ''}`, url: `/sheets/${dateOf(next.start_at)}` }).catch(() => 0);
  }
  return c.json({ ok: true, conflicts });
});

ops.delete('/bookings/:id', async c => {
  const t = need(c, 'book');
  const cur = await bookingSummary(t.db, c.req.param('id'));
  if (!cur) throw new Error('Booking not found');
  const crew = (await t.db.prepare('SELECT person_id FROM crew WHERE booking_id=?').bind(cur.id).all<any>()).results;
  await t.db.batch([t.db.prepare('DELETE FROM crew WHERE booking_id=?').bind(cur.id), t.db.prepare('DELETE FROM bookings WHERE id=?').bind(cur.id)]);
  await refreshJobStatus(t.db, cur.job_id);
  await logEvent(t.db, { kind: 'unbooked', actor: t.actor, title: cur.kind === 'job' ? `${cur.unit_no} taken off ${cur.number}` : `${cur.unit_no} ${cur.kind} block removed`, body: `${cur.start_at.replace('T', ' ')}–${hm(cur.end_at)}`,
    links: [['unit', cur.unit_id], ['job', cur.job_id], ['customer', cur.customer_id], ...crew.map(x => ['person', x.person_id] as [Entity, string])] });
  return c.json({ ok: true });
});

ops.post('/suggest', async c => {
  const t = T(c);
  const { job_id, replace_booking } = await c.req.json<{ job_id: string; replace_booking?: string }>();
  return c.json(await suggest(c.env, t, job_id, replace_booking ? String(replace_booking) : undefined));
});

// ---------------- fleet ----------------
ops.get('/units', async c => {
  const t = T(c);
  const rows = (await t.db.prepare(`SELECT u.*, y.name yard, ut.label type_label FROM units u LEFT JOIN yards y ON y.id=u.yard_id LEFT JOIN unit_types ut ON ut.code=u.type ORDER BY ut.sort, u.unit_no`).all<any>()).results;
  // What a truck costs to own is owner/office information; everyone else gets the list without it.
  if (!can(t.role, 'finance')) for (const r of rows) delete r.daily_cost;
  return c.json({ units: rows });
});
ops.get('/units/:id', async c => {
  const t = T(c); const today = localToday(t.company.timezone);
  const u = await t.db.prepare(`SELECT u.*, y.name yard, ut.label type_label, ut.licence_class, ut.air_brake need_air, ut.tickets need_tickets, ut.powered FROM units u LEFT JOIN yards y ON y.id=u.yard_id LEFT JOIN unit_types ut ON ut.code=u.type WHERE u.id=? OR u.unit_no=?`).bind(c.req.param('id'), c.req.param('id')).first<any>();
  if (!u) throw Object.assign(new Error('Unit not found'), { status: 404 });
  if (!can(t.role, 'finance')) delete u.daily_cost;
  const [upcoming, events, stats] = await Promise.all([
    t.db.prepare(`SELECT b.*, j.number, j.title, j.status job_status, c.name customer, (SELECT GROUP_CONCAT(p.name, ', ') FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=b.id) crew FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.unit_id=? AND b.end_at >= ? ORDER BY b.start_at LIMIT 40`).bind(u.id, addDays(today, -1) + 'T00:00').all<any>().then(r => r.results),
    timeline(t.db, 'unit', u.id),
    t.db.prepare(`SELECT COUNT(*) jobs, COALESCE(SUM((julianday(end_at)-julianday(start_at))*24),0) hours FROM bookings WHERE unit_id=? AND kind='job' AND start_at >= ? AND start_at < ?`).bind(u.id, addDays(today, -30) + 'T00:00', today + 'T00:00').first<any>(),
  ]);
  return c.json({ unit: u, upcoming, timeline: events, stats: { ...stats, utilization: Math.round((stats.hours / (30 * (t.settings.dayEnd - t.settings.dayStart))) * 100) } });
});

const UNIT_FIELDS = ['unit_no', 'type', 'make', 'model', 'year', 'vin', 'plate', 'yard_id', 'status', 'status_note', 'reg_expiry', 'cvip_expiry', 'odometer_km', 'engine_hours', 'service_interval_days', 'service_interval_km', 'last_service_date', 'last_service_km', 'service_due_date', 'capacity', 'day_rate', 'notes', 'service_interval_hours', 'last_service_hours'];
const NUM_FIELDS = new Set(['service_interval_hours', 'last_service_hours', 'year', 'odometer_km', 'engine_hours', 'service_interval_days', 'service_interval_km', 'last_service_km', 'day_rate', 'licence_class', 'air_brake', 'hours', 'crew_size']);
const clean = (k: string, v: unknown) => NUM_FIELDS.has(k) ? numOrNull(v) : (v === '' || v == null) && /date|expiry/.test(k) ? null : str(v, k === 'notes' || k === 'scope' ? 4000 : 200);

ops.post('/units', async c => {
  const t = need(c, 'fleet.write');
  const b = await c.req.json<any>();
  if (!str(b.unit_no)) throw new Error('A unit number is required.');
  if (!str(b.type)) throw new Error('Pick a unit type.');
  if (await t.db.prepare('SELECT 1 FROM units WHERE unit_no=?').bind(str(b.unit_no)).first()) throw new Error(`Unit ${b.unit_no} already exists.`);
  const uid = id('u'); const now = nowIso();
  const vals = UNIT_FIELDS.map(k => clean(k, b[k] ?? (k === 'status' ? 'active' : null)));
  await t.db.prepare(`INSERT INTO units (id,${UNIT_FIELDS.join(',')},created_at,updated_at) VALUES (?,${UNIT_FIELDS.map(() => '?').join(',')},?,?)`).bind(uid, ...vals.map(v => v ?? (typeof v === 'string' ? '' : null)), now, now).run();
  await t.db.prepare(`UPDATE units SET status=COALESCE(NULLIF(status,''),'active'), status_note=COALESCE(status_note,''), make=COALESCE(make,''), model=COALESCE(model,''), vin=COALESCE(vin,''), plate=COALESCE(plate,''), capacity=COALESCE(capacity,''), notes=COALESCE(notes,'') WHERE id=?`).bind(uid).run();
  await logEvent(t.db, { kind: 'created', actor: t.actor, title: `${b.unit_no} added to the fleet`, body: [b.make, b.model, b.year].filter(Boolean).join(' '), links: [['unit', uid]] });
  return c.json({ id: uid });
});

ops.patch('/units/:id', async c => {
  const t = need(c, 'fleet.write');
  const cur = await t.db.prepare('SELECT * FROM units WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!cur) throw new Error('Unit not found');
  const b = await c.req.json<any>();
  const keys = UNIT_FIELDS.filter(k => k in b && k !== 'unit_no' || (k === 'unit_no' && b.unit_no && b.unit_no !== cur.unit_no));
  if (!keys.length) return c.json({ ok: true });
  const vals = keys.map(k => clean(k, b[k]));
  await t.db.prepare(`UPDATE units SET ${keys.map(k => `${k}=?`).join(',')}, updated_at=? WHERE id=?`).bind(...vals.map((v, i) => v ?? (NUM_FIELDS.has(keys[i]) || /date|expiry/.test(keys[i]) ? null : '')), nowIso(), cur.id).run();
  const diffs = keys.filter((k, i) => String(cur[k] ?? '') !== String(vals[i] ?? '')).map((k, i) => `${k.replace(/_/g, ' ')}: ${cur[k] ?? '—'} → ${clean(k, b[k]) ?? '—'}`);
  if (diffs.length) {
    const statusChange = keys.includes('status') && cur.status !== b.status;
    // Going down with work booked: say which jobs need a replacement, in the log and to dispatch.
    const today = localToday(t.company.timezone);
    const risk = statusChange && cur.status === 'active' && DOWN_STATUS.includes(b.status) ? await bookingsAtRisk(t.db, cur.id, today) : [];
    const what = ({ active: 'back in service', in_shop: 'into the shop', out_of_service: 'out of service', retired: 'retired' } as any)[b.status] ?? b.status;
    await logEvent(t.db, { kind: statusChange ? 'status' : 'edit', actor: t.actor, title: statusChange ? `${cur.unit_no} ${what}${risk.length ? ` · ${riskTitle(risk, today)}` : ''}` : `${cur.unit_no} details updated`, body: [riskLine(risk, today), ...diffs].filter(Boolean).join('\n'),
      links: [['unit', cur.id], ...risk.map(r => ['job', r.job_id] as [Entity, string])] });
    if (risk.length) await tellDispatch(c.env, t, `${cur.unit_no} ${what}: ${riskTitle(risk, today)}`, `${riskLine(risk, today)}${b.status_note ? ` ${str(b.status_note, 100)}` : ''}`.slice(0, 220), `/board?d=${dateOf(risk[0].start_at)}`);
    return c.json({ ok: true, affected: risk, needs: risk.length ? riskTitle(risk, today) : '' });
  }
  return c.json({ ok: true, affected: [] });
});

ops.post('/units/:id/serviced', async c => {
  const t = need(c, 'fleet.write');
  const u = await t.db.prepare('SELECT * FROM units WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!u) throw new Error('Unit not found');
  const b = await c.req.json<{ date?: string; km?: number; hours?: number; note?: string }>().catch(() => ({} as any));
  const date = b.date && DAY.test(b.date) ? b.date : localToday(T(c).company.timezone);
  const due = u.service_interval_days ? addDays(date, u.service_interval_days) : null;
  await t.db.prepare(`UPDATE units SET last_service_date=?, last_service_km=COALESCE(?, odometer_km), odometer_km=COALESCE(?, odometer_km), service_due_date=?, last_service_hours=COALESCE(?, engine_hours), engine_hours=COALESCE(?, engine_hours), status=CASE WHEN status='in_shop' THEN 'active' ELSE status END, updated_at=? WHERE id=?`)
    .bind(date, numOrNull(b.km), numOrNull(b.km), due, numOrNull(b.hours), numOrNull(b.hours), nowIso(), u.id).run();
  await logEvent(t.db, { kind: 'maintenance', actor: t.actor, title: `${u.unit_no} serviced`, body: `${b.note ? b.note + '\n' : ''}${b.km ? `${Number(b.km).toLocaleString('en-CA')} km · ` : ''}next due ${due ?? 'not scheduled'}`, links: [['unit', u.id]] });
  return c.json({ ok: true, service_due_date: due });
});

// ---------------- field: status from the truck, pre-trip inspections ----------------
async function onJobCrew(t: Tenant, jobId: string) {
  if (['owner', 'dispatcher'].includes(t.role)) return true;
  if (t.role !== 'field' || !t.personId) return false;
  return !!(await t.db.prepare('SELECT 1 FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.job_id=? AND cr.person_id=?').bind(jobId, t.personId).first());
}
async function tellDispatch(env: Env, t: Tenant, title: string, body: string, url: string) {
  const disp = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','dispatcher')`).bind(t.company.id).all<any>()).results;
  if (!t.viewing) for (const d of disp) await pushToUser(env, d.user_id, { title, body, url });
}
const FIELD_STEPS: Record<string, string> = { dispatched: 'on the way', on_site: 'on site', complete: 'done' };
ops.post('/jobs/:id/field-status', async c => {
  const t = T(c);
  const j = await t.db.prepare('SELECT j.*, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.id=?').bind(c.req.param('id')).first<any>();
  if (!j) throw new Error('Job not found');
  if (!(await onJobCrew(t, j.id))) throw Object.assign(new Error('Only the crew on this job can update it from the field.'), { status: 403 });
  const { status, note } = await c.req.json<{ status: string; note?: string }>();
  if (!FIELD_STEPS[status]) throw new Error('Unknown status');
  await t.db.prepare('UPDATE jobs SET status=?, updated_at=? WHERE id=?').bind(status, nowIso(), j.id).run();
  await logEvent(t.db, { kind: 'status', actor: t.actor, title: `${j.number} ${FIELD_STEPS[status]}${t.role === 'field' ? ` (${t.actor})` : ''}`, body: str(note, 500), links: [['job', j.id], ['customer', j.customer_id], ['person', t.personId]] });
  await journeyFromStatus(t, (c.get('user') as User).id, j.id, status).catch(e => console.error('journey', e));
  if (status !== 'dispatched') await tellDispatch(c.env, t, `${j.number} ${FIELD_STEPS[status]}`, `${j.customer} · ${t.actor}${note ? ` · ${str(note, 80)}` : ''}`, `/jobs/${j.id}`);
  return c.json({ ok: true });
});

const PRETRIP = ['Engine start and gauges', 'Lights and signals', 'Brakes and air system', 'Tires and wheels', 'Steering', 'Fluid leaks', 'Vac / pump system and hoses', 'H2S monitor (bump tested)', 'Fire extinguisher', 'First aid and spill kit', 'Registration, insurance, CVIP decal'];
ops.get('/pretrip-items', c => c.json({ items: PRETRIP }));
ops.post('/units/:id/inspection', async c => {
  const t = T(c);
  if (!['owner', 'dispatcher', 'field'].includes(t.role)) throw Object.assign(new Error('Your role cannot submit inspections.'), { status: 403 });
  const u = await t.db.prepare('SELECT * FROM units WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!u) throw new Error('Unit not found');
  const b = await c.req.json<{ kind?: string; items: { item: string; ok: boolean; note?: string }[]; odometer_km?: number; notes?: string; photo?: string }>();
  const items = (b.items ?? []).slice(0, 30).map(x => ({ item: str(x.item, 80), ok: !!x.ok, note: str(x.note, 200) }));
  if (!items.length) throw new Error('Check the items first.');
  const failed = items.filter(x => !x.ok);
  const photo = typeof b.photo === 'string' && b.photo.startsWith('data:image/') && b.photo.length < 900_000 ? b.photo : null;
  const id = `in-${crypto.randomUUID().slice(0, 8)}`;
  const km = numOrNull(b.odometer_km);
  await t.db.prepare('INSERT INTO inspections (id,unit_id,person_id,kind,at,passed,items,odometer_km,notes,photo,author) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, u.id, t.personId, b.kind === 'posttrip' ? 'posttrip' : 'pretrip', nowIso(), failed.length ? 0 : 1, JSON.stringify(items), km, str(b.notes, 1000), photo, t.actor).run();
  if (km != null && (u.odometer_km == null || km >= u.odometer_km)) {
    await t.db.prepare('UPDATE units SET odometer_km=? WHERE id=?').bind(km, u.id).run();
    await t.db.prepare('INSERT INTO meter_readings (unit_id,at,odometer_km,engine_hours,source,"by") VALUES (?,?,?,NULL,?,?)').bind(u.id, nowIso(), km, 'pretrip', t.actor).run();
  }
  if (failed.length) {
    const why = `Failed ${b.kind === 'posttrip' ? 'post' : 'pre'}-trip: ${failed.map(f => f.item + (f.note ? ` (${f.note})` : '')).join('; ')}`.slice(0, 300);
    await t.db.prepare(`UPDATE units SET status='out_of_service', status_note=?, updated_at=? WHERE id=?`).bind(why, nowIso(), u.id).run();
    const today = localToday(t.company.timezone);
    const risk = DOWN_STATUS.includes(u.status) ? [] : await bookingsAtRisk(t.db, u.id, today);
    await logEvent(t.db, { kind: 'status', actor: t.actor, title: `${u.unit_no} out of service: failed inspection${risk.length ? ` · ${riskTitle(risk, today)}` : ''}`, body: [why, riskLine(risk, today)].filter(Boolean).join('\n'),
      links: [['unit', u.id], ['person', t.personId], ...risk.map(r => ['job', r.job_id] as [Entity, string])] });
    await tellDispatch(c.env, t, risk.length ? `${u.unit_no} failed pre-trip: ${riskTitle(risk, today)}` : `${u.unit_no} failed pre-trip`, `${riskLine(risk, today)} ${why}`.trim().slice(0, 220), risk.length ? `/board?d=${dateOf(risk[0].start_at)}` : `/fleet/${u.id}`);
    return c.json({ id, passed: false, affected: risk, needs: risk.length ? riskTitle(risk, today) : '' });
  } else await logEvent(t.db, { kind: 'maintenance', actor: t.actor, title: `${u.unit_no} ${b.kind === 'posttrip' ? 'post' : 'pre'}-trip passed`, body: km ? `${km.toLocaleString('en-CA')} km` : '', links: [['unit', u.id], ['person', t.personId]] });
  return c.json({ id, passed: true, affected: [] });
});
ops.get('/units/:id/inspections', async c => {
  const t = T(c);
  const rows = (await t.db.prepare('SELECT id,kind,at,passed,items,odometer_km,notes,author,(photo IS NOT NULL) has_photo FROM inspections WHERE unit_id=? ORDER BY at DESC LIMIT 20').bind(c.req.param('id')).all<any>()).results;
  return c.json({ inspections: rows.map(r => ({ ...r, items: JSON.parse(r.items || '[]') })) });
});
ops.get('/inspections/:id/photo', async c => {
  const t = T(c);
  const r = await t.db.prepare('SELECT photo FROM inspections WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r?.photo) return c.text('Not found', 404);
  const [meta, b64] = String(r.photo).split(',');
  return new Response(Uint8Array.from(atob(b64), ch => ch.charCodeAt(0)), { headers: { 'content-type': meta.slice(5).split(';')[0], 'cache-control': 'private, max-age=86400' } });
});

// Odometer / engine-hour reading (shop, driver at pre-trip, or later telematics). Service due by km/hours follows from it.
ops.post('/units/:id/meter', async c => {
  const t = T(c);
  if (!['owner', 'dispatcher', 'field'].includes(t.role)) throw Object.assign(new Error('Your role cannot enter meter readings.'), { status: 403 });
  const u = await t.db.prepare('SELECT * FROM units WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!u) throw new Error('Unit not found');
  const b = await c.req.json<{ odometer_km?: number; engine_hours?: number; source?: string }>();
  const km = numOrNull(b.odometer_km), hrs = numOrNull(b.engine_hours);
  if (km == null && hrs == null) throw new Error('Enter the odometer or engine hours.');
  if (km != null && u.odometer_km != null && km < u.odometer_km) throw new Error(`Odometer can't go backwards (last ${u.odometer_km.toLocaleString('en-CA')} km).`);
  if (hrs != null && u.engine_hours != null && hrs < u.engine_hours) throw new Error(`Engine hours can't go backwards (last ${u.engine_hours}).`);
  await t.db.batch([
    t.db.prepare('INSERT INTO meter_readings (unit_id,at,odometer_km,engine_hours,source,"by") VALUES (?,?,?,?,?,?)').bind(u.id, nowIso(), km, hrs, ['pretrip', 'telematics'].includes(b.source ?? '') ? b.source : 'manual', t.actor),
    t.db.prepare('UPDATE units SET odometer_km=COALESCE(?,odometer_km), engine_hours=COALESCE(?,engine_hours), updated_at=? WHERE id=?').bind(km, hrs, nowIso(), u.id),
  ]);
  const after = { ...u, odometer_km: km ?? u.odometer_km, engine_hours: hrs ?? u.engine_hours };
  const sv = serviceState(after, localToday(t.company.timezone));
  await logEvent(t.db, { kind: sv.blocked ? 'status' : 'edit', actor: t.actor, title: `${u.unit_no} meter: ${[km != null && `${km.toLocaleString('en-CA')} km`, hrs != null && `${hrs} h`].filter(Boolean).join(', ')}${sv.blocked ? ` · now ${sv.blocked}` : ''}`, body: sv.warn ?? '', links: [['unit', u.id]] });
  return c.json({ ok: true, service: sv });
});

// ---------------- people ----------------
/** When each person last worked (finished a booked shift) and their last activity of any kind. */
export async function lastActivity(t: Tenant) {
  const nowIso = new Intl.DateTimeFormat('sv-SE', { timeZone: t.company.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date()).replace(' ', 'T');
  const [worked, onNow, insp, cards] = await Promise.all([
    t.db.prepare(`SELECT cr.person_id, b.start_at, b.end_at, u.unit_no FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id WHERE b.kind='job' AND b.end_at <= ? ORDER BY b.end_at DESC`).bind(nowIso).all<any>().then(r => r.results),
    t.db.prepare(`SELECT cr.person_id, u.unit_no, b.end_at FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id WHERE b.kind='job' AND b.start_at <= ? AND b.end_at > ?`).bind(nowIso, nowIso).all<any>().then(r => r.results),
    t.db.prepare(`SELECT person_id, MAX(at) at FROM inspections WHERE person_id IS NOT NULL GROUP BY person_id`).all<any>().then(r => r.results).catch(() => [] as any[]),
    t.db.prepare(`SELECT person_id, MAX(posted_at) at FROM card_transactions WHERE person_id IS NOT NULL GROUP BY person_id`).all<any>().then(r => r.results).catch(() => [] as any[]),
  ]);
  const m = new Map<string, any>();
  for (const w of worked) if (!m.has(w.person_id)) m.set(w.person_id, { last_worked: { start: w.start_at, end: w.end_at, unit: w.unit_no } });
  for (const o of onNow) m.set(o.person_id, { ...(m.get(o.person_id) ?? {}), working_now: { unit: o.unit_no, until: o.end_at } });
  const acts = [...insp.map(x => ({ id: x.person_id, at: String(x.at).slice(0, 16), what: 'pre-trip' })), ...cards.map(x => ({ id: x.person_id, at: x.at, what: 'card purchase' }))];
  for (const a of acts) { const cur = m.get(a.id) ?? {}; if (!cur.last_activity || a.at > cur.last_activity.at) m.set(a.id, { ...cur, last_activity: a }); }
  return m;
}

ops.get('/people', async c => {
  const t = T(c); const today = localToday(t.company.timezone);
  const [people, certs, off] = await Promise.all([
    t.db.prepare('SELECT p.*, y.name yard FROM people p LEFT JOIN yards y ON y.id=p.yard_id ORDER BY p.status<>\'active\', p.name').all<any>().then(r => r.results),
    t.db.prepare('SELECT * FROM certifications ORDER BY name').all<any>().then(r => r.results),
    t.db.prepare('SELECT * FROM time_off WHERE end_date>=? ORDER BY start_date').bind(today).all<any>().then(r => r.results),
  ]);
  const act = await lastActivity(t);
  return c.json({ today, people: people.map(p => ({ ...p, certs: certs.filter(x => x.person_id === p.id), off: off.filter(x => x.person_id === p.id), ...act.get(p.id) })) });
});
ops.get('/people/:id', async c => {
  const t = T(c); const today = localToday(t.company.timezone);
  const p = await t.db.prepare('SELECT p.*, y.name yard FROM people p LEFT JOIN yards y ON y.id=p.yard_id WHERE p.id=?').bind(c.req.param('id')).first<any>();
  if (!p) throw Object.assign(new Error('Person not found'), { status: 404 });
  const [certs, off, upcoming, events, types, hours] = await Promise.all([
    t.db.prepare('SELECT * FROM certifications WHERE person_id=? ORDER BY expires').bind(p.id).all<any>().then(r => r.results),
    t.db.prepare('SELECT * FROM time_off WHERE person_id=? AND end_date>=? ORDER BY start_date').bind(p.id, addDays(today, -30)).all<any>().then(r => r.results),
    t.db.prepare(`SELECT b.*, cr.role, u.unit_no, j.number, j.title, c.name customer, s.lsd FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE cr.person_id=? AND b.end_at>=? ORDER BY b.start_at LIMIT 40`).bind(p.id, today + 'T00:00').all<any>().then(r => r.results),
    timeline(t.db, 'person', p.id),
    t.db.prepare('SELECT * FROM unit_types WHERE powered=1 ORDER BY sort').all<UnitType>().then(r => r.results),
    t.db.prepare(`SELECT COALESCE(SUM((julianday(b.end_at)-julianday(b.start_at))*24),0) h FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE cr.person_id=? AND b.start_at>=? AND b.start_at<?`).bind(p.id, addDays(today, -7) + 'T00:00', today + 'T00:00').first<{ h: number }>(),
  ]);
  const can = types.map(ty => ({ type: ty.code, label: ty.label, ...qualify(p, certs, ty, 'operator', today, t.settings.expiryWarnDays) }));
  return c.json({ person: p, certs, off, upcoming, timeline: events, qualifies: can, hours7: +(hours?.h ?? 0).toFixed(1) });
});
const PERSON_FIELDS = ['name', 'position', 'yard_id', 'phone', 'email', 'licence_class', 'air_brake', 'licence_expiry', 'status', 'on_call', 'notes'];
ops.post('/people', async c => {
  const t = need(c, 'people.write');
  const b = await c.req.json<any>();
  if (!str(b.name)) throw new Error('A name is required.');
  const pid = id('p'); const now = nowIso();
  await t.db.prepare(`INSERT INTO people (id,name,position,yard_id,phone,email,licence_class,air_brake,licence_expiry,status,on_call,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(pid, str(b.name, 80), str(b.position, 80), b.yard_id || null, str(b.phone, 30), str(b.email, 120), numOrNull(b.licence_class), b.air_brake ? 1 : 0, b.licence_expiry || null, 'active', '', str(b.notes, 2000), now, now).run();
  await logEvent(t.db, { kind: 'created', actor: t.actor, title: `${b.name} added${b.position ? ` as ${b.position}` : ''}`, links: [['person', pid]] });
  return c.json({ id: pid });
});
ops.patch('/people/:id', async c => {
  const t = need(c, 'people.write');
  const cur = await t.db.prepare('SELECT * FROM people WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!cur) throw new Error('Person not found');
  const b = await c.req.json<any>();
  const keys = PERSON_FIELDS.filter(k => k in b);
  if (!keys.length) return c.json({ ok: true });
  const vals = keys.map(k => k === 'air_brake' ? (b[k] ? 1 : 0) : k === 'yard_id' ? (b[k] || null) : clean(k, b[k]));
  await t.db.prepare(`UPDATE people SET ${keys.map(k => `${k}=?`).join(',')}, updated_at=? WHERE id=?`).bind(...vals.map((v, i) => v ?? (NUM_FIELDS.has(keys[i]) || /date|expiry|yard/.test(keys[i]) ? null : '')), nowIso(), cur.id).run();
  const diffs = keys.filter((k, i) => String(cur[k] ?? '') !== String(vals[i] ?? '')).map((k, i) => `${k.replace(/_/g, ' ')}: ${cur[k] ?? '—'} → ${vals[keys.indexOf(k)] ?? '—'}`);
  if (diffs.length) await logEvent(t.db, { kind: 'edit', actor: t.actor, title: `${cur.name}'s record updated`, body: diffs.join('\n'), links: [['person', cur.id]] });
  return c.json({ ok: true });
});
ops.post('/people/:id/certs', async c => {
  const t = need(c, 'people.write');
  const b = await c.req.json<{ name: string; issued?: string; expires?: string }>();
  const p = await t.db.prepare('SELECT * FROM people WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!p || !str(b.name)) throw new Error('Name the ticket.');
  const cid = id('c');
  await t.db.prepare('INSERT INTO certifications (id,person_id,name,issued,expires) VALUES (?,?,?,?,?)').bind(cid, p.id, str(b.name, 80), b.issued || null, b.expires || null).run();
  await logEvent(t.db, { kind: 'cert', actor: t.actor, title: `${b.name} added for ${p.name}`, body: b.expires ? `Expires ${b.expires}` : 'No expiry', links: [['person', p.id]] });
  return c.json({ id: cid });
});
ops.delete('/certs/:id', async c => {
  const t = need(c, 'people.write');
  const x = await t.db.prepare('SELECT cr.*, p.name pname FROM certifications cr JOIN people p ON p.id=cr.person_id WHERE cr.id=?').bind(c.req.param('id')).first<any>();
  if (!x) throw new Error('Not found');
  await t.db.prepare('DELETE FROM certifications WHERE id=?').bind(x.id).run();
  await logEvent(t.db, { kind: 'cert', actor: t.actor, title: `${x.name} removed for ${x.pname}`, links: [['person', x.person_id]] });
  return c.json({ ok: true });
});
ops.post('/people/:id/time-off', async c => {
  const t = need(c, 'people.write');
  const b = await c.req.json<{ start_date: string; end_date?: string; reason?: string }>();
  const p = await t.db.prepare('SELECT * FROM people WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!p || !DAY.test(b.start_date ?? '')) throw new Error('Pick the first day off.');
  const end = b.end_date && DAY.test(b.end_date) && b.end_date >= b.start_date ? b.end_date : b.start_date;
  const clash = (await t.db.prepare(`SELECT j.number, u.unit_no, b.start_at FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id WHERE cr.person_id=? AND b.start_at < ? AND b.end_at > ?`).bind(p.id, addDays(end, 1) + 'T00:00', b.start_date + 'T00:00').all<any>()).results;
  const oid = id('off');
  await t.db.prepare('INSERT INTO time_off (id,person_id,start_date,end_date,reason) VALUES (?,?,?,?,?)').bind(oid, p.id, b.start_date, end, str(b.reason, 120)).run();
  await logEvent(t.db, { kind: 'time-off', actor: t.actor, title: `${p.name} off ${b.start_date === end ? b.start_date : `${b.start_date} to ${end}`}`, body: [b.reason, clash.length ? `Still booked on: ${clash.map(x => `${x.number ?? ''} ${x.unit_no} ${x.start_at.replace('T', ' ')}`).join(', ')}. Reassign these.` : ''].filter(Boolean).join('\n'), links: [['person', p.id]] });
  return c.json({ id: oid, stillBooked: clash });
});
ops.delete('/time-off/:id', async c => {
  const t = need(c, 'people.write');
  await t.db.prepare('DELETE FROM time_off WHERE id=?').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});

// ---------------- customers ----------------
ops.get('/customers', async c => {
  const t = T(c); const today = localToday(t.company.timezone);
  const rows = (await t.db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM sites s WHERE s.customer_id=c.id) sites, (SELECT COUNT(*) FROM jobs j WHERE j.customer_id=c.id) jobs,
    (SELECT COUNT(*) FROM jobs j WHERE j.customer_id=c.id AND j.req_date>=? AND j.status NOT IN ('cancelled','complete','ticketed','invoiced')) open_jobs, (SELECT MAX(req_date) FROM jobs j WHERE j.customer_id=c.id AND j.req_date<=?) last_job FROM customers c ORDER BY c.name`).bind(today, today).all<any>()).results;
  return c.json({ customers: rows });
});
ops.get('/customers/:id', async c => {
  const t = T(c);
  const cu = await t.db.prepare('SELECT * FROM customers WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!cu) throw Object.assign(new Error('Customer not found'), { status: 404 });
  const [sites, contacts, jobs, events, tickets, market] = await Promise.all([
    t.db.prepare('SELECT * FROM sites WHERE customer_id=? ORDER BY name').bind(cu.id).all<any>().then(r => r.results),
    t.db.prepare('SELECT * FROM contacts WHERE customer_id=? ORDER BY name').bind(cu.id).all<any>().then(r => r.results),
    t.db.prepare(`SELECT j.*, s.lsd, (SELECT GROUP_CONCAT(u.unit_no, ', ') FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.job_id=j.id) units FROM jobs j LEFT JOIN sites s ON s.id=j.site_id WHERE j.customer_id=? ORDER BY j.req_date DESC, j.req_start DESC LIMIT 100`).bind(cu.id).all<any>().then(r => r.results),
    timeline(t.db, 'customer', cu.id),
    // FieldCap tickets imported against this customer's name join the same timeline.
    t.db.prepare(`SELECT * FROM tickets WHERE customer_id=? OR (customer_id IS NULL AND UPPER(customer) LIKE ?) ORDER BY work_date DESC LIMIT 50`).bind(cu.id, '%' + cu.name.toUpperCase().split(' ')[0] + '%').all<any>().then(r => r.results).catch(() => []),
    cu.operator_key ? t.db.prepare(`SELECT (SELECT COUNT(*) FROM licences WHERE UPPER(licensee)=?) licences, (SELECT COUNT(*) FROM spuds WHERE UPPER(licensee)=?) spuds, (SELECT COUNT(*) FROM facilities WHERE operator=?) facilities`).bind(cu.operator_key, cu.operator_key, cu.operator_key).first<any>() : null,
  ]);
  const merged = [...events, ...tickets.map((x: any) => ({ id: `t-${x.id}`, at: x.work_date + 'T12:00:00Z', kind: 'ticket', title: `FieldCap ticket ${x.ticket_no || x.id}${x.amount ? ` · $${Number(x.amount).toLocaleString('en-CA')}` : ''}${x.dup_of ? ' (also in the app; counted once)' : ''}`, body: [x.unit_no, x.location, x.description].filter(Boolean).join(' · '), actor: 'FieldCap import', links: [] }))].sort((a, b) => b.at.localeCompare(a.at));
  return c.json({ customer: cu, sites, contacts, jobs, timeline: merged, market });
});
ops.post('/customers', async c => {
  const t = need(c, 'customers.write');
  const b = await c.req.json<any>();
  if (!str(b.name)) throw new Error('A name is required.');
  const cid = 'cu-' + slug(b.name) + '-' + crypto.randomUUID().slice(0, 4);
  await t.db.prepare('INSERT INTO customers (id,name,operator_key,msa_status,rate_note,billing_email,notes,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(cid, str(b.name, 120), str(b.operator_key, 120).toUpperCase(), ['signed', 'pending', 'none'].includes(b.msa_status) ? b.msa_status : 'none', str(b.rate_note), str(b.billing_email, 120), str(b.notes, 2000), nowIso()).run();
  await logEvent(t.db, { kind: 'created', actor: t.actor, title: `${b.name} added as a customer`, links: [['customer', cid]] });
  return c.json({ id: cid });
});
ops.patch('/customers/:id', async c => {
  const t = need(c, 'customers.write');
  const b = await c.req.json<any>();
  const keys = ['name', 'operator_key', 'msa_status', 'rate_note', 'billing_email', 'notes'].filter(k => k in b);
  if (keys.length) await t.db.prepare(`UPDATE customers SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...keys.map(k => str(b[k], 2000)), c.req.param('id')).run();
  await logEvent(t.db, { kind: 'edit', actor: t.actor, title: `Customer details updated`, body: keys.join(', '), links: [['customer', c.req.param('id')]] });
  return c.json({ ok: true });
});
ops.post('/customers/:id/sites', async c => {
  const t = need(c, 'customers.write');
  const b = await c.req.json<any>();
  let lat = numOrNull(b.lat), lon = numOrNull(b.lon), name = str(b.name, 120), lsd = str(b.lsd, 40);
  if (b.facility_id) {
    const f = await t.db.prepare('SELECT * FROM facilities WHERE id=?').bind(str(b.facility_id, 20).toUpperCase()).first<any>();
    if (f) { lat ??= f.lat; lon ??= f.lon; name ||= f.name; lsd ||= f.lsd; }
  }
  // An LSD with no GPS: look it up on the provincial township grid.
  const parsed = lsd ? parseLsd(lsd) : null;
  if (parsed) { lsd = fmtLsd(parsed); if (lat == null || lon == null) { const loc = await lsdLocation(parsed); if (loc) { lat = loc.lat; lon = loc.lon; } } }
  if (!name && lsd) name = `Site ${lsd}`;
  if (!name) throw new Error('Name the site, or give a Petrinex facility ID.');
  const sid = id('s');
  await t.db.prepare('INSERT INTO sites (id,customer_id,name,lsd,facility_id,lat,lon,access_notes) VALUES (?,?,?,?,?,?,?,?)').bind(sid, c.req.param('id'), name, lsd, str(b.facility_id, 20).toUpperCase(), lat, lon, str(b.access_notes, 500)).run();
  await logEvent(t.db, { kind: 'created', actor: t.actor, title: `Site added: ${name}`, body: lsd, links: [['customer', c.req.param('id')], ['site', sid]] });
  return c.json({ id: sid });
});
ops.post('/customers/:id/contacts', async c => {
  const t = need(c, 'customers.write');
  const b = await c.req.json<any>();
  if (!str(b.name)) throw new Error('A name is required.');
  const xid = id('ct');
  await t.db.prepare('INSERT INTO contacts (id,customer_id,name,role,phone,email) VALUES (?,?,?,?,?,?)').bind(xid, c.req.param('id'), str(b.name, 80), str(b.role, 80), str(b.phone, 30), str(b.email, 120)).run();
  return c.json({ id: xid });
});

// ---------------- jobs ----------------
const JOB_STATUSES = ['requested', 'scheduled', 'dispatched', 'on_site', 'complete', 'ticketed', 'invoiced', 'cancelled'];
ops.get('/jobs', async c => {
  const t = T(c); const today = localToday(t.company.timezone);
  const from = c.req.query('from') ?? addDays(today, -7), to = c.req.query('to') ?? addDays(today, 14);
  const rows = (await t.db.prepare(`SELECT j.*, c.name customer, s.lsd, s.name site_name, (SELECT GROUP_CONCAT(u.unit_no, ', ') FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.job_id=j.id) units FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE j.req_date>=? AND j.req_date<=? ORDER BY j.req_date, j.req_start`).bind(from, to).all<any>()).results;
  return c.json({ from, to, today, jobs: rows });
});
ops.get('/jobs/:id', async c => {
  const t = T(c);
  const j = await t.db.prepare(`SELECT j.*, c.name customer, s.name site_name, s.lsd, s.facility_id, s.lat, s.lon, s.access_notes, ct.name contact_name, ct.phone contact_phone FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id LEFT JOIN contacts ct ON ct.id=j.contact_id WHERE j.id=? OR j.number=?`).bind(c.req.param('id'), c.req.param('id')).first<any>();
  if (!j) throw Object.assign(new Error('Job not found'), { status: 404 });
  const [bookings, crew, events, sites, contacts] = await Promise.all([
    t.db.prepare('SELECT b.*, u.unit_no, u.type FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.job_id=? ORDER BY b.start_at').bind(j.id).all<any>().then(r => r.results),
    t.db.prepare('SELECT cr.*, p.name, p.phone FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id IN (SELECT id FROM bookings WHERE job_id=?)').bind(j.id).all<any>().then(r => r.results),
    timeline(t.db, 'job', j.id),
    t.db.prepare('SELECT id,name,lsd FROM sites WHERE customer_id=? ORDER BY name').bind(j.customer_id).all<any>().then(r => r.results),
    t.db.prepare('SELECT id,name,role,phone FROM contacts WHERE customer_id=? ORDER BY name').bind(j.customer_id).all<any>().then(r => r.results),
  ]);
  return c.json({ job: { ...j, needs: JSON.parse(j.needs || '[]') }, bookings: bookings.map(b => ({ ...b, crew: crew.filter(x => x.booking_id === b.id) })), timeline: events, sites, contacts });
});
async function nextJobNumber(db: D1Database) {
  const r = await db.prepare(`SELECT MAX(CAST(SUBSTR(number,3) AS INTEGER)) n FROM jobs WHERE number LIKE 'J-%'`).first<{ n: number }>();
  return `J-${(r?.n ?? 24000) + 1}`;
}
ops.post('/jobs', async c => {
  const t = need(c, 'jobs.write');
  const b = await c.req.json<any>();
  const cu = await t.db.prepare('SELECT * FROM customers WHERE id=?').bind(b.customer_id).first<any>();
  if (!cu) throw new Error('Pick a customer.');
  if (!str(b.title)) throw new Error('Say what the job is.');
  if (!DAY.test(b.req_date ?? '')) throw new Error('Pick a day.');
  const needs = (Array.isArray(b.needs) ? b.needs : []).filter((n: any) => n.type && n.qty > 0).map((n: any) => ({ type: str(n.type, 30), qty: Math.min(10, Math.floor(n.qty)) }));
  if (!needs.length) throw new Error('Add at least one unit the job needs.');
  const jid = id('j'); const number = await nextJobNumber(t.db); const now = nowIso();
  await t.db.prepare(`INSERT INTO jobs (id,number,customer_id,site_id,title,scope,status,priority,req_date,req_start,hours,needs,crew_size,contact_id,po,notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(jid, number, cu.id, b.site_id || null, str(b.title, 160), str(b.scope, 4000), 'requested', b.priority === 'urgent' ? 'urgent' : 'normal', b.req_date, /^\d{2}:\d{2}$/.test(b.req_start) ? b.req_start : '07:00', Math.min(24, Math.max(0.5, Number(b.hours) || 8)), JSON.stringify(needs), Math.min(6, Math.max(1, Number(b.crew_size) || 1)), b.contact_id || null, str(b.po, 60), str(b.notes, 2000), t.actor, now, now).run();
  await logEvent(t.db, { kind: 'created', actor: t.actor, title: `${number} requested: ${b.title}`, body: `${cu.name} · ${b.req_date} ${b.req_start ?? '07:00'}`, links: [['job', jid], ['customer', cu.id], ['site', b.site_id]] });
  return c.json({ id: jid, number });
});
ops.patch('/jobs/:id', async c => {
  const t = need(c, 'jobs.write');
  const cur = await t.db.prepare('SELECT * FROM jobs WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!cur) throw new Error('Job not found');
  const b = await c.req.json<any>();
  const keys = ['title', 'scope', 'status', 'priority', 'req_date', 'req_start', 'hours', 'needs', 'crew_size', 'site_id', 'contact_id', 'po', 'notes'].filter(k => k in b);
  if ('status' in b && !JOB_STATUSES.includes(b.status)) throw new Error('Unknown status');
  const vals = keys.map(k => k === 'needs' ? JSON.stringify(b.needs) : k === 'site_id' || k === 'contact_id' ? (b[k] || null) : clean(k, b[k]));
  if (keys.length) await t.db.prepare(`UPDATE jobs SET ${keys.map(k => `${k}=?`).join(',')}, updated_at=? WHERE id=?`).bind(...vals, nowIso(), cur.id).run();
  if (b.status === 'cancelled') {
    const bk = (await t.db.prepare('SELECT id FROM bookings WHERE job_id=?').bind(cur.id).all<any>()).results;
    if (bk.length) await t.db.batch([t.db.prepare(`DELETE FROM crew WHERE booking_id IN (SELECT id FROM bookings WHERE job_id=?)`).bind(cur.id), t.db.prepare('DELETE FROM bookings WHERE job_id=?').bind(cur.id)]);
  }
  const statusChange = 'status' in b && b.status !== cur.status;
  await logEvent(t.db, { kind: statusChange ? 'status' : 'edit', actor: t.actor, title: statusChange ? `${cur.number} ${b.status.replace('_', ' ')}` : `${cur.number} updated`, body: statusChange ? `${cur.status} → ${b.status}${b.status === 'cancelled' ? '. Units and crew released.' : ''}` : keys.join(', '), links: [['job', cur.id], ['customer', cur.customer_id]] });
  return c.json({ ok: true });
});
ops.post('/notes', async c => {
  const t = T(c);
  const b = await c.req.json<{ entity: Entity; id: string; text: string }>();
  if (!str(b.text)) throw new Error('Write something first.');
  await logEvent(t.db, { kind: 'note', actor: t.actor, title: str(b.text, 300), body: str(b.text, 2000).length > 300 ? str(b.text, 2000) : '', links: [[b.entity, b.id]] });
  return c.json({ ok: true });
});
ops.get('/timeline/:entity/:id', async c => c.json({ timeline: await timeline(T(c).db, c.req.param('entity') as Entity, c.req.param('id')) }));

// ---------------- crew sheets ----------------
async function sheets(t: Tenant, date: string, control: D1Database) {
  const db = t.db; const next = addDays(date, 1);
  const rows = (await db.prepare(`SELECT cr.person_id, cr.role, p.name, p.phone, b.id bid, b.job_id, j.status job_status, u.id unit_id, u.status unit_status, u.status_note unit_status_note, b.start_at, b.end_at, b.note, u.unit_no, u.type, j.number, j.title, j.scope, j.notes jnotes, j.po, c.name customer, s.name site_name, s.lsd, s.facility_id, s.lat, s.lon, s.access_notes, ct.name contact_name, ct.phone contact_phone, y.name yard
    FROM crew cr JOIN people p ON p.id=cr.person_id JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN yards y ON y.id=u.yard_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id LEFT JOIN contacts ct ON ct.id=j.contact_id
    WHERE b.start_at < ? AND b.end_at > ? ORDER BY p.name, b.start_at`).bind(next + 'T00:00', date + 'T00:00').all<any>()).results;
  const mates = (await db.prepare(`SELECT cr.booking_id, cr.role, p.name, p.phone FROM crew cr JOIN people p ON p.id=cr.person_id JOIN bookings b ON b.id=cr.booking_id WHERE b.start_at < ? AND b.end_at > ?`).bind(next + 'T00:00', date + 'T00:00').all<any>()).results;
  const flha = new Map((await db.prepare(`SELECT booking_id, id FROM safety_forms WHERE kind='flha' AND form_date=? AND booking_id IS NOT NULL`).bind(date).all<any>().catch(() => ({ results: [] as any[] }))).results.map(f => [f.booking_id, f.id]));
  const by = new Map<string, any>();
  for (const r of rows) {
    const s = by.get(r.person_id) ?? { person_id: r.person_id, name: r.name, phone: r.phone, stops: [] as any[] };
    s.stops.push({ ...r, crew: mates.filter(m => m.booking_id === r.bid && m.name !== r.name), flha: flha.get(r.bid) ?? null });
    by.set(r.person_id, s);
  }
  const linked = (await control.prepare(`SELECT person_id, user_id FROM memberships WHERE company_id=? AND person_id IS NOT NULL`).bind(t.company.id).all<any>().catch(() => ({ results: [] as any[] }))).results;
  return [...by.values()].map(s => ({ ...s, user_id: linked.find(l => l.person_id === s.person_id)?.user_id ?? null }));
}
ops.get('/sheets', async c => {
  const t = T(c);
  const date = c.req.query('date') ?? addDays(localToday(t.company.timezone), 1);
  if (!DAY.test(date)) throw new Error('Bad date');
  let list = await sheets(t, date, c.env.DB);
  if (t.role === 'field') list = list.filter(s => s.person_id === t.personId);
  return c.json({ date, sheets: list });
});
/** Build and send a day's crew sheets. Used by the "Send to crews" button and the evening cron. */
export async function sendSheets(env: Env, t: Tenant, date: string) {
  const list = await sheets(t, date, env.DB);
  let pushed = 0; const notLinked: string[] = [];
  const evs: EventIn[] = [];
  for (const s of list) {
    const first = s.stops[0];
    if (s.user_id) {
      pushed += await pushToUser(env, s.user_id, { title: `Your day ${date}: ${s.stops.length} job${s.stops.length > 1 ? 's' : ''}`, body: `${first.start_at.slice(11)} ${first.unit_no} · ${first.customer ?? ''} ${first.lsd ?? ''}`.trim(), url: `/sheets/${date}?p=${s.person_id}` });
    } else notLinked.push(s.name);
    evs.push({ kind: 'sheet', actor: t.actor, title: `Crew sheet for ${date} ${s.user_id ? 'sent to' : 'ready for'} ${s.name}`, body: s.stops.map((x: any) => `${x.start_at.slice(11)} ${x.unit_no} ${x.number ?? ''} ${x.customer ?? ''}`).join('\n'), links: [['person', s.person_id]] });
  }
  await logEvents(t.db, evs);
  return { sheets: list.length, pushed, notLinked };
}
ops.post('/sheets/send', async c => {
  const t = need(c, 'book');
  const { date } = await c.req.json<{ date: string }>();
  if (!DAY.test(date ?? '')) throw new Error('Bad date');
  return c.json(await sendSheets(c.env, t, date));
});

/** Monday 7 AM cron: weekly sales report for companies that turned it on. */
export async function mondayReports(env: Env) {
  const cos = (await env.DB.prepare('SELECT * FROM companies').all<any>()).results;
  for (const co of cos) {
    let settings = DEFAULT_SETTINGS; try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(co.settings || '{}') }; } catch { /* defaults */ }
    const db = companyDb(env, co.db_binding);
    if (!settings.weeklySales || !db) continue;
    await mondaySalesReport(env, { company: { id: co.id, name: co.name, timezone: co.timezone }, role: 'owner', personId: null, customerId: null, viewing: null, db, settings, actor: 'Automatic (Monday)' });
  }
}

/** Evening cron: every company with automatic crew sheets on gets tomorrow's sheets pushed. */
export async function eveningSheets(env: Env) {
  const cos = (await env.DB.prepare('SELECT * FROM companies').all<any>()).results;
  for (const co of cos) {
    let settings = DEFAULT_SETTINGS; try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(co.settings || '{}') }; } catch { /* defaults */ }
    if (!settings.autoSheets) continue;
    const db = companyDb(env, co.db_binding); if (!db) continue;
    const t: Tenant = { company: { id: co.id, name: co.name, timezone: co.timezone }, role: 'owner', personId: null, customerId: null, viewing: null, db, settings, actor: 'Automatic (evening)' };
    await sendSheets(env, t, addDays(localToday(co.timezone), 1));
  }
}

// ---------------- company settings + live pulse ----------------
ops.patch('/settings', async c => {
  const t = need(c, 'admin');
  const b = await c.req.json<Partial<typeof DEFAULT_SETTINGS>>();
  const next = { ...t.settings };
  if (typeof b.autoSheets === 'boolean') next.autoSheets = b.autoSheets;
  if (typeof b.weeklySales === 'boolean') next.weeklySales = b.weeklySales;
  if (typeof b.teamLock === 'boolean') next.teamLock = b.teamLock;
  for (const k of ['dayStart', 'dayEnd', 'warnHours', 'maxHours', 'expiryWarnDays'] as const) if (b[k] != null && Number.isFinite(Number(b[k]))) next[k] = Number(b[k]);
  if (next.dayEnd <= next.dayStart || next.maxHours < next.warnHours) throw new Error('Those hours do not make sense together.');
  await c.env.DB.prepare('UPDATE companies SET settings=? WHERE id=?').bind(JSON.stringify(next), t.company.id).run();
  return c.json({ settings: next });
});
// The board polls this every few seconds: when the last event changes, someone else changed something.
ops.get('/pulse', async c => {
  const t = T(c);
  const e = await t.db.prepare('SELECT id, title, actor, at FROM events ORDER BY id DESC LIMIT 1').first<any>();
  return c.json({ v: e?.id ?? 0, title: e?.title ?? '', actor: e?.actor ?? '', at: e?.at ?? '' });
});

// ---------------- import ----------------
async function readSource(b: { csv?: string; url?: string }) {
  const text = b.url ? await fetchSheet(b.url) : String(b.csv ?? '');
  if (text.length > 2_000_000) throw new Error('That file is too big (2 MB max).');
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('No rows found. The first row should be the column names.');
  // Some sheets have a title row above the headers: use the first row with 3+ filled cells.
  const h = rows.findIndex(r => r.filter(Boolean).length >= Math.min(3, Math.max(...rows.slice(0, 5).map(x => x.filter(Boolean).length))));
  return { headers: rows[h], body: rows.slice(h + 1).filter(r => r.some(Boolean)) };
}

async function buildImport(t: Tenant, kind: 'units' | 'people', b: { csv?: string; url?: string; map?: Record<string, number>; tickets?: Record<string, number> }) {
  const { headers, body } = await readSource(b);
  const auto = autoMap(kind, headers);
  const map = b.map ?? auto.map, tix = b.tickets ?? auto.tickets;
  const types = (await t.db.prepare('SELECT code,label FROM unit_types').all<any>()).results;
  const yards = (await t.db.prepare('SELECT id,name FROM yards').all<any>()).results;
  const get = (r: string[], k: string) => map[k] != null && map[k] >= 0 ? (r[map[k]] ?? '').trim() : '';
  const yardFor = (s: string) => { if (!s) return { id: null, isNew: false }; const y = yards.find(y => y.name.toLowerCase().startsWith(s.toLowerCase()) || s.toLowerCase().startsWith(y.name.toLowerCase().replace(/ yard$/, '')) || y.id === s.toLowerCase()); return y ? { id: y.id, isNew: false } : { id: slug(s), isNew: true, name: /yard/i.test(s) ? s : `${s} yard` }; };
  const newTypes = new Map<string, string>(), newYards = new Map<string, string>();
  const rows = body.map((r, i) => {
    const errors: string[] = [], warns: string[] = [];
    if (kind === 'units') {
      const rawType = get(r, 'type');
      let type = typeFromText(rawType, types);
      if (!type && rawType) { type = slug(rawType); newTypes.set(type, rawType); warns.push(`New type "${rawType}": set its licence and tickets after import`); }
      const y = yardFor(get(r, 'yard')); if (y.isNew) newYards.set(y.id!, (y as any).name);
      const statusRaw = get(r, 'status').toLowerCase();
      const status = /shop|repair|down/.test(statusRaw) ? 'in_shop' : /out|oos|parked/.test(statusRaw) ? 'out_of_service' : /sold|retir|scrap/.test(statusRaw) ? 'retired' : 'active';
      const rec: any = { unit_no: get(r, 'unit_no'), type, make: get(r, 'make'), model: get(r, 'model'), year: numOrNull(get(r, 'year').replace(/\D/g, '')), vin: get(r, 'vin').toUpperCase(), plate: get(r, 'plate').toUpperCase(), yard_id: y.id, status,
        reg_expiry: parseDate(get(r, 'reg_expiry')), cvip_expiry: parseDate(get(r, 'cvip_expiry')), odometer_km: numOrNull(get(r, 'odometer_km').replace(/[^\d.]/g, '')), engine_hours: numOrNull(get(r, 'engine_hours').replace(/[^\d.]/g, '')),
        service_due_date: parseDate(get(r, 'service_due_date')), capacity: get(r, 'capacity'), notes: get(r, 'notes') };
      if (!rec.unit_no) errors.push('No unit number');
      if (!rec.type) errors.push('No type');
      if (get(r, 'cvip_expiry') && !rec.cvip_expiry) warns.push(`CVIP date "${get(r, 'cvip_expiry')}" not understood`);
      const today = localToday(t.company.timezone);
      if (rec.cvip_expiry && rec.cvip_expiry < today) warns.push(`CVIP expired ${rec.cvip_expiry}: it can't be booked until renewed`);
      if (rec.reg_expiry && rec.reg_expiry < today) warns.push(`Registration expired ${rec.reg_expiry}`);
      if (rec.vin && rec.vin.length !== 17) warns.push('VIN is not 17 characters');
      return { line: i + 2, rec, errors, warns };
    }
    const name = get(r, 'name') || [get(r, 'first'), get(r, 'last')].filter(Boolean).join(' ');
    const lic = get(r, 'licence');
    const cls = numOrNull(lic.match(/[1-7]/)?.[0] ?? '');
    const air = /q|air/i.test(lic.replace(/class/i, '')) || yes(get(r, 'air_brake'));
    const y = yardFor(get(r, 'yard')); if (y.isNew) newYards.set(y.id!, (y as any).name);
    const certs: { name: string; expires: string | null }[] = [];
    for (const [tname, col] of Object.entries(tix)) {
      const v = (r[col] ?? '').trim(); if (!v || /^(n|no|none|-|n\/a)$/i.test(v)) continue;
      const d = parseDate(v);
      if (d || yes(v)) certs.push({ name: tname, expires: d }); else warns.push(`${tname}: "${v}" not understood`);
    }
    for (const part of get(r, 'tickets').split(/[;,|\n]+/).map(s => s.trim()).filter(Boolean)) {
      const k = KNOWN_TICKETS.find(([, re]) => re.test(part));
      const d = parseDate(part.match(/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}/)?.[0] ?? '');
      const nm = k?.[0] ?? part.replace(/\(.*\)|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}/g, '').trim();
      if (nm && !certs.some(c => c.name === nm)) certs.push({ name: nm, expires: d });
    }
    const rec: any = { name, position: get(r, 'position'), yard_id: y.id, phone: get(r, 'phone'), email: get(r, 'email').toLowerCase(), licence_class: cls, air_brake: air ? 1 : 0, licence_expiry: parseDate(get(r, 'licence_expiry')), certs };
    if (!name) errors.push('No name');
    if (lic && !cls) warns.push(`Licence "${lic}" not understood`);
    if (!lic) warns.push('No licence class: they can only be booked as a swamper');
    const today = localToday(t.company.timezone);
    for (const c of certs.filter(c => c.expires && c.expires < today)) warns.push(`${c.name} expired ${c.expires}`);
    return { line: i + 2, rec, errors, warns };
  });
  const existing = kind === 'units'
    ? new Set((await t.db.prepare('SELECT unit_no FROM units').all<any>()).results.map(x => x.unit_no))
    : new Set((await t.db.prepare('SELECT LOWER(name) n FROM people').all<any>()).results.map(x => x.n));
  for (const r of rows) (r as any).exists = kind === 'units' ? existing.has(r.rec.unit_no) : existing.has(String(r.rec.name).toLowerCase());
  return { headers, map, tickets: tix, fields: FIELDS[kind], rows, newTypes: [...newTypes].map(([code, label]) => ({ code, label })), newYards: [...newYards].map(([id, name]) => ({ id, name })), sampleRows: body.slice(0, 3) };
}

ops.post('/import/preview', async c => {
  const t = need(c, 'import');
  const b = await c.req.json<any>();
  if (!['units', 'people'].includes(b.kind)) throw new Error('Import fleet (units) or people.');
  return c.json(await buildImport(t, b.kind, b));
});
ops.post('/import/commit', async c => {
  const t = need(c, 'import');
  const b = await c.req.json<any>();
  const kind = b.kind as 'units' | 'people';
  const p = await buildImport(t, kind, b);
  const good = p.rows.filter(r => !r.errors.length);
  const now = nowIso(); const st: D1PreparedStatement[] = [];
  for (const y of p.newYards) st.push(t.db.prepare('INSERT OR IGNORE INTO yards (id,name,address,lat,lon,sample) VALUES (?,?,?,NULL,NULL,0)').bind(y.id, y.name, ''));
  for (const ty of p.newTypes) st.push(t.db.prepare('INSERT OR IGNORE INTO unit_types (code,label,licence_class,air_brake,tickets,crew_size,powered,sort) VALUES (?,?,5,0,?,1,1,70)').bind(ty.code, ty.label, '["H2S Alive","Standard First Aid"]'));
  const evs: EventIn[] = [];
  let created = 0, updated = 0;
  if (kind === 'units') {
    const cur = new Map((await t.db.prepare('SELECT id,unit_no FROM units').all<any>()).results.map(x => [x.unit_no, x.id]));
    for (const { rec } of good) {
      const ex = cur.get(rec.unit_no);
      if (ex) {
        const keys = Object.keys(rec).filter(k => k !== 'unit_no' && rec[k] != null && rec[k] !== '');
        st.push(t.db.prepare(`UPDATE units SET ${keys.map(k => `${k}=?`).join(',')}, sample=0, updated_at=? WHERE id=?`).bind(...keys.map(k => rec[k]), now, ex));
        evs.push({ kind: 'import', actor: t.actor, title: `${rec.unit_no} updated from import`, body: keys.join(', '), links: [['unit', ex]] }); updated++;
      } else {
        const uid = id('u'); cur.set(rec.unit_no, uid);
        st.push(t.db.prepare(`INSERT INTO units (id,unit_no,type,make,model,year,vin,plate,yard_id,status,status_note,reg_expiry,cvip_expiry,odometer_km,engine_hours,service_interval_days,service_due_date,capacity,notes,last_service_km,last_service_hours,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'',?,?,?,?,90,?,?,?,?,?,0,?,?)`)
          .bind(uid, rec.unit_no, rec.type, rec.make, rec.model, rec.year, rec.vin, rec.plate, rec.yard_id, rec.status, rec.reg_expiry, rec.cvip_expiry, rec.odometer_km, rec.engine_hours, rec.service_due_date, rec.capacity, rec.notes, rec.odometer_km, rec.engine_hours, now, now));
        evs.push({ kind: 'import', actor: t.actor, title: `${rec.unit_no} imported`, body: [rec.make, rec.model, rec.year].filter(Boolean).join(' '), links: [['unit', uid]] }); created++;
      }
    }
  } else {
    const cur = new Map((await t.db.prepare('SELECT id,LOWER(name) n FROM people').all<any>()).results.map(x => [x.n, x.id]));
    for (const { rec } of good) {
      const k = rec.name.toLowerCase();
      let pid = cur.get(k);
      const { certs, ...fields } = rec;
      if (pid) {
        const keys = Object.keys(fields).filter(f => fields[f] != null && fields[f] !== '');
        st.push(t.db.prepare(`UPDATE people SET ${keys.map(f => `${f}=?`).join(',')}, sample=0, updated_at=? WHERE id=?`).bind(...keys.map(f => fields[f]), now, pid)); updated++;
        evs.push({ kind: 'import', actor: t.actor, title: `${rec.name} updated from import`, body: keys.join(', '), links: [['person', pid]] });
      } else {
        pid = id('p'); cur.set(k, pid); created++;
        st.push(t.db.prepare(`INSERT INTO people (id,name,position,yard_id,phone,email,licence_class,air_brake,licence_expiry,status,on_call,notes,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'active','','',0,?,?)`)
          .bind(pid, rec.name, rec.position, rec.yard_id, rec.phone, rec.email, rec.licence_class, rec.air_brake, rec.licence_expiry, now, now));
        evs.push({ kind: 'import', actor: t.actor, title: `${rec.name} imported`, body: `${rec.position || 'No position'} · ${rec.licence_class ? `Class ${rec.licence_class}${rec.air_brake ? ' + air brake' : ''}` : 'no licence class'} · ${certs.length} ticket${certs.length === 1 ? '' : 's'}`, links: [['person', pid]] });
      }
      for (const cr of certs) {
        st.push(t.db.prepare('DELETE FROM certifications WHERE person_id=? AND LOWER(name)=LOWER(?)').bind(pid, cr.name));
        st.push(t.db.prepare('INSERT INTO certifications (id,person_id,name,issued,expires) VALUES (?,?,?,NULL,?)').bind(id('c'), pid, cr.name, cr.expires));
      }
    }
  }
  for (let i = 0; i < st.length; i += 100) await t.db.batch(st.slice(i, i + 100));
  await logEvents(t.db, evs);
  return c.json({ created, updated, skipped: p.rows.length - good.length, newTypes: p.newTypes, newYards: p.newYards });
});

ops.get('/import/template/:kind', c => {
  const kind = c.req.param('kind');
  const csv = kind === 'people'
    ? 'Name,Position,Yard,Phone,Email,Licence class,Air brake,Licence expiry,H2S Alive expiry,First Aid expiry,TDG expiry,WHMIS expiry,Ground Disturbance 201 expiry\nJane Doe,Vac operator,Drayton Valley,780-555-0100,,3,Y,2029-04-30,2027-06-01,2027-02-15,2028-01-10,2026-12-31,\n'
    : 'Unit #,Type,Make,Model,Year,VIN,Plate,Yard,Status,Registration expiry,CVIP expiry,Odometer km,Engine hours,Next service,Capacity,Notes\nV-110,Vac truck,Kenworth,T880,2023,,,Drayton Valley,Active,2027-03-31,2027-05-15,182000,6100,2027-01-20,16 m³,\n';
  return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${kind === 'people' ? 'crew' : 'fleet'}-template.csv"` } });
});

// ---------------- AI access: what the assistant may use, per role and per person ----------------
export const AI_AREAS: [string, string][] = [['fleet', 'Board, trucks and crew sheets'], ['people', 'People, tickets and hours'], ['customers', 'Customers and jobs'], ['business', 'Owner numbers (revenue, utilization)'], ['inbox', 'Company email'], ['spend', 'Fuel and card spend'], ['billing', 'Field tickets and invoices'], ['safety', 'Safety forms, incidents and journeys'], ['time', 'Timesheets and hours'], ['sales', 'Sales pipeline'], ['market', 'AER market data'], ['field', 'Field record: clock taps, photos, equipment and stock'], ['portal', 'Customer portal (their own jobs)']];
const AI_DEFAULT: Record<string, string[]> = {
  owner: ['fleet', 'people', 'customers', 'business', 'inbox', 'spend', 'billing', 'safety', 'time', 'sales', 'market', 'field'], dispatcher: ['fleet', 'people', 'customers', 'business', 'inbox', 'billing', 'safety', 'time', 'market', 'field'],
  office: ['fleet', 'people', 'customers', 'business', 'inbox', 'spend', 'billing', 'safety', 'time', 'sales', 'market', 'field'], sales: ['fleet', 'customers', 'sales', 'market', 'time', 'field'], field: ['fleet', 'billing', 'safety', 'time', 'field'], customer: ['portal'],
};
async function effectivePolicy(t: Tenant, userId: string) {
  const rows = (await t.db.prepare(`SELECT * FROM ai_policy WHERE (scope='user' AND key=?) OR (scope='role' AND key=?)`).bind(userId, t.role).all<any>().catch(() => ({ results: [] as any[] }))).results;
  const u = rows.find(r => r.scope === 'user'), r = rows.find(x => x.scope === 'role');
  const pick = u ?? r;
  return { enabled: pick ? !!pick.enabled : true, areas: pick ? JSON.parse(pick.areas || '[]') as string[] : AI_DEFAULT[t.role] ?? [], from: u ? 'person' : r ? 'role' : 'default' };
}
ops.get('/ai-policy/me', async c => { const t = T(c); return c.json(await effectivePolicy(t, (c.get('user') as User).id)); });
ops.get('/ai-policy', async c => {
  const t = need(c, 'admin');
  const rows = (await t.db.prepare('SELECT * FROM ai_policy').all<any>()).results;
  const members = (await c.env.DB.prepare(`SELECT u.id, u.name, m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=? AND u.id NOT LIKE 'guest-%' ORDER BY m.role, u.name`).bind(t.company.id).all<any>()).results;
  const roles = Object.keys(AI_DEFAULT).map(role => { const r = rows.find(x => x.scope === 'role' && x.key === role); return { role, enabled: r ? !!r.enabled : true, areas: r ? JSON.parse(r.areas) : AI_DEFAULT[role], custom: !!r }; });
  const users = members.map(m => { const r = rows.find(x => x.scope === 'user' && x.key === m.id); return { ...m, override: r ? { enabled: !!r.enabled, areas: JSON.parse(r.areas) } : null }; });
  return c.json({ areas: AI_AREAS, roles, users });
});
ops.put('/ai-policy', async c => {
  const t = need(c, 'admin');
  const b = await c.req.json<{ scope: string; key: string; enabled?: boolean; areas?: string[]; clear?: boolean }>();
  if (!['role', 'user'].includes(b.scope) || !b.key) throw new Error('Bad policy');
  if (b.clear) { await t.db.prepare('DELETE FROM ai_policy WHERE scope=? AND key=?').bind(b.scope, b.key).run(); return c.json({ ok: true }); }
  const areas = (b.areas ?? []).filter(a => AI_AREAS.some(([k]) => k === a));
  await t.db.prepare('INSERT OR REPLACE INTO ai_policy (scope,key,enabled,areas,updated_at) VALUES (?,?,?,?,?)').bind(b.scope, b.key, b.enabled === false ? 0 : 1, JSON.stringify(areas), nowIso()).run();
  await logEvent(t.db, { kind: 'edit', actor: t.actor, title: `AI access changed for ${b.scope === 'role' ? `role ${b.key}` : 'a team member'}`, body: b.enabled === false ? 'Assistant turned off' : `Can use: ${areas.join(', ') || 'nothing'}`, links: [] });
  return c.json({ ok: true });
});

// ---------------- truck GPS ----------------
ops.get('/gps', async c => {
  const t = T(c);
  const { telematicsSource, refreshDemoPositions } = await import('../connectors/gps');
  const src = await telematicsSource(t);
  if (!src) return c.json({ source: null, units: [] });
  const clock = src.status === 'demo' ? await refreshDemoPositions(t) : null;
  const rows = (await t.db.prepare(`SELECT p.*, u.unit_no, u.type FROM unit_positions p JOIN units u ON u.id=p.unit_id WHERE u.status<>'retired'`).all<any>()).results;
  return c.json({ source: { provider: src.provider, status: src.status }, clock, units: rows });
});

// ---------------- unit types (what each type needs from its operator) ----------------
ops.patch('/types/:code', async c => {
  const t = need(c, 'fleet.write');
  const b = await c.req.json<any>();
  const cur = await t.db.prepare('SELECT * FROM unit_types WHERE code=?').bind(c.req.param('code')).first<any>();
  if (!cur) throw new Error('Unknown type');
  const tickets = Array.isArray(b.tickets) ? JSON.stringify(b.tickets.map((x: unknown) => str(x, 60)).filter(Boolean)) : cur.tickets;
  await t.db.prepare('UPDATE unit_types SET label=?, licence_class=?, air_brake=?, tickets=?, crew_size=?, powered=? WHERE code=?')
    .bind(str(b.label ?? cur.label, 60), Math.min(7, Math.max(1, Number(b.licence_class ?? cur.licence_class))), b.air_brake ?? cur.air_brake ? 1 : 0, tickets, Math.min(6, Math.max(0, Number(b.crew_size ?? cur.crew_size))), b.powered ?? cur.powered ? 1 : 0, cur.code).run();
  return c.json({ ok: true });
});

// ---------------- customer portal ----------------
// Everything here is filtered to the signed-in customer. No crew phone numbers, rates or internal notes.
const CUSTOMER_KINDS = ['created', 'booked', 'status', 'ticket', 'request'];
ops.get('/portal', async c => {
  const t = need(c, 'portal'); const db = t.db; const cid = t.customerId!; const today = localToday(t.company.timezone);
  const cu = await db.prepare('SELECT id,name,msa_status FROM customers WHERE id=?').bind(cid).first<any>();
  if (!cu) throw new Error('Customer not found');
  const [sites, jobs, crew, events, tickets] = await Promise.all([
    db.prepare('SELECT id,name,lsd,facility_id,lat,lon FROM sites WHERE customer_id=? ORDER BY name').bind(cid).all<any>().then(r => r.results),
    db.prepare(`SELECT j.id,j.number,j.title,j.scope,j.status,j.priority,j.req_date,j.req_start,j.hours,j.po,j.needs,s.name site_name,s.lsd FROM jobs j LEFT JOIN sites s ON s.id=j.site_id WHERE j.customer_id=? ORDER BY j.req_date DESC, j.req_start DESC LIMIT 120`).bind(cid).all<any>().then(r => r.results),
    db.prepare(`SELECT b.job_id, b.start_at, b.end_at, u.unit_no, u.type, (SELECT GROUP_CONCAT(p.name, ', ') FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=b.id) crew FROM bookings b JOIN units u ON u.id=b.unit_id JOIN jobs j ON j.id=b.job_id WHERE j.customer_id=?`).bind(cid).all<any>().then(r => r.results),
    timeline(db, 'customer', cid, 80),
    db.prepare(`SELECT id, work_date, location, amount, status, description FROM tickets WHERE UPPER(customer) LIKE ? ORDER BY work_date DESC LIMIT 40`).bind('%' + cu.name.toUpperCase().split(' ')[0] + '%').all<any>().then(r => r.results).catch(() => []),
  ]);
  const first = (n: string) => n.split(', ').map(x => x.split(' ')[0]).join(', ');
  const out = jobs.map(j => ({ ...j, needs: JSON.parse(j.needs || '[]'), units: crew.filter(b => b.job_id === j.id).map(b => ({ unit_no: b.unit_no, type: b.type, start_at: b.start_at, end_at: b.end_at, crew: b.crew ? first(b.crew) : '' })) }));
  return c.json({
    customer: cu, today, sites,
    upcoming: out.filter(j => j.req_date >= today && !['cancelled', 'invoiced'].includes(j.status)).reverse(),
    past: out.filter(j => j.req_date < today).slice(0, 40),
    tickets,
    activity: events.filter(e => CUSTOMER_KINDS.includes(e.kind)).map(e => ({ id: e.id, at: e.at, kind: e.kind, title: e.title.replace(/ with [^·]+$/, ''), body: e.kind === 'booked' ? '' : e.body.split('\nWarnings')[0] })),
  });
});
ops.post('/portal/request', async c => {
  const t = need(c, 'portal'); const db = t.db;
  const b = await c.req.json<any>();
  if (!str(b.title)) throw new Error('Tell us what you need done.');
  if (!DAY.test(b.req_date ?? '')) throw new Error('Pick a day.');
  if (b.site_id && !(await db.prepare('SELECT 1 FROM sites WHERE id=? AND customer_id=?').bind(b.site_id, t.customerId).first())) throw new Error('Unknown site.');
  const needs = (Array.isArray(b.needs) && b.needs.length ? b.needs : [{ type: 'vac', qty: 1 }]).map((n: any) => ({ type: str(n.type, 30), qty: Math.min(6, Math.max(1, Math.floor(n.qty) || 1)) }));
  const jid = id('j'); const number = await nextJobNumber(db); const now = nowIso();
  await db.prepare(`INSERT INTO jobs (id,number,customer_id,site_id,title,scope,status,priority,req_date,req_start,hours,needs,crew_size,contact_id,po,notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,'requested',?,?,?,?,?,1,NULL,?,?,?,?,?)`)
    .bind(jid, number, t.customerId, b.site_id || null, str(b.title, 160), str(b.scope, 4000), b.priority === 'urgent' ? 'urgent' : 'normal', b.req_date, /^\d{2}:\d{2}$/.test(b.req_start) ? b.req_start : '07:00', Math.min(24, Math.max(1, Number(b.hours) || 8)), JSON.stringify(needs), str(b.po, 60), `Requested through the customer portal by ${t.actor}.`, t.actor, now, now).run();
  await logEvent(db, { kind: 'request', actor: t.actor, title: `${number} requested by the customer: ${str(b.title, 160)}`, body: `${b.req_date} ${b.req_start ?? ''}${b.priority === 'urgent' ? ' · URGENT' : ''}`, links: [['job', jid], ['customer', t.customerId], ['site', b.site_id]] });
  // Tell the dispatchers (in-app push). No email or text to anyone outside the company.
  const disp = (await c.env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','dispatcher')`).bind(t.company.id).all<any>()).results;
  if (!t.viewing) for (const d of disp) await pushToUser(c.env, d.user_id, { title: `${b.priority === 'urgent' ? 'URGENT ' : ''}Request ${number}`, body: `${str(b.title, 80)} · ${b.req_date}`, url: `/jobs/${jid}` });
  return c.json({ id: jid, number });
});

// ---------------- admin ----------------
ops.post('/admin/sample', async c => {
  const t = need(c, 'admin');
  const r = await loadSample(t.db, localToday(t.company.timezone), t.actor, !!t.settings.presentation);
  await seedSampleCrm(t);
  await seedSampleTickets(t);
  await seedSampleSpace(t, c.env);
  await seedSampleCosts(t);
  await seedSampleSafety(t, c.env);
  await seedSampleTime(t, c.env);
  await seedSampleFinance(t);
  await seedSampleReports(t, c.env);
  await seedSampleAccounts(t, c.env);
  await seedSampleQuotes(t);
  await seedSampleField(t, c.env);
  return c.json(r);
});
// Move a demo company's dates to today now (it also runs nightly).
ops.post('/admin/roll-demo', async c => { const t = need(c, 'admin'); if (!t.settings.presentation) throw new Error('Only demo companies move their dates.'); return c.json({ rolled: await rollDemo(c.env, t.company.id) }); });
// Add sample tickets and invoices to a company that already has the sample loaded.
ops.post('/admin/sample-tickets', async c => { const t = need(c, 'admin'); await seedSampleTickets(t); await seedSampleSpace(t, c.env); await seedSampleCosts(t); await seedSampleSafety(t, c.env); await seedSampleTime(t, c.env); await seedSampleFinance(t); await seedSampleReports(t, c.env); await seedSampleAccounts(t, c.env); await seedSampleQuotes(t); await seedSampleField(t, c.env); await seedSampleRecords(t); await seedSampleRoutes(t, c.env); await seedSampleLoadout(t); return c.json({ ok: true }); });
ops.delete('/admin/sample', async c => {
  const t = need(c, 'admin');
  await clearSampleReports(t.db);
  await clearSampleField(t.db);
  await clearSampleAccounts(t.db);
  await clearSampleQuotes(t.db);
  await clearSampleFinance(t.db);
  await clearSampleTickets(t.db);
  await clearSampleSafety(t.db);
  await clearSampleTime(t.db);
  await clearSampleSpace(t.db);
  await clearSampleLoadout(t.db);
  await t.db.prepare('DELETE FROM costs WHERE sample=1').run();
  await clearSample(t.db);
  await t.db.batch([t.db.prepare('DELETE FROM sales_activities WHERE sample=1'), t.db.prepare('DELETE FROM opportunities WHERE sample=1'), t.db.prepare('DELETE FROM messages WHERE sample=1'), t.db.prepare('DELETE FROM card_transactions WHERE sample=1'), t.db.prepare('DELETE FROM card_assignments WHERE sample=1'), t.db.prepare(`DELETE FROM connectors WHERE status='demo'`)]);
  return c.json({ ok: true });
});
ops.get('/members', async c => {
  const t = need(c, 'people.write');
  const rows = (await c.env.DB.prepare(`SELECT u.id, u.name, u.email, m.role, m.person_id, m.customer_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=? AND u.id NOT LIKE 'guest-%' ORDER BY u.created_at`).bind(t.company.id).all<any>()).results;
  const invites = (await c.env.DB.prepare('SELECT email, role, invited_by, created_at FROM company_invites WHERE company_id=? ORDER BY created_at').bind(t.company.id).all<any>()).results;
  return c.json({ members: rows, invites, role: t.role });
});
// Add someone by email: they join with this role the first time they sign in with that email.
ops.post('/members/invite', async c => {
  const t = need(c, 'admin');
  const b = await c.req.json<{ email?: string; role?: string }>();
  const email = String(b.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  if (!['owner', 'dispatcher', 'office', 'field', 'sales', 'customer'].includes(String(b.role))) throw new Error('Pick a role.');
  // Only say so when they are already on this team: whether an email uses Service Road elsewhere is not this owner's business.
  const onTeam = await c.env.DB.prepare('SELECT 1 AS ok FROM users u JOIN memberships m ON m.user_id=u.id AND m.company_id=? WHERE u.email=?').bind(t.company.id, email).first<any>();
  if (onTeam) throw new Error('That person is already on your team. Change their role in the list.');
  await c.env.DB.prepare('DELETE FROM company_invites WHERE company_id=? AND email=?').bind(t.company.id, email).run();
  await c.env.DB.prepare('INSERT INTO company_invites (company_id,email,role,invited_by,created_at) VALUES (?,?,?,?,?)').bind(t.company.id, email, b.role, t.actor, new Date().toISOString()).run();
  if (String(c.env.APP_URL ?? '').startsWith('https://')) {
    await sendEmail(c.env, [email], `${t.company.name} added you to Service Road Ops`,
      shell('You were added', `<p>${esc(t.actor)} added you to <b>${esc(t.company.name)}</b> on Service Road Ops.</p><p><a href="${esc(c.env.APP_URL)}">Open Service Road Ops</a> and sign in with ${esc(email)}. There is no password: we email you a 6-digit code.</p>`),
      `${t.actor} added you to ${t.company.name} on Service Road Ops. Open ${c.env.APP_URL} and sign in with ${email}.`).catch((e: unknown) => console.error("invite email", e));
  }
  return c.json({ ok: true });
});
ops.delete('/members/invite/:email', async c => {
  const t = need(c, 'admin');
  await c.env.DB.prepare('DELETE FROM company_invites WHERE company_id=? AND email=?').bind(t.company.id, decodeURIComponent(c.req.param('email')).toLowerCase()).run();
  return c.json({ ok: true });
});
ops.patch('/members/:userId', async c => {
  const t = need(c, 'admin');
  const b = await c.req.json<{ role?: string; person_id?: string | null; customer_id?: string | null }>();
  if (b.role && !['owner', 'dispatcher', 'office', 'field', 'sales', 'customer'].includes(b.role)) throw new Error('Unknown role');
  const owners = (await c.env.DB.prepare(`SELECT COUNT(*) n FROM memberships WHERE company_id=? AND role='owner'`).bind(t.company.id).first<{ n: number }>())!.n;
  const cur = await c.env.DB.prepare('SELECT role FROM memberships WHERE company_id=? AND user_id=?').bind(t.company.id, c.req.param('userId')).first<any>();
  if (cur?.role === 'owner' && b.role && b.role !== 'owner' && owners <= 1) throw new Error('Keep at least one owner.');
  if (b.role) await c.env.DB.prepare('UPDATE memberships SET role=? WHERE company_id=? AND user_id=?').bind(b.role, t.company.id, c.req.param('userId')).run();
  if ('customer_id' in b) await c.env.DB.prepare('UPDATE memberships SET customer_id=? WHERE company_id=? AND user_id=?').bind(b.customer_id || null, t.company.id, c.req.param('userId')).run();
  if ('person_id' in b) await c.env.DB.prepare('UPDATE memberships SET person_id=? WHERE company_id=? AND user_id=?').bind(b.person_id || null, t.company.id, c.req.param('userId')).run();
  return c.json({ ok: true });
});
