// The booking rules: one place that decides whether a unit and crew can take a block of time.
// Every check returns a reason a dispatcher can read. 'block' stops the save; 'warn' is shown but allowed.
import type { CompanySettings } from './tenant';

export interface Conflict { level: 'block' | 'warn'; code: string; msg: string; person_id?: string; unit_id?: string }
export interface CrewIn { person_id: string; role: string }
export interface BookingIn { booking_id?: string; unit_id: string; job_id?: string | null; kind?: string; start_at: string; end_at: string; crew?: CrewIn[] }

export interface UnitType { code: string; label: string; licence_class: number; air_brake: number; tickets: string; crew_size: number; powered: number }
export interface Person { id: string; name: string; licence_class: number | null; air_brake: number; licence_expiry: string | null; status: string; yard_id: string | null }
export interface Cert { person_id: string; name: string; expires: string | null }

// Alberta licence classes: which classes each one lets you drive.
const COVERS: Record<number, number[]> = { 1: [1, 2, 3, 4, 5, 6], 2: [2, 4, 5], 3: [3, 5], 4: [4, 5], 5: [5], 6: [6], 7: [] };
export const licenceCovers = (held: number | null, needed: number) => held != null && (COVERS[held] ?? []).includes(needed);

export const dateOf = (iso: string) => iso.slice(0, 10);
export const hoursBetween = (a: string, b: string) => (Date.parse(b + ':00Z') - Date.parse(a + ':00Z')) / 3600_000;
export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
const hm = (iso: string) => iso.slice(11, 16);
const daysUntil = (from: string, to: string) => Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400_000);
/** Hours of [a,b) that fall on calendar day d. */
export function hoursOnDay(a: string, b: string, d: string) {
  const s = Math.max(Date.parse(a + ':00Z'), Date.parse(d + 'T00:00:00Z'));
  const e = Math.min(Date.parse(b + ':00Z'), Date.parse(addDays(d, 1) + 'T00:00:00Z'));
  return Math.max(0, (e - s) / 3600_000);
}

/** Can this person run (operator) or ride on (swamper) a unit of this type on this date? */
export function qualify(p: Person, certs: Cert[], t: UnitType | undefined, role: string, onDate: string, warnDays: number) {
  const blocks: string[] = [], warns: string[] = [];
  if (p.status !== 'active') blocks.push(p.status === 'leave' ? 'on leave' : 'inactive');
  if (!t) return { ok: blocks.length === 0, blocks, warns };
  if (role === 'operator' && t.powered) {
    if (!licenceCovers(p.licence_class, t.licence_class)) blocks.push(p.licence_class ? `Class ${p.licence_class} licence; ${t.label} needs Class ${t.licence_class}` : `no licence on file; ${t.label} needs Class ${t.licence_class}`);
    if (t.air_brake && !p.air_brake) blocks.push('no air brake (Q) endorsement');
    if (p.licence_expiry && p.licence_expiry < onDate) blocks.push(`licence expired ${p.licence_expiry}`);
  }
  const needed: string[] = JSON.parse(t.tickets || '[]');
  const mine = certs.filter(c => c.person_id === p.id);
  for (const n of needed) {
    const c = mine.filter(x => x.name.toLowerCase() === n.toLowerCase()).sort((a, b) => (b.expires ?? '9999').localeCompare(a.expires ?? '9999'))[0];
    if (!c) blocks.push(`no ${n} ticket`);
    else if (c.expires && c.expires < onDate) blocks.push(`${n} expired ${c.expires}`);
    else if (c.expires && daysUntil(onDate, c.expires) <= warnDays) warns.push(`${n} expires ${c.expires}`);
  }
  return { ok: blocks.length === 0, blocks, warns };
}

/** Is a unit due for service on a date? By date, by km since last service, or by engine hours. */
export function serviceState(u: any, onDate: string): { blocked: string | null; warn: string | null } {
  if (u.service_due_date && u.service_due_date <= onDate) return { blocked: `past its service date (${u.service_due_date})`, warn: null };
  if (u.service_interval_km && u.odometer_km != null && u.last_service_km != null) {
    const left = u.last_service_km + u.service_interval_km - u.odometer_km;
    if (left <= 0) return { blocked: `${(-left).toLocaleString('en-CA')} km over its ${u.service_interval_km.toLocaleString('en-CA')} km service`, warn: null };
    if (left <= u.service_interval_km * 0.05) return { blocked: null, warn: `${left.toLocaleString('en-CA')} km to its next service` };
  }
  if (u.service_interval_hours && u.engine_hours != null && u.last_service_hours != null) {
    const left = u.last_service_hours + u.service_interval_hours - u.engine_hours;
    if (left <= 0) return { blocked: `${-left} engine hours over its ${u.service_interval_hours} h service`, warn: null };
    if (left <= u.service_interval_hours * 0.06) return { blocked: null, warn: `${left} engine hours to its next service` };
  }
  if (u.service_due_date && daysUntil(onDate, u.service_due_date) <= 3) return { blocked: null, warn: `service due ${u.service_due_date}` };
  return { blocked: null, warn: null };
}

const MAINT_LABEL: Record<string, string> = { maintenance: 'in the shop', reserved: 'reserved' };

export async function checkBooking(db: D1Database, s: CompanySettings, b: BookingIn): Promise<Conflict[]> {
  const out: Conflict[] = [];
  const kind = b.kind ?? 'job';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.start_at) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.end_at)) return [{ level: 'block', code: 'time', msg: 'Start and end times are missing.' }];
  if (b.end_at <= b.start_at) return [{ level: 'block', code: 'time', msg: 'The end is before the start.' }];
  if (hoursBetween(b.start_at, b.end_at) > 24 * 14) return [{ level: 'block', code: 'time', msg: 'A single booking can be at most two weeks.' }];
  const day = dateOf(b.start_at), lastDay = dateOf(b.end_at);
  const self = b.booking_id ?? '';

  const unit = await db.prepare('SELECT * FROM units WHERE id=?').bind(b.unit_id).first<any>();
  if (!unit) return [{ level: 'block', code: 'unit', msg: 'That unit no longer exists.' }];
  const type = await db.prepare('SELECT * FROM unit_types WHERE code=?').bind(unit.type).first<UnitType>() ?? undefined;
  const U = `Unit ${unit.unit_no}`;

  if (kind !== 'maintenance') {
    if (unit.status === 'in_shop') out.push({ level: 'block', code: 'status', unit_id: unit.id, msg: `${U} is in the shop${unit.status_note ? `: ${unit.status_note}` : ''}.` });
    if (unit.status === 'out_of_service') out.push({ level: 'block', code: 'status', unit_id: unit.id, msg: `${U} is out of service${unit.status_note ? `: ${unit.status_note}` : ''}.` });
    if (unit.status === 'retired') out.push({ level: 'block', code: 'status', unit_id: unit.id, msg: `${U} is retired.` });
    const sv = serviceState(unit, lastDay);
    if (sv.blocked) out.push({ level: 'block', code: 'service', unit_id: unit.id, msg: `${U} is ${sv.blocked}. Book it into the shop or mark it serviced.` });
    else if (sv.warn) out.push({ level: 'warn', code: 'service', unit_id: unit.id, msg: `${U}: ${sv.warn}.` });
    if (unit.cvip_expiry && unit.cvip_expiry < lastDay) out.push({ level: 'block', code: 'cvip', unit_id: unit.id, msg: `${U}'s CVIP inspection expired ${unit.cvip_expiry}.` });
    else if (unit.cvip_expiry && daysUntil(lastDay, unit.cvip_expiry) <= s.expiryWarnDays) out.push({ level: 'warn', code: 'cvip', unit_id: unit.id, msg: `${U}'s CVIP expires ${unit.cvip_expiry}.` });
    if (unit.reg_expiry && unit.reg_expiry < lastDay) out.push({ level: 'block', code: 'reg', unit_id: unit.id, msg: `${U}'s registration expired ${unit.reg_expiry}.` });
  }

  const clash = (await db.prepare(
    `SELECT b.*, j.number, j.title, c.name customer FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id
     WHERE b.unit_id=? AND b.id<>? AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`,
  ).bind(unit.id, self, b.end_at, b.start_at).all<any>()).results;
  for (const x of clash) {
    const when = dateOf(x.start_at) === day ? `${hm(x.start_at)}–${hm(x.end_at)}` : `${x.start_at.replace('T', ' ')} → ${x.end_at.replace('T', ' ')}`;
    out.push({ level: 'block', code: 'unit-overlap', unit_id: unit.id, msg: x.kind === 'job' ? `${U} is already booked ${when} on ${x.number} (${x.customer}).` : `${U} is ${MAINT_LABEL[x.kind] ?? x.kind} ${when}${x.note ? `: ${x.note}` : ''}.` });
  }

  if (kind !== 'job') return out;

  let job: any = null;
  if (b.job_id) {
    job = await db.prepare('SELECT * FROM jobs WHERE id=?').bind(b.job_id).first<any>();
    if (!job) out.push({ level: 'block', code: 'job', msg: 'That job no longer exists.' });
    else {
      const needs: { type: string; qty: number }[] = JSON.parse(job.needs || '[]');
      if (needs.length && !needs.some(n => n.type === unit.type)) {
        const want = needs.map(n => n.type).join(', ');
        out.push({ level: 'warn', code: 'type', unit_id: unit.id, msg: `${job.number} asked for ${want}; ${U} is a ${type?.label ?? unit.type}.` });
      }
      if (['cancelled', 'invoiced'].includes(job.status)) out.push({ level: 'block', code: 'job', msg: `${job.number} is ${job.status}.` });
    }
  }

  const crew = b.crew ?? [];
  if (type?.powered && !crew.some(c => c.role === 'operator')) out.push({ level: 'warn', code: 'no-operator', msg: `No operator on ${U} yet.` });
  const wantCrew = job?.crew_size ?? type?.crew_size ?? 1;
  if (type?.powered && crew.length && crew.length < wantCrew) out.push({ level: 'warn', code: 'crew-size', msg: `${job ? job.number + ' asks' : 'This unit needs'} for ${wantCrew} on the crew; ${crew.length} assigned.` });
  if (!crew.length) return out;

  const ids = crew.map(c => c.person_id);
  const qs = ids.map(() => '?').join(',');
  const people = (await db.prepare(`SELECT * FROM people WHERE id IN (${qs})`).bind(...ids).all<Person>()).results;
  const certs = (await db.prepare(`SELECT person_id,name,expires FROM certifications WHERE person_id IN (${qs})`).bind(...ids).all<Cert>()).results;
  const off = (await db.prepare(`SELECT * FROM time_off WHERE person_id IN (${qs}) AND start_date <= ? AND end_date >= ?`).bind(...ids, lastDay, day).all<any>()).results;
  const theirs = (await db.prepare(
    `SELECT cr.person_id, b.id, b.start_at, b.end_at, u.unit_no, j.number FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id
     WHERE cr.person_id IN (${qs}) AND b.id<>? AND b.start_at < ? AND b.end_at > ?`,
  ).bind(...ids, self, addDays(lastDay, 1) + 'T00:00', day + 'T00:00').all<any>()).results;

  for (const cm of crew) {
    const p = people.find(x => x.id === cm.person_id);
    if (!p) { out.push({ level: 'block', code: 'person', msg: 'A crew member no longer exists.' }); continue; }
    const first = p.name.split(' ')[0];
    const q = qualify(p, certs, type, cm.role, lastDay, s.expiryWarnDays);
    for (const m of q.blocks) out.push({ level: 'block', code: 'qualification', person_id: p.id, msg: `${p.name}: ${m}.` });
    for (const m of q.warns) out.push({ level: 'warn', code: 'expiring', person_id: p.id, msg: `${p.name}: ${m}.` });
    for (const o of off.filter(o => o.person_id === p.id)) out.push({ level: 'block', code: 'time-off', person_id: p.id, msg: `${p.name} is off ${o.start_date === o.end_date ? o.start_date : `${o.start_date} to ${o.end_date}`}${o.reason ? ` (${o.reason})` : ''}.` });
    const mine = theirs.filter(x => x.person_id === p.id);
    for (const x of mine.filter(x => x.start_at < b.end_at && x.end_at > b.start_at)) out.push({ level: 'block', code: 'person-overlap', person_id: p.id, msg: `${first} is already on Unit ${x.unit_no} ${hm(x.start_at)}–${hm(x.end_at)}${x.number ? ` (${x.number})` : ''}.` });
    // Hours in the day (fatigue). Counts every booking that touches the same calendar day.
    let d = day;
    while (d <= lastDay) {
      const total = hoursOnDay(b.start_at, b.end_at, d) + mine.reduce((n, x) => n + hoursOnDay(x.start_at, x.end_at, d), 0);
      if (total > s.maxHours) out.push({ level: 'block', code: 'hours', person_id: p.id, msg: `${p.name} would work ${+total.toFixed(1)} h on ${d}; the limit is ${s.maxHours} h.` });
      else if (total > s.warnHours) out.push({ level: 'warn', code: 'hours', person_id: p.id, msg: `${p.name} would work ${+total.toFixed(1)} h on ${d}.` });
      d = addDays(d, 1);
    }
  }
  return out;
}
