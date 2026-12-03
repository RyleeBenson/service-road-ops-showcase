// "Suggest": fill a job with the best available, qualified unit and crew, and say why.
// Ranking is deterministic and every reason comes from a record (bookings, tickets, yards, Azure Maps),
// so a dispatcher can check it. The final save still goes through checkBooking.
import type { Env } from '../env';
import { checkBooking, serviceState, qualify, hoursOnDay, hoursBetween, dateOf, type Cert, type Person, type UnitType, type Conflict } from './rules';
import type { Tenant } from './tenant';

const R = 6371;
export function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const dLat = (b.lat - a.lat) * Math.PI / 180, dLon = (b.lon - a.lon) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const hm = (iso: string) => iso.slice(11, 16);
const short = (n: string) => { const [f, ...r] = n.split(' '); return `${f} ${r.map(x => x[0] + '.').join(' ')}`.trim(); };

async function driveTime(env: Env, from: { lat: number; lon: number }, to: { lat: number; lon: number }) {
  const straight = km(from, to);
  const estimate = { km: Math.round(straight * 1.3), minutes: Math.round(straight * 1.3 / 70 * 60 + 5), source: 'estimate' as const };
  if (!env.MAPS_KEY || straight < 1) return estimate;
  try {
    const u = `https://atlas.microsoft.com/route/directions/json?api-version=1.0&query=${from.lat},${from.lon}:${to.lat},${to.lon}&travelMode=truck&routeType=fastest&subscription-key=${env.MAPS_KEY}`;
    const r = await fetch(u, { signal: AbortSignal.timeout(4000), cf: { cacheTtl: 86400, cacheEverything: true } } as RequestInit);   // slow or down: use the estimate
    if (!r.ok) return estimate;
    const j = await r.json() as any;
    const s = j.routes?.[0]?.summary;
    return s ? { km: Math.round(s.lengthInMeters / 1000), minutes: Math.round(s.travelTimeInSeconds / 60), source: 'azure' as const } : estimate;
  } catch { return estimate; }
}

export interface Option {
  unit: { id: string; unit_no: string; type: string; yard: string };
  crew: { person_id: string; name: string; role: string }[];
  start_at: string; end_at: string;
  drive: { km: number; minutes: number; source: 'azure' | 'estimate'; from: string };
  reasons: string[]; conflicts: Conflict[]; score: number; shifted?: boolean;
}

/** With `replaceId` (a booking whose truck went down) it looks for one replacement unit for that booking's window,
 *  keeps the crew already on the job when they qualify on the new unit, and the save moves the booking. */
export async function suggest(env: Env, t: Tenant, jobId: string, replaceId?: string) {
  const db = t.db;
  const rep = replaceId ? await db.prepare(`SELECT b.*, u.unit_no, u.type unit_type, u.status unit_status, u.status_note FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.id=? AND b.kind='job' AND b.job_id IS NOT NULL`).bind(replaceId).first<any>() : null;
  if (replaceId && !rep) throw new Error('That booking is gone. Refresh the board.');
  if (rep) jobId = rep.job_id;
  const repCrew: { person_id: string; role: string }[] = rep ? (await db.prepare('SELECT person_id, role FROM crew WHERE booking_id=?').bind(rep.id).all<any>()).results : [];
  const job = await db.prepare('SELECT j.*, c.name customer, s.name site_name, s.lsd, s.lat, s.lon FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE j.id=?').bind(jobId).first<any>();
  if (!job) throw new Error('Job not found.');
  const start_at: string = rep ? rep.start_at : `${job.req_date}T${job.req_start}`;
  const hours: number = rep ? hoursBetween(rep.start_at, rep.end_at) : job.hours;
  const end_at: string = rep ? rep.end_at : new Date(Date.parse(start_at + ':00Z') + hours * 3600_000).toISOString().slice(0, 16);
  const day = dateOf(start_at), dayEnd = dateOf(end_at);
  const site = job.lat != null ? { lat: job.lat, lon: job.lon } : null;

  const [types, units, yards, people, certs, off, allBookings, allCrewRows, mine] = await Promise.all([
    db.prepare('SELECT * FROM unit_types').all<UnitType>().then(r => r.results),
    db.prepare(`SELECT * FROM units WHERE status='active'`).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM yards').all<any>().then(r => r.results),
    db.prepare(`SELECT * FROM people WHERE status='active'`).all<Person & { position: string }>().then(r => r.results),
    db.prepare('SELECT person_id,name,expires FROM certifications').all<Cert>().then(r => r.results),
    db.prepare('SELECT * FROM time_off WHERE start_date<=? AND end_date>=?').bind(dayEnd, day).all<any>().then(r => r.results),
    db.prepare(`SELECT b.*, j.number, s.lat, s.lon, s.name site_name, c.name customer FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN sites s ON s.id=j.site_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.start_at < ? AND b.end_at > ?`).bind(dayEnd + 'T23:59', day + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT cr.*, b.start_at, b.end_at, b.unit_id FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.start_at < ? AND b.end_at > ?`).bind(dayEnd + 'T23:59', day + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT u.type, COUNT(*) n FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.job_id=? GROUP BY 1`).bind(jobId).all<any>().then(r => r.results),
  ]);
  // Replacing: the booking being moved does not count against the unit or its crew.
  const bookings = rep ? allBookings.filter(b => b.id !== rep.id) : allBookings;
  const crewRows = rep ? allCrewRows.filter(c => c.booking_id !== rep.id) : allCrewRows;
  const needs: { type: string; qty: number }[] = JSON.parse(job.needs || '[]');
  const open = rep ? [{ type: rep.unit_type as string, qty: 1, left: 1 }] : needs.map(n => ({ ...n, left: n.qty - (mine.find(m => m.type === n.type)?.n ?? 0) })).filter(n => n.left > 0);
  const yardById = new Map(yards.map(y => [y.id, y]));
  const busy = (unitId: string) => bookings.filter(b => b.unit_id === unitId && b.start_at < end_at && b.end_at > start_at);
  const personBusy = (pid: string, s0 = start_at, e0 = end_at) => crewRows.filter(c => c.person_id === pid && c.start_at < e0 && c.end_at > s0);
  const personHours = (pid: string) => crewRows.filter(c => c.person_id === pid).reduce((n, c) => n + hoursOnDay(c.start_at, c.end_at, day), 0);
  const taken = new Set<string>(), takenPeople = new Set<string>();

  const slots: { type: string; label: string; options: Option[]; none?: string }[] = [];
  for (const need of open) {
    const type = types.find(x => x.code === need.type);
    for (let q = 0; q < need.left; q++) {
      const label = type?.label ?? need.type;
      const usable = units.filter(u => u.type === need.type && !taken.has(u.id)
        && !serviceState(u, dayEnd).blocked && !(u.cvip_expiry && u.cvip_expiry < dayEnd) && !(u.reg_expiry && u.reg_expiry < dayEnd));
      const cands = usable.filter(u => busy(u.id).length === 0).map(u => ({ u, s: start_at, e: end_at }));
      // Busy at the requested time but free later the same day: offer a shifted start, so a close truck can beat a far one.
      const lastStart = `${day}T${String(Math.max(0, t.settings.dayEnd - hours)).padStart(2, '0')}:00`;
      for (const u of usable.filter(u => busy(u.id).length > 0)) {
        let s0 = start_at;
        for (let i = 0; i < 6; i++) {
          const e0 = new Date(Date.parse(s0 + ':00Z') + hours * 3600_000).toISOString().slice(0, 16);
          const hit = bookings.filter(b => b.unit_id === u.id && b.start_at < e0 && b.end_at > s0);
          if (!hit.length) { if (s0 <= lastStart) cands.push({ u, s: s0, e: e0 }); break; }
          s0 = hit.map(b => b.end_at).sort().at(-1)!;
          const m = Number(s0.slice(14, 16)); if (m % 30) s0 = new Date(Date.parse(s0 + ':00Z') + (30 - m % 30) * 60_000).toISOString().slice(0, 16);
        }
      }
      const skipped = units.filter(u => u.type === need.type && !cands.some(c => c.u.id === u.id));
      // Where does each candidate start from: the site of its previous job that day, else its yard.
      const pre = cands.map(({ u, s: cs, e: ce }) => {
        const prev = bookings.filter(b => b.unit_id === u.id && b.end_at <= cs && b.start_at.startsWith(day) && b.lat != null).sort((a, b) => b.end_at.localeCompare(a.end_at))[0];
        const yard = yardById.get(u.yard_id);
        const from = prev ? { lat: prev.lat, lon: prev.lon, label: `${prev.number} (${prev.customer}), done ${hm(prev.end_at)}` } : yard?.lat != null ? { lat: yard.lat, lon: yard.lon, label: yard.name } : null;
        const shiftH = (Date.parse(cs + ':00Z') - Date.parse(start_at + ':00Z')) / 3600_000;
        return { u, prev, from, cs, ce, shiftH, straight: (from && site ? km(from, site) : 9999) + shiftH * 45 };
      }).sort((a, b) => a.straight - b.straight).slice(0, 4);

      const options: Option[] = [];
      for (const c of pre) {
        const reasons: string[] = [];
        const drive = c.from && site ? { ...(await driveTime(env, c.from, site)), from: c.from.label } : { km: 0, minutes: 0, source: 'estimate' as const, from: c.from?.label ?? 'unknown' };
        if (c.shiftH > 0) reasons.push(`Starts ${hm(c.cs)} instead of ${hm(start_at)} (${+c.shiftH.toFixed(1)} h later): busy until then. Check the customer can take a later start.`);
        else reasons.push(c.prev ? `Free from ${hm(c.prev.end_at)}: finishes ${c.prev.number} at ${c.prev.customer} first` : `Free all of ${hm(start_at)}–${hm(end_at)}, nothing else booked`);
        if (site && c.from) reasons.push(`${drive.km} km, about ${drive.minutes} min from ${drive.from}${drive.source === 'azure' ? ' (Azure Maps truck route)' : ' (straight-line estimate)'}`);
        else if (!site) reasons.push('Job has no site coordinates, so drive time was not compared');
        if (c.u.service_due_date) reasons.push(`Next service ${c.u.service_due_date}`);

        // Crew: qualified, free, not off, under the hours limit. Prefer the unit's own yard, then fewest hours today.
        const crew: Option['crew'] = [];
        const roles: string[] = !type?.powered ? [] : repCrew.length ? repCrew.map(x => x.role).sort((a, b) => (a === 'operator' ? 0 : 1) - (b === 'operator' ? 0 : 1)) : ['operator', ...Array(Math.max(0, (job.crew_size || type.crew_size || 1) - 1)).fill('swamper')];
        const onJob = (pid: string, role: string) => repCrew.some(x => x.person_id === pid && x.role === role);
        for (const role of roles) {
          const ranked = people.filter(p => !takenPeople.has(p.id) && !crew.some(x => x.person_id === p.id) && !off.some(o => o.person_id === p.id) && personBusy(p.id, c.cs, c.ce).length === 0)
            .map(p => ({ p, q: qualify(p, certs, type, role, dayEnd, t.settings.expiryWarnDays), h: personHours(p.id) }))
            .filter(x => x.q.ok && x.h + hours <= t.settings.maxHours)
            .sort((a, b) => (onJob(a.p.id, role) ? 0 : 1) - (onJob(b.p.id, role) ? 0 : 1) || (a.p.yard_id === c.u.yard_id ? 0 : 1) - (b.p.yard_id === c.u.yard_id ? 0 : 1)
              || (role === 'swamper' ? (a.p.licence_class ?? 9) - (b.p.licence_class ?? 9) : 0) * -1
              || a.q.warns.length - b.q.warns.length || a.h - b.h);
          const best = ranked[0];
          if (!best) { reasons.push(`No qualified ${role} is free for this window`); continue; }
          crew.push({ person_id: best.p.id, name: best.p.name, role });
          const tix: string[] = JSON.parse(type?.tickets || '[]');
          const lic = role === 'operator' && type?.powered ? `Class ${best.p.licence_class}${best.p.air_brake ? ' + air brake' : ''}, ` : '';
          reasons.push(`${short(best.p.name)} (${role}): ${lic}${tix.length ? tix.join(', ') + ' valid' : 'no tickets required'}; ${onJob(best.p.id, role) ? 'already on this job; ' : ''}${best.h ? `${+best.h.toFixed(1)} h ${onJob(best.p.id, role) ? 'on other jobs' : 'already booked'} today` : 'nothing else today'}${best.p.yard_id === c.u.yard_id ? ', same yard' : `, from ${yardById.get(best.p.yard_id ?? '')?.name ?? 'another yard'}`}`);
          for (const w of best.q.warns) reasons.push(`Watch: ${short(best.p.name)} ${w}`);
        }
        const conflicts = await checkBooking(db, t.settings, { booking_id: rep?.id, unit_id: c.u.id, job_id: jobId, start_at: c.cs, end_at: c.ce, crew: crew.map(x => ({ person_id: x.person_id, role: x.role })) });
        const score = drive.minutes + c.shiftH * 45 + conflicts.filter(x => x.level === 'warn').length * 15 + (crew.length < roles.length ? 120 : 0) + (conflicts.some(x => x.level === 'block') ? 1000 : 0);
        options.push({ unit: { id: c.u.id, unit_no: c.u.unit_no, type: c.u.type, yard: yardById.get(c.u.yard_id)?.name ?? '' }, crew, start_at: c.cs, end_at: c.ce, drive, reasons, conflicts, score, shifted: c.shiftH > 0 });
      }
      options.sort((a, b) => a.score - b.score);
      const top = options[0];
      if (top) { taken.add(top.unit.id); for (const p of top.crew) takenPeople.add(p.person_id); }
      const why = skipped.map(u => u.status !== 'active' ? `${u.unit_no} ${u.status.replace(/_/g, ' ')}` : serviceState(u, dayEnd).blocked ? `${u.unit_no} service due` : busy(u.id).length ? `${u.unit_no} booked` : `${u.unit_no} unavailable`);
      slots.push({ type: need.type, label, options, none: options.length ? undefined : `No ${label.toLowerCase()} is free ${hm(start_at)}–${hm(end_at)}${why.length ? ` (${why.join(', ')})` : ''}.` });
    }
  }
  // Non-active units are excluded up front; mention them so "none free" makes sense.
  return { job: { id: job.id, number: job.number, title: job.title, customer: job.customer, site: job.site_name, lsd: job.lsd, start_at, end_at }, slots, filled: open.length === 0,
    replacing: rep ? { booking_id: rep.id as string, unit_id: rep.unit_id as string, unit_no: rep.unit_no as string, status: rep.unit_status as string, reason: (rep.status_note || '') as string } : null };
}
