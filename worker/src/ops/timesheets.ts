// Timesheets and payroll. Each person's day is drafted from what already happened (bookings on the board,
// the signed field ticket's start/end, and journey check-ins for travel), the crew confirms or fixes it on the
// phone, the office approves, and each pay period exports to payroll with Alberta overtime worked out:
// overtime is the greater of hours over 8 in a day or over 44 in a week (both editable in pay settings).
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, can, type Tenant } from './tenant';
import { localToday } from './sample';
import { utcToLocal } from './safety';
import { logEvent } from './timeline';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const T = (c: Context<Ctx>) => c.get('tenant');
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const DAY = /^\d{4}-\d{2}-\d{2}$/, LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400_000);
const q = (h: number) => Math.round(h * 4) / 4;   // quarter hours
const hrs = (a: string, b: string) => a && b ? Math.max(0, (Date.parse(b + ':00Z') - Date.parse(a + ':00Z')) / 3600_000) : 0;
const KINDS = ['work', 'travel', 'standby', 'shop', 'training'];
export const KIND_LABEL: Record<string, string> = { work: 'On the job', travel: 'Travel', standby: 'Standby', shop: 'Shop / yard', training: 'Training' };

// ---------------- pay settings ----------------
export interface PaySettings { period: 'weekly' | 'biweekly'; anchor: string; otDaily: number; otWeekly: number; otRate: number; loaRate: number; breakAfter: number; breakMin: number }
export const DEFAULT_PAY: PaySettings = { period: 'biweekly', anchor: '2026-01-04', otDaily: 8, otWeekly: 44, otRate: 1.5, loaRate: 0, breakAfter: 5, breakMin: 30 };
export const paySettings = (t: Tenant): PaySettings => ({ ...DEFAULT_PAY, ...((t.settings as any).pay ?? {}) });
export function periodOf(p: PaySettings, d: string) {
  const len = p.period === 'weekly' ? 7 : 14;
  const off = Math.floor(daysBetween(p.anchor, d) / len) * len;
  const start = addDays(p.anchor, off);
  return { start, end: addDays(start, len - 1), len };
}

// ---------------- Alberta general holidays ----------------
function nthWeekday(y: number, m: number, wd: number, n: number) { const d = new Date(Date.UTC(y, m, 1)); const shift = (wd - d.getUTCDay() + 7) % 7; return new Date(Date.UTC(y, m, 1 + shift + (n - 1) * 7)).toISOString().slice(0, 10); }
function easter(y: number) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1; return new Date(Date.UTC(y, mo - 1, da)).toISOString().slice(0, 10); }
export function holidays(y: number): Record<string, string> {
  const victoria = (() => { const d = new Date(Date.UTC(y, 4, 24)); d.setUTCDate(24 - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();
  return {
    [`${y}-01-01`]: 'New Year’s Day', [nthWeekday(y, 1, 1, 3)]: 'Alberta Family Day', [addDays(easter(y), -2)]: 'Good Friday', [victoria]: 'Victoria Day',
    [`${y}-07-01`]: 'Canada Day', [nthWeekday(y, 8, 1, 1)]: 'Labour Day', [nthWeekday(y, 9, 1, 2)]: 'Thanksgiving Day', [`${y}-11-11`]: 'Remembrance Day', [`${y}-12-25`]: 'Christmas Day',
  };
}
const holidayOn = (d: string) => holidays(Number(d.slice(0, 4)))[d] ?? '';

// ---------------- drafting a day from the records ----------------
async function dayRecords(db: D1Database, tz: string, personId: string, date: string) {
  const next = addDays(date, 1);
  const bks = (await db.prepare(`SELECT b.id, b.start_at, b.end_at, b.job_id, b.unit_id, u.unit_no, j.number, c.name customer,
      (SELECT t.start_at || '|' || t.end_at FROM field_tickets t WHERE t.booking_id=b.id AND t.status<>'void' AND t.start_at<>'' AND t.end_at<>'' LIMIT 1) ticket
    FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id
    WHERE cr.person_id=? AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`).bind(personId, next + 'T00:00', date + 'T00:00').all<any>()).results;
  const jr = (await db.prepare(`SELECT booking_id, depart_at, arrived_at, left_at, closed_at FROM journeys WHERE person_id=? AND booking_id IN (${bks.map(() => '?').join(',') || "''"})`).bind(personId, ...bks.map(b => b.id)).all<any>().catch(() => ({ results: [] as any[] }))).results;
  const clip = (v: string) => v < date + 'T00:00' ? date + 'T00:00' : v > next + 'T00:00' ? next + 'T00:00' : v;
  const L = (iso: string) => iso ? utcToLocal(iso, tz) : '';
  return bks.map(b => {
    const [ts, te] = (b.ticket ?? '').split('|');
    const ws = clip(ts || b.start_at), we = clip(te || b.end_at);
    const j = jr.find(x => x.booking_id === b.id);
    const out = j ? hrs(L(j.depart_at), L(j.arrived_at) || ws) : 0, back = j?.closed_at && j?.left_at ? hrs(L(j.left_at), L(j.closed_at)) : 0;
    return { ...b, ws, we, work: hrs(ws, we), from_ticket: !!ts, travel: q(out + back), first: j ? L(j.depart_at) : '', last: j?.closed_at ? L(j.closed_at) : '' };
  });
}
/** What the records say this person's day was. */
export async function draftDay(t: Tenant, personId: string, date: string) {
  const p = paySettings(t); const recs = await dayRecords(t.db, t.company.timezone, personId, date);
  if (!recs.length) return null;
  // Phone clock taps (Start day / End day) widen the day when they fall outside the jobs: yard time before and after.
  const taps = (await t.db.prepare(`SELECT action, at FROM observations WHERE kind='clock' AND person_id=? AND work_date=? AND action IN ('start','end') ORDER BY at`).bind(personId, date).all<any>().catch(() => ({ results: [] as any[] }))).results;
  const clockIn = taps.find(x => x.action === 'start') ? utcToLocal(taps.find(x => x.action === 'start').at, t.company.timezone) : '';
  const clockOut = taps.filter(x => x.action === 'end').at(-1) ? utcToLocal(taps.filter(x => x.action === 'end').at(-1).at, t.company.timezone) : '';
  const starts = recs.flatMap(r => [r.first, r.ws].filter(Boolean)).sort(), ends = recs.flatMap(r => [r.last, r.we].filter(Boolean)).sort();
  const yardBefore = clockIn && clockIn < starts[0] ? hrs(clockIn, starts[0]) : 0, yardAfter = clockOut && clockOut > ends[ends.length - 1] ? hrs(ends[ends.length - 1], clockOut) : 0;
  if (yardBefore) starts.unshift(clockIn); if (yardAfter) ends.push(clockOut);
  const start = starts[0], end = ends[ends.length - 1];
  // Paid time is the union of work and travel periods, so a split day (night shift ending at 06:00, back at 13:00) isn't counted as one long shift.
  const iv: [string, string][] = [...recs.flatMap(r => [[r.ws, r.we], ...(r.first && r.first < r.ws ? [[r.first, r.ws]] : []), ...(r.last && r.last > r.we ? [[r.we, r.last]] : [])] as [string, string][]), ...(yardBefore ? [[clockIn, starts[1] ?? clockIn]] : []), ...(yardAfter ? [[ends[ends.length - 2] ?? clockOut, clockOut]] : [])].sort((a, b) => a[0].localeCompare(b[0])) as [string, string][];
  let span = 0, cs = '', ce = '';
  for (const [a, b] of iv) { if (!cs) { cs = a; ce = b; } else if (a <= ce) { if (b > ce) ce = b; } else { span += hrs(cs, ce); cs = a; ce = b; } }
  if (cs) span += hrs(cs, ce);
  const brk = span > p.breakAfter ? p.breakMin : 0;
  const lines = recs.map((r, i) => ({ kind: 'work', job_id: r.job_id, booking_id: r.id, unit_id: r.unit_id, hours: q(r.work), note: `${r.number ?? 'Booking'} · ${r.customer ?? ''} · ${r.unit_no}${r.from_ticket ? ' (field ticket times)' : ''}`, sort: i }));
  const travel = q(recs.reduce((s, r) => s + r.travel, 0));
  // The unpaid break comes off the longest stretch of work, so the lines add up to the paid hours.
  if (brk) { const big = lines.reduce((a, l) => l.hours > a.hours ? l : a, lines[0]); big.hours = q(Math.max(0, big.hours - brk / 60)); }
  const yard = q(yardBefore + yardAfter);
  if (yard > 0) lines.push({ kind: 'shop', job_id: null as any, booking_id: null as any, unit_id: null as any, hours: yard, note: 'Yard time from the phone clock (Start day / End day)', sort: 80 });
  if (travel > 0) lines.push({ kind: 'travel', job_id: recs[0].job_id, booking_id: null as any, unit_id: recs[0].unit_id, hours: travel, note: 'Yard to site and back (journey check-ins)', sort: 90 });
  return { start_at: start, end_at: end, break_min: brk, hours: q(Math.max(0, span - brk / 60)), lines, booked: q(recs.reduce((s, r) => s + hrs(r.start_at < date + 'T00:00' ? date + 'T00:00' : r.start_at, r.end_at > addDays(date, 1) + 'T00:00' ? addDays(date, 1) + 'T00:00' : r.end_at), 0)) };
}
async function writeLines(db: D1Database, id: string, lines: any[]) {
  const st = [db.prepare('DELETE FROM timesheet_lines WHERE timesheet_id=?').bind(id), ...lines.slice(0, 20).map((l, i) => db.prepare('INSERT INTO timesheet_lines (id,timesheet_id,kind,job_id,booking_id,unit_id,hours,note,sort) VALUES (?,?,?,?,?,?,?,?,?)').bind(nid('tl'), id, KINDS.includes(l.kind) ? l.kind : 'work', l.job_id || null, l.booking_id || null, l.unit_id || null, q(Math.max(0, Number(l.hours) || 0)), str(l.note, 160), i))];
  await db.batch(st);
}
/** After a phone clock tap: rebuild that day's sheet if it's still an automatic draft, or make one. */
export async function redraftFromClock(t: Tenant, personId: string, date: string) {
  const s = await t.db.prepare('SELECT id, status, source FROM timesheets WHERE person_id=? AND work_date=?').bind(personId, date).first<any>();
  if (s && (s.status !== 'draft' || s.source !== 'auto')) return false;
  const d = await draftDay(t, personId, date); if (!d) return false;
  const now = nowIso();
  if (s) await t.db.prepare('UPDATE timesheets SET start_at=?, end_at=?, break_min=?, hours=?, updated_at=? WHERE id=?').bind(d.start_at, d.end_at, d.break_min, d.hours, now, s.id).run();
  const id = s?.id ?? nid('ts');
  if (!s) await t.db.prepare('INSERT INTO timesheets (id,person_id,work_date,status,start_at,end_at,break_min,hours,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(id, personId, date, 'draft', d.start_at, d.end_at, d.break_min, d.hours, 'auto', now, now).run();
  await writeLines(t.db, id, d.lines);
  return true;
}
/** Make an automatic draft for every person who worked on each day in the range (up to today) that has no sheet yet. */
export async function ensureDrafts(t: Tenant, from: string, to: string, personId?: string | null, sample = false) {
  const today = localToday(t.company.timezone); const last = to > today ? today : to; if (last < from) return 0;
  const rows = (await t.db.prepare(`SELECT DISTINCT cr.person_id, SUBSTR(b.start_at,1,10) d FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.kind='job' AND b.start_at >= ? AND b.start_at < ? ${personId ? 'AND cr.person_id=?' : ''}`).bind(from + 'T00:00', addDays(last, 1) + 'T00:00', ...(personId ? [personId] : [])).all<any>()).results;
  const have = new Set((await t.db.prepare(`SELECT person_id || '|' || work_date k FROM timesheets WHERE work_date >= ? AND work_date <= ?`).bind(from, last).all<any>()).results.map(r => r.k));
  let n = 0;
  for (const r of rows) {
    if (have.has(`${r.person_id}|${r.d}`)) continue;
    const d = await draftDay(t, r.person_id, r.d); if (!d) continue;
    const id = nid('ts'), now = nowIso();
    await t.db.prepare('INSERT INTO timesheets (id,person_id,work_date,status,start_at,end_at,break_min,hours,source,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(id, r.person_id, r.d, 'draft', d.start_at, d.end_at, d.break_min, d.hours, 'auto', sample ? 1 : 0, now, now).run();
    await writeLines(t.db, id, d.lines); have.add(`${r.person_id}|${r.d}`); n++;
  }
  return n;
}

// ---------------- checks and overtime ----------------
async function flagsFor(t: Tenant, s: any, booked: number | null) {
  const p = paySettings(t); const out: string[] = [];
  if (s.hours > t.settings.maxHours) out.push(`${q(s.hours)} h worked (company limit ${t.settings.maxHours} h)`);
  if (s.hours > p.breakAfter && !s.break_min) out.push(`No break recorded over ${p.breakAfter} h`);
  if (booked != null && booked > 0 && s.hours - booked > 1.5) out.push(`${q(s.hours - booked)} h more than the board and field ticket show`);
  if (booked === 0 && s.hours > 0 && !s.lines?.some((l: any) => ['shop', 'training'].includes(l.kind))) out.push('Nothing booked that day');
  const hol = holidayOn(s.work_date); if (hol && s.hours > 0) out.push(`Worked ${hol} (general holiday pay)`);
  return out;
}
/** Regular / overtime / holiday hours per person for a set of days, Alberta rules: OT = max(daily over X, weekly over Y). */
export function payCalc(p: PaySettings, sheets: any[], periodStart: string) {
  const byP = new Map<string, any[]>(); for (const s of sheets) { const a = byP.get(s.person_id) ?? []; a.push(s); byP.set(s.person_id, a); }
  const out = new Map<string, { total: number; regular: number; ot: number; holiday: number; loa: number; worked: number }>();
  for (const [pid, list] of byP) {
    let regular = 0, ot = 0, holiday = 0, loa = 0, days = 0, total = 0;
    const weeks = new Map<number, any[]>(); for (const s of list) { const w = Math.floor(daysBetween(periodStart, s.work_date) / 7); weeks.set(w, [...(weeks.get(w) ?? []), s]); }
    for (const wk of weeks.values()) {
      const work = wk.filter(s => !holidayOn(s.work_date));
      holiday += wk.filter(s => holidayOn(s.work_date)).reduce((n, s) => n + s.hours, 0);
      const sum = work.reduce((n, s) => n + s.hours, 0);
      const daily = work.reduce((n, s) => n + Math.max(0, s.hours - p.otDaily), 0);
      const o = Math.max(daily, Math.max(0, sum - p.otWeekly));
      ot += o; regular += sum - o;
    }
    for (const s of list) { total += s.hours; if (s.loa) loa++; if (s.hours > 0) days++; }
    out.set(pid, { total: q(total), regular: q(regular), ot: q(ot), holiday: q(holiday), loa, worked: days });
  }
  return out;
}

async function periodData(t: Tenant, date: string, onlyPerson?: string | null) {
  const p = paySettings(t); const per = periodOf(p, date);
  await ensureDrafts(t, per.start, per.end, onlyPerson);
  const sheets = (await t.db.prepare(`SELECT s.* FROM timesheets s WHERE s.work_date >= ? AND s.work_date <= ? ${onlyPerson ? 'AND s.person_id=?' : ''} ORDER BY s.work_date`).bind(per.start, per.end, ...(onlyPerson ? [onlyPerson] : [])).all<any>()).results;
  const people = (await t.db.prepare(`SELECT id, name, position FROM people WHERE ${onlyPerson ? 'id=?' : "status<>'inactive' OR id IN (SELECT person_id FROM timesheets WHERE work_date>=? AND work_date<=?)"} ORDER BY name`).bind(...(onlyPerson ? [onlyPerson] : [per.start, per.end])).all<any>()).results;
  const booked = new Map((await t.db.prepare(`SELECT cr.person_id || '|' || SUBSTR(b.start_at,1,10) k, SUM((julianday(b.end_at)-julianday(b.start_at))*24) h FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.start_at >= ? AND b.start_at < ? GROUP BY 1`).bind(per.start + 'T00:00', addDays(per.end, 1) + 'T00:00').all<any>()).results.map(r => [r.k, Number(r.h) || 0]));
  const lines = sheets.length ? (await t.db.prepare(`SELECT timesheet_id, kind, hours FROM timesheet_lines WHERE timesheet_id IN (SELECT id FROM timesheets WHERE work_date >= ? AND work_date <= ?)`).bind(per.start, per.end).all<any>()).results : [];
  const calc = payCalc(p, sheets, per.start);
  const rates = can(t.role, 'payroll') ? new Map((await t.db.prepare('SELECT person_id, rate, employee_no FROM pay_rates').all<any>()).results.map(r => [r.person_id, r])) : null;
  const rows = [];
  for (const pe of people) {
    const mine = sheets.filter(s => s.person_id === pe.id);
    if (!mine.length && onlyPerson == null && !['operator', 'swamper', 'supervisor'].some(k => (pe.position ?? '').toLowerCase().includes(k))) continue;
    const days: Record<string, any> = {};
    for (const s of mine) { const ls = lines.filter(l => l.timesheet_id === s.id); const rec = ls.filter(l => ['work', 'travel'].includes(l.kind)).reduce((n, l) => n + Number(l.hours || 0), 0); days[s.work_date] = { id: s.id, hours: s.hours, status: s.status, loa: !!s.loa, flags: await flagsFor(t, { ...s, lines: ls }, rec || (booked.get(`${pe.id}|${s.work_date}`) ?? 0)) }; }
    const c = calc.get(pe.id) ?? { total: 0, regular: 0, ot: 0, holiday: 0, loa: 0, worked: 0 };
    const r = rates?.get(pe.id);
    const gross = r?.rate ? Math.round((c.regular * r.rate + (c.ot + c.holiday) * r.rate * p.otRate + c.loa * p.loaRate) * 100) / 100 : null;
    rows.push({ person_id: pe.id, name: pe.name, position: pe.position, days, ...c, loa_amount: c.loa * p.loaRate, gross, rate: rates ? r?.rate ?? null : undefined, employee_no: rates ? r?.employee_no ?? '' : undefined, status: { draft: mine.filter(s => s.status === 'draft').length, submitted: mine.filter(s => s.status === 'submitted').length, approved: mine.filter(s => s.status === 'approved').length, exported: mine.filter(s => s.status === 'exported').length } });
  }
  const hol = Object.entries({ ...holidays(Number(per.start.slice(0, 4))), ...holidays(Number(per.end.slice(0, 4))) }).filter(([d]) => d >= per.start && d <= per.end).map(([date, name]) => ({ date, name }));
  return { period: per, prev: addDays(per.start, -1), next: addDays(per.end, 1), today: localToday(t.company.timezone), pay: p, holidays: hol, people: rows };
}

// ---------------- routes ----------------
export const timesheets = new Hono<Ctx>();
const approver = (t: Tenant) => can(t.role, 'time.approve');
async function sheetFor(t: Tenant, id: string) {
  const s = await t.db.prepare('SELECT s.*, p.name FROM timesheets s JOIN people p ON p.id=s.person_id WHERE s.id=?').bind(id).first<any>();
  if (!s) throw Object.assign(new Error('Timesheet not found'), { status: 404 });
  if (!approver(t) && s.person_id !== t.personId) throw Object.assign(new Error('You can only see your own timesheets.'), { status: 403 });
  return s;
}

timesheets.get('/period', async c => {
  const t = need(c, 'time.write'); const date = DAY.test(c.req.query('date') ?? '') ? c.req.query('date')! : localToday(t.company.timezone);
  const mine = !approver(t) || c.req.query('mine') === '1';
  if (mine && !t.personId) return c.json({ error: 'Your sign-in isn’t linked to an employee record yet. Ask the office to link it (Settings → Team).' }, 400);
  return c.json({ ...(await periodData(t, date, mine ? t.personId : null)), can_approve: approver(t), can_payroll: can(t.role, 'payroll'), mine });
});
timesheets.get('/day/:person/:date', async c => {
  const t = need(c, 'time.write'); const pid = c.req.param('person'), date = c.req.param('date');
  if (!DAY.test(date)) throw new Error('Bad date');
  if (!approver(t) && pid !== t.personId) throw Object.assign(new Error('You can only see your own timesheets.'), { status: 403 });
  await ensureDrafts(t, date, date, pid);
  let s = await t.db.prepare('SELECT s.*, p.name FROM timesheets s JOIN people p ON p.id=s.person_id WHERE s.person_id=? AND s.work_date=? ORDER BY s.created_at LIMIT 1').bind(pid, date).first<any>();
  const person = await t.db.prepare('SELECT id, name FROM people WHERE id=?').bind(pid).first<any>(); if (!person) throw new Error('Person not found');
  const draft = await draftDay(t, pid, date);
  const lines = s ? (await t.db.prepare(`SELECT l.*, j.number job_number, u.unit_no FROM timesheet_lines l LEFT JOIN jobs j ON j.id=l.job_id LEFT JOIN units u ON u.id=l.unit_id WHERE l.timesheet_id=? ORDER BY l.sort`).bind(s.id).all<any>()).results : [];
  const jobs = (await t.db.prepare(`SELECT DISTINCT j.id, j.number, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.req_date >= ? AND j.req_date <= ? ORDER BY j.number`).bind(addDays(date, -3), addDays(date, 3)).all<any>()).results;
  if (s) s = { ...s, lines, flags: await flagsFor(t, { ...s, lines }, (draft ? draft.lines.reduce((n: number, l: any) => n + l.hours, 0) : 0)) };
  return c.json({ sheet: s, person, date, holiday: holidayOn(date), records: draft, jobs, pay: paySettings(t), can_approve: approver(t), mine: pid === t.personId });
});
/** A day with nothing on the board (shop day, training): start a sheet by hand. */
timesheets.post('/new', async c => {
  const t = need(c, 'time.write'); const b = await c.req.json<any>();
  const pid = approver(t) ? str(b.person_id, 40) || t.personId : t.personId; if (!pid) throw new Error('Pick a person.');
  if (!DAY.test(b.date ?? '') || b.date > localToday(t.company.timezone)) throw new Error('Pick a day up to today.');
  const ex = await t.db.prepare('SELECT id FROM timesheets WHERE person_id=? AND work_date=?').bind(pid, b.date).first<any>(); if (ex) return c.json({ id: ex.id });
  const id = nid('ts'), now = nowIso();
  await t.db.prepare('INSERT INTO timesheets (id,person_id,work_date,status,start_at,end_at,break_min,hours,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(id, pid, b.date, 'draft', `${b.date}T07:00`, `${b.date}T15:30`, 30, 8, approver(t) ? 'office' : 'crew', now, now).run();
  await writeLines(t.db, id, [{ kind: 'shop', hours: 8, note: '' }]);
  return c.json({ id });
});
timesheets.put('/:id', async c => {
  const t = need(c, 'time.write'); const s = await sheetFor(t, c.req.param('id')); const b = await c.req.json<any>();
  if (s.status === 'exported') throw new Error('This day was already exported to payroll. Ask the office to fix it in payroll.');
  if (s.status === 'approved' && !approver(t)) throw new Error('This day is approved. Ask the office to send it back if it needs a change.');
  const start = LOCAL.test(b.start_at ?? '') ? b.start_at : s.start_at, end = LOCAL.test(b.end_at ?? '') ? b.end_at : s.end_at;
  if (start && end && end <= start) throw new Error('The end time is before the start time. For a night shift, set the end on the next day.');
  if (hrs(start, end) > 24) throw new Error('That’s more than 24 hours.');
  const brk = Math.max(0, Math.min(240, Math.round(Number(b.break_min ?? s.break_min) || 0)));
  const hours = q(Math.max(0, hrs(start, end) - brk / 60));
  await t.db.prepare('UPDATE timesheets SET start_at=?, end_at=?, break_min=?, hours=?, loa=?, notes=?, source=?, updated_at=? WHERE id=?').bind(start, end, brk, hours, b.loa === undefined ? s.loa : b.loa ? 1 : 0, str(b.notes ?? s.notes, 600), s.person_id === t.personId ? 'crew' : 'office', nowIso(), s.id).run();
  if (Array.isArray(b.lines)) await writeLines(t.db, s.id, b.lines);
  if (b.submit && s.status === 'draft') await t.db.prepare(`UPDATE timesheets SET status='submitted', submitted_at=? WHERE id=?`).bind(nowIso(), s.id).run();
  return c.json({ ok: true, hours });
});
/** Re-draft a day from the records (after the board or ticket changed). */
timesheets.post('/:id/redraft', async c => {
  const t = need(c, 'time.write'); const s = await sheetFor(t, c.req.param('id'));
  if (!['draft', 'submitted'].includes(s.status)) throw new Error('Only drafts and submitted days can be rebuilt.');
  const d = await draftDay(t, s.person_id, s.work_date); if (!d) throw new Error('Nothing on the board that day to rebuild from.');
  await t.db.prepare(`UPDATE timesheets SET start_at=?, end_at=?, break_min=?, hours=?, source='auto', updated_at=? WHERE id=?`).bind(d.start_at, d.end_at, d.break_min, d.hours, nowIso(), s.id).run();
  await writeLines(t.db, s.id, d.lines);
  return c.json({ ok: true });
});
timesheets.post('/submit', async c => {
  const t = need(c, 'time.write'); const b = await c.req.json<any>();
  const ids: string[] = (b.ids ?? []).slice(0, 100); let n = 0;
  for (const id of ids) { const s = await sheetFor(t, id); if (s.status !== 'draft') continue; await t.db.prepare(`UPDATE timesheets SET status='submitted', submitted_at=?, updated_at=? WHERE id=?`).bind(nowIso(), nowIso(), id).run(); n++; }
  return c.json({ submitted: n });
});
timesheets.post('/approve', async c => {
  const t = need(c, 'time.approve'); const b = await c.req.json<any>();
  const ids: string[] = (b.ids ?? []).slice(0, 500); let n = 0;
  for (const id of ids) { const r = await t.db.prepare(`UPDATE timesheets SET status='approved', approved_by=?, approved_at=?, updated_at=? WHERE id=? AND status IN ('draft','submitted')`).bind(t.actor, nowIso(), nowIso(), id).run(); n += (r as any).meta?.changes ?? 1; }
  return c.json({ approved: n });
});
timesheets.post('/:id/reject', async c => {
  const t = need(c, 'time.approve'); const s = await sheetFor(t, c.req.param('id')); const b = await c.req.json<any>();
  if (s.status === 'exported') throw new Error('Already exported to payroll.');
  await t.db.prepare(`UPDATE timesheets SET status='draft', approved_by='', approved_at='', notes=?, updated_at=? WHERE id=?`).bind(str(`${s.notes ? s.notes + '\n' : ''}Sent back by ${t.actor}: ${str(b.note, 300)}`, 900), nowIso(), s.id).run();
  return c.json({ ok: true });
});

// ---------------- payroll ----------------
const csvCell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
timesheets.get('/export.csv', async c => {
  const t = need(c, 'payroll'); const d = await periodData(t, DAY.test(c.req.query('start') ?? '') ? c.req.query('start')! : localToday(t.company.timezone));
  const format = c.req.query('format') === 'daily' ? 'daily' : 'summary'; const p = d.pay; let rows: unknown[][];
  if (format === 'summary') {
    rows = [['Employee number', 'Employee', 'Period start', 'Period end', 'Days worked', 'Regular hours', `Overtime hours (${p.otRate}x)`, 'General holiday hours worked', 'LOA days', 'LOA amount', 'Total hours', 'Hourly rate', 'Gross estimate', 'Unapproved days']];
    for (const r of d.people) if (r.total > 0) rows.push([r.employee_no, r.name, d.period.start, d.period.end, r.worked, r.regular, r.ot, r.holiday, r.loa, r.loa_amount.toFixed(2), r.total, r.rate ?? '', r.gross?.toFixed(2) ?? '', r.status.draft + r.status.submitted]);
  } else {
    const lines = (await t.db.prepare(`SELECT s.work_date, s.start_at, s.end_at, s.break_min, s.hours sheet_hours, s.loa, s.status, p.name, l.kind, l.hours, j.number, c.name customer, u.unit_no FROM timesheets s JOIN people p ON p.id=s.person_id LEFT JOIN timesheet_lines l ON l.timesheet_id=s.id LEFT JOIN jobs j ON j.id=l.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN units u ON u.id=l.unit_id WHERE s.work_date >= ? AND s.work_date <= ? ORDER BY p.name, s.work_date, l.sort`).bind(d.period.start, d.period.end).all<any>()).results;
    rows = [['Employee', 'Date', 'Start', 'End', 'Unpaid break (min)', 'Paid hours (day)', 'LOA', 'Status', 'Type', 'Hours', 'Job', 'Customer', 'Unit']];
    for (const l of lines) rows.push([l.name, l.work_date, l.start_at.slice(11), l.end_at.slice(11), l.break_min, l.sheet_hours, l.loa ? 'yes' : '', l.status, KIND_LABEL[l.kind] ?? '', l.hours ?? '', l.number ?? '', l.customer ?? '', l.unit_no ?? '']);
  }
  return new Response(rows.map(r => r.map(csvCell).join(',')).join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="payroll-${d.period.start}-${format}.csv"` } });
});
/** Close a pay period: approved days become exported (locked) and the run is recorded. */
timesheets.post('/lock', async c => {
  const t = need(c, 'payroll'); const b = await c.req.json<any>();
  const d = await periodData(t, DAY.test(b.start ?? '') ? b.start : localToday(t.company.timezone));
  if (d.period.end >= d.today) throw new Error('This pay period isn’t over yet.');
  const open = d.people.reduce((n, r) => n + r.status.draft + r.status.submitted, 0);
  if (open && !b.force) throw Object.assign(new Error(`${open} day${open > 1 ? 's are' : ' is'} not approved yet. Approve or fix them first.`), { status: 409 });
  const id = nid('px');
  const totals = d.people.reduce((a, r) => ({ hours: a.hours + r.total, regular: a.regular + r.regular, ot: a.ot + r.ot, holiday: a.holiday + r.holiday, loa: a.loa + r.loa, gross: a.gross + (r.gross ?? 0) }), { hours: 0, regular: 0, ot: 0, holiday: 0, loa: 0, gross: 0 });
  await t.db.batch([
    t.db.prepare('INSERT INTO pay_exports (id,period_start,period_end,people,totals,created_by,created_at) VALUES (?,?,?,?,?,?,?)').bind(id, d.period.start, d.period.end, d.people.filter(r => r.total > 0).length, JSON.stringify(totals), t.actor, nowIso()),
    t.db.prepare(`UPDATE timesheets SET status='exported', exported_at=?, export_id=? WHERE work_date >= ? AND work_date <= ? AND status='approved'`).bind(nowIso(), id, d.period.start, d.period.end),
  ]);
  await logEvent(t.db, { kind: 'payroll', actor: t.actor, title: `Payroll exported for ${d.period.start} to ${d.period.end}`, body: `${q(totals.hours)} h · ${q(totals.ot)} h overtime · ${totals.loa} LOA days`, links: [] });
  return c.json({ id, totals });
});
timesheets.get('/exports', async c => { const t = need(c, 'payroll'); return c.json({ exports: (await t.db.prepare('SELECT * FROM pay_exports ORDER BY period_start DESC LIMIT 26').all<any>()).results.map(r => ({ ...r, totals: JSON.parse(r.totals || '{}') })) }); });
timesheets.get('/rates', async c => {
  const t = need(c, 'payroll');
  const rows = (await t.db.prepare(`SELECT p.id person_id, p.name, p.position, r.rate, COALESCE(r.employee_no,'') employee_no FROM people p LEFT JOIN pay_rates r ON r.person_id=p.id WHERE p.status<>'inactive' ORDER BY p.name`).all<any>()).results;
  return c.json({ rates: rows });
});
timesheets.put('/rates/:person', async c => {
  const t = need(c, 'payroll'); const b = await c.req.json<any>(); const pid = c.req.param('person');
  const rate = b.rate === '' || b.rate == null ? null : Number(b.rate); if (rate != null && (!Number.isFinite(rate) || rate < 0 || rate > 500)) throw new Error('Rate looks wrong.');
  await t.db.batch([t.db.prepare('DELETE FROM pay_rates WHERE person_id=?').bind(pid), t.db.prepare('INSERT INTO pay_rates (person_id,rate,employee_no,updated_at) VALUES (?,?,?,?)').bind(pid, rate, str(b.employee_no, 30), nowIso())]);
  return c.json({ ok: true });
});
timesheets.patch('/settings', async c => {
  const t = need(c, 'payroll'); const b = await c.req.json<any>(); const cur = paySettings(t);
  const next: PaySettings = {
    period: b.period === 'weekly' ? 'weekly' : b.period === 'biweekly' ? 'biweekly' : cur.period,
    anchor: DAY.test(b.anchor ?? '') ? b.anchor : cur.anchor,
    otDaily: Number(b.otDaily ?? cur.otDaily), otWeekly: Number(b.otWeekly ?? cur.otWeekly), otRate: Number(b.otRate ?? cur.otRate),
    loaRate: Number(b.loaRate ?? cur.loaRate), breakAfter: Number(b.breakAfter ?? cur.breakAfter), breakMin: Number(b.breakMin ?? cur.breakMin),
  };
  if (!(next.otDaily > 0 && next.otDaily <= 24 && next.otWeekly > 0 && next.otWeekly <= 120 && next.otRate >= 1 && next.loaRate >= 0 && next.breakMin >= 0)) throw new Error('Those numbers don’t look right.');
  const row = await c.env.DB.prepare('SELECT settings FROM companies WHERE id=?').bind(t.company.id).first<any>();
  let s: any = {}; try { s = JSON.parse(row?.settings || '{}'); } catch { /* */ }
  await c.env.DB.prepare('UPDATE companies SET settings=? WHERE id=?').bind(JSON.stringify({ ...s, pay: next }), t.company.id).run();
  return c.json({ pay: next });
});
/** Labour cost per job from approved hours × pay rates (owner/office). Feeds job profit. */
timesheets.get('/job-costs', async c => {
  const t = need(c, 'payroll'); const today = localToday(t.company.timezone);
  const from = DAY.test(c.req.query('from') ?? '') ? c.req.query('from')! : addDays(today, -30), to = DAY.test(c.req.query('to') ?? '') ? c.req.query('to')! : today;
  const rows = (await t.db.prepare(`SELECT j.id job_id, j.number, c.name customer, SUM(l.hours) hours, SUM(l.hours * COALESCE(r.rate,0)) cost, SUM(CASE WHEN r.rate IS NULL THEN l.hours ELSE 0 END) unpriced
    FROM timesheet_lines l JOIN timesheets s ON s.id=l.timesheet_id LEFT JOIN pay_rates r ON r.person_id=s.person_id JOIN jobs j ON j.id=l.job_id JOIN customers c ON c.id=j.customer_id
    WHERE s.work_date >= ? AND s.work_date <= ? GROUP BY j.id, j.number, c.name ORDER BY cost DESC`).bind(from, to).all<any>()).results;
  return c.json({ from, to, note: 'Straight-time labour at each person’s hourly rate (overtime premium not included).', jobs: rows.map(r => ({ ...r, hours: q(Number(r.hours) || 0), cost: Math.round(Number(r.cost) || 0), unpriced: q(Number(r.unpriced) || 0) })) });
});

/** For Home: days waiting on approval, and who hasn't submitted as the period closes. */
export async function timeFacts(t: Tenant) {
  if (!can(t.role, 'time.approve')) return null;
  const p = paySettings(t); const today = localToday(t.company.timezone); const per = periodOf(p, today);
  const prevPer = periodOf(p, addDays(per.start, -1));
  const [waiting, prevOpen] = await Promise.all([
    t.db.prepare(`SELECT COUNT(*) n FROM timesheets WHERE status='submitted'`).first<{ n: number }>(),
    t.db.prepare(`SELECT COUNT(*) n, COUNT(DISTINCT person_id) people FROM timesheets WHERE work_date >= ? AND work_date <= ? AND status IN ('draft','submitted')`).bind(prevPer.start, prevPer.end).first<any>(),
  ]);
  const exported = await t.db.prepare('SELECT id FROM pay_exports WHERE period_start=?').bind(prevPer.start).first<any>();
  return { period: per, daysLeft: daysBetween(today, per.end), waiting: waiting?.n ?? 0, lastPeriod: { ...prevPer, open: prevOpen?.n ?? 0, people: prevOpen?.people ?? 0, exported: !!exported } };
}

// ---------------- demo ----------------
export async function seedSampleTime(t: Tenant, env: Env) {
  const db = t.db;
  if (((await db.prepare('SELECT COUNT(*) n FROM timesheets WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) return;
  const p = paySettings(t); const today = localToday(t.company.timezone);
  const cur = periodOf(p, today), prev = periodOf(p, addDays(cur.start, -1)), prev2 = periodOf(p, addDays(prev.start, -1));
  await ensureDrafts(t, prev2.start, today, null, true);
  const now = nowIso();
  const people = (await db.prepare(`SELECT id, name FROM people WHERE status<>'inactive' ORDER BY name`).all<any>()).results;
  const st: D1PreparedStatement[] = [];
  people.forEach((pe, i) => st.push(db.prepare('INSERT INTO pay_rates (person_id,rate,employee_no,sample,updated_at) VALUES (?,?,?,1,?)').bind(pe.id, [32, 36, 29, 41, 34, 38, 30, 44][i % 8], `E${1040 + i}`, now)));
  const exportId = 'px-sample';
  st.push(db.prepare(`UPDATE timesheets SET status='exported', approved_by='Office', approved_at=?, exported_at=?, export_id=?, submitted_at=? WHERE sample=1 AND work_date >= ? AND work_date <= ?`).bind(addDays(prev2.end, 1) + 'T17:00:00Z', addDays(prev2.end, 2) + 'T17:00:00Z', exportId, prev2.end + 'T23:00:00Z', prev2.start, prev2.end));
  const inPrev2 = await db.prepare('SELECT COUNT(DISTINCT person_id) n FROM timesheets WHERE sample=1 AND work_date >= ? AND work_date <= ?').bind(prev2.start, prev2.end).first<{ n: number }>();
  if (inPrev2?.n) st.push(db.prepare(`INSERT INTO pay_exports (id,period_start,period_end,people,totals,created_by,sample,created_at) VALUES (?,?,?,?,?,?,1,?)`).bind(exportId, prev2.start, prev2.end, inPrev2.n, '{}', 'Office', addDays(prev2.end, 2) + 'T17:00:00Z'));
  st.push(db.prepare(`UPDATE timesheets SET status='approved', approved_by='Office', approved_at=?, submitted_at=? WHERE sample=1 AND work_date >= ? AND work_date <= ?`).bind(addDays(prev.end, 1) + 'T17:00:00Z', prev.end + 'T23:00:00Z', prev.start, prev.end));
  st.push(db.prepare(`UPDATE timesheets SET status='submitted', submitted_at=work_date || 'T23:30:00Z' WHERE sample=1 AND work_date >= ? AND work_date < ?`).bind(cur.start, addDays(today, -1)));
  await db.batch(st);
  // A last-period day left unapproved (so closing the period has something to catch), LOA on remote jobs, one long day.
  const sheets = (await db.prepare(`SELECT id, person_id, work_date, hours, end_at FROM timesheets WHERE sample=1 ORDER BY work_date, person_id`).all<any>()).results;
  const up: D1PreparedStatement[] = [];
  sheets.forEach((s, i) => {
    if (i % 7 === 3) up.push(db.prepare('UPDATE timesheets SET loa=1 WHERE id=?').bind(s.id));
    if (i % 23 === 5 && s.work_date >= cur.start) up.push(db.prepare(`UPDATE timesheets SET hours=?, end_at=?, notes=?, source='crew' WHERE id=?`).bind(q(s.hours + 2), new Date(Date.parse(s.end_at + ':00Z') + 2 * 3600_000).toISOString().slice(0, 16), 'Waited 2 h at the gate for the operator’s permit.', s.id));
  });
  const lastPrev = sheets.filter(s => s.work_date >= prev.start && s.work_date <= prev.end).pop();
  if (lastPrev) up.push(db.prepare(`UPDATE timesheets SET status='submitted', approved_by='', approved_at='' WHERE id=?`).bind(lastPrev.id));
  for (let i = 0; i < up.length; i += 100) await db.batch(up.slice(i, i + 100));
  // Demo company: a typical living-out allowance so LOA shows up in the export.
  if (t.settings.presentation && !(t.settings as any).pay?.loaRate) {
    const row = await env.DB.prepare('SELECT settings FROM companies WHERE id=?').bind(t.company.id).first<any>();
    let s: any = {}; try { s = JSON.parse(row?.settings || '{}'); } catch { /* */ }
    await env.DB.prepare('UPDATE companies SET settings=? WHERE id=?').bind(JSON.stringify({ ...s, pay: { ...p, loaRate: 150 } }), t.company.id).run();
  }
}
export async function clearSampleTime(db: D1Database) {
  await db.batch([
    db.prepare('DELETE FROM timesheet_lines WHERE timesheet_id IN (SELECT id FROM timesheets WHERE sample=1)'),
    db.prepare('DELETE FROM timesheets WHERE sample=1'), db.prepare('DELETE FROM pay_exports WHERE sample=1'), db.prepare('DELETE FROM pay_rates WHERE sample=1'),
  ]);
}
