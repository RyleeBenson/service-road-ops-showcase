// Peek: a compact "listing card" for any person, truck, job or customer, shown when you hover or tap a link
// anywhere in the app. Scoped by role like everything else: customers can't peek, field staff only see
// trucks and jobs, and contact details stay internal.
import { Hono } from 'hono';
import type { Env, User } from '../env';
import type { Tenant } from './tenant';
import { localToday } from './sample';
import { addDays, serviceState, qualify, type UnitType } from './rules';
import { timeline, type Entity } from './timeline';
import { lastActivity } from './routes';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const peek = new Hono<Ctx>();

// One vocabulary for logbook categories, used by peek cards and the full timelines.
export const CATEGORY: Record<string, string> = {
  booked: 'Work', unbooked: 'Work', created: 'Work', request: 'Work', status: 'Status',
  maintenance: 'Maintenance & inspections', cert: 'Tickets & training', 'time-off': 'Time off',
  spend: 'Card spend', email: 'Email', sales: 'Sales', note: 'Notes', sheet: 'Crew sheets', ticket: 'Field tickets', import: 'Records', edit: 'Records',
};
const ALLOWED: Record<string, string[]> = {
  person: ['owner', 'dispatcher', 'office', 'sales'], unit: ['owner', 'dispatcher', 'office', 'sales', 'field'],
  job: ['owner', 'dispatcher', 'office', 'sales', 'field'], customer: ['owner', 'dispatcher', 'office', 'sales'],
};
const hm = (iso: string) => iso.slice(11, 16);

async function logbook(t: Tenant, entity: Entity, id: string) {
  const ev = await timeline(t.db, entity, id, 400);
  const counts: Record<string, number> = {};
  for (const e of ev) { const k = CATEGORY[e.kind] ?? 'Other'; counts[k] = (counts[k] ?? 0) + 1; }
  return { total: ev.length, categories: Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n })), latest: ev.slice(0, 6).map(e => ({ at: e.at, kind: e.kind, category: CATEGORY[e.kind] ?? 'Other', title: e.title })) };
}

peek.get('/:entity/:id', async c => {
  const t = c.get('tenant'); const db = t.db; const today = localToday(t.company.timezone);
  const entity = c.req.param('entity'), id = decodeURIComponent(c.req.param('id'));
  if (!ALLOWED[entity]?.includes(t.role)) return c.json({ error: 'Not available for your role.' }, 403);
  const nowIso = new Intl.DateTimeFormat('sv-SE', { timeZone: t.company.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date()).replace(' ', 'T');

  if (entity === 'person') {
    const p = await db.prepare('SELECT p.*, y.name yard FROM people p LEFT JOIN yards y ON y.id=p.yard_id WHERE p.id=?').bind(id).first<any>();
    if (!p) return c.json({ error: 'Not found' }, 404);
    const [certs, off, next, hrs, types, spend] = await Promise.all([
      db.prepare('SELECT name, expires FROM certifications WHERE person_id=?').bind(id).all<any>().then(r => r.results),
      db.prepare('SELECT * FROM time_off WHERE person_id=? AND end_date>=? ORDER BY start_date LIMIT 1').bind(id, today).first<any>(),
      db.prepare(`SELECT b.start_at, b.end_at, u.unit_no, u.id unit_id, j.number, j.id job_id, c.name customer, s.lsd FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE cr.person_id=? AND b.end_at > ? ORDER BY b.start_at LIMIT 2`).bind(id, nowIso).all<any>().then(r => r.results),
      db.prepare(`SELECT b.start_at, b.end_at FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE cr.person_id=? AND b.start_at >= ? AND b.start_at < ?`).bind(id, addDays(today, -7) + 'T00:00', addDays(today, 1) + 'T00:00').all<any>().then(r => r.results),
      db.prepare('SELECT * FROM unit_types WHERE powered=1 ORDER BY sort').all<UnitType>().then(r => r.results),
      ['owner', 'office'].includes(t.role) ? db.prepare(`SELECT COALESCE(SUM(amount),0) total, SUM(CASE WHEN flags<>'[]' AND review='open' THEN 1 ELSE 0 END) flagged FROM card_transactions WHERE person_id=? AND posted_at>=?`).bind(id, addDays(today, -30) + 'T00:00').first<any>().catch(() => null) : null,
    ]);
    const act = (await lastActivity(t)).get(id) ?? {};
    const fmtW = (w: any) => w ? `${w.start.slice(0, 10) === today ? 'today' : new Date(w.start + ':00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })} ${w.start.slice(11)}–${w.end.slice(11)} on ${w.unit}` : 'no shifts on record';
    const expired = certs.filter(x => x.expires && x.expires < today), soon = certs.filter(x => x.expires && x.expires >= today && x.expires <= addDays(today, t.settings.expiryWarnDays));
    const onNow = next.find(b => b.start_at <= nowIso);
    const hours7 = Math.round(hrs.reduce((n, b) => n + (Date.parse(b.end_at + ':00Z') - Date.parse(b.start_at + ':00Z')) / 3600_000, 0));
    const canRun = types.filter(ty => qualify(p, certs.map(x => ({ ...x, person_id: id })), ty, 'operator', today, 30).ok).map(ty => ty.label);
    return c.json({ entity, id, link: `/people/${id}`, avatar: p.name.split(' ').map((x: string) => x[0]).slice(0, 2).join(''), title: p.name, subtitle: [p.position, p.yard?.replace(/ yard$/, '')].filter(Boolean).join(' · '),
      status: off && off.start_date <= today ? { label: `Off · ${off.reason || 'time off'}`, tone: 'blue' } : onNow ? { label: `On ${onNow.unit_no} now`, tone: 'green' } : p.status === 'active' ? { label: 'Available', tone: '' } : { label: p.status, tone: '' },
      contact: { phone: p.phone || null, email: p.email || null },
      facts: [
        ['Licence', p.licence_class ? `Class ${p.licence_class}${p.air_brake ? ' + air brake' : ''}` : 'None on file'],
        ['Can run', canRun.length ? canRun.join(', ') : 'Nothing until tickets are current'],
        ['Tickets', `${certs.length} on file${expired.length ? ` · ${expired.length} expired` : ''}${soon.length ? ` · ${soon.length} expiring` : ''}`],
        ['Last worked', act.working_now ? `working now on ${act.working_now.unit} until ${act.working_now.until.slice(11)}` : fmtW(act.last_worked)],
        ...(act.last_activity ? [['Last activity', `${act.last_activity.what} · ${act.last_activity.at.replace('T', ' ')}`]] : []),
        ['Hours, last 7 days', `${hours7} h`],
        ...(spend ? [['Card spend, 30 days', `$${Math.round(spend.total).toLocaleString('en-CA')}${spend.flagged ? ` · ${spend.flagged} to review` : ''}`]] : []),
      ],
      alerts: [...expired.map(x => `${x.name} expired ${x.expires}`), ...soon.map(x => `${x.name} expires ${x.expires}`)],
      next: next.map(b => ({ when: `${b.start_at.slice(0, 10) === today ? 'Today' : b.start_at.slice(5, 10)} ${hm(b.start_at)}–${hm(b.end_at)}`, what: `${b.unit_no}${b.number ? ` · ${b.number} ${b.customer}` : ''}`, link: b.job_id ? `/jobs/${b.job_id}` : `/fleet/${b.unit_id}` })),
      logbook: await logbook(t, 'person', id) });
  }

  if (entity === 'unit') {
    const u = await db.prepare('SELECT u.*, y.name yard, ut.label type_label FROM units u LEFT JOIN yards y ON y.id=u.yard_id LEFT JOIN unit_types ut ON ut.code=u.type WHERE u.id=? OR u.unit_no=?').bind(id, id).first<any>();
    if (!u) return c.json({ error: 'Not found' }, 404);
    const gps = await db.prepare('SELECT * FROM unit_positions WHERE unit_id=?').bind(u.id).first<any>().catch(() => null);
    const [next, util, insp, fuel] = await Promise.all([
      db.prepare(`SELECT b.kind, b.start_at, b.end_at, b.note, j.number, j.id job_id, c.name customer FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.unit_id=? AND b.end_at > ? ORDER BY b.start_at LIMIT 2`).bind(u.id, nowIso).all<any>().then(r => r.results),
      db.prepare(`SELECT start_at, end_at FROM bookings WHERE unit_id=? AND kind='job' AND start_at >= ? AND start_at < ?`).bind(u.id, addDays(today, -30) + 'T00:00', today + 'T00:00').all<any>().then(r => r.results),
      db.prepare('SELECT at, passed, author FROM inspections WHERE unit_id=? ORDER BY at DESC LIMIT 1').bind(u.id).first<any>().catch(() => null),
      ['owner', 'office'].includes(t.role) ? db.prepare(`SELECT COALESCE(SUM(amount),0) total, COALESCE(SUM(litres),0) litres FROM card_transactions WHERE unit_id=? AND category='fuel' AND posted_at>=?`).bind(u.id, addDays(today, -30) + 'T00:00').first<any>().catch(() => null) : null,
    ]);
    const sv = serviceState(u, today);
    const hours = util.reduce((n, b) => n + Math.min(14, (Date.parse(b.end_at + ':00Z') - Date.parse(b.start_at + ':00Z')) / 3600_000), 0);
    const onNow = next.find(b => b.start_at <= nowIso);
    const status = u.status === 'in_shop' ? { label: 'In shop', tone: 'amber' } : u.status === 'out_of_service' ? { label: 'Out of service', tone: 'red' } : sv.blocked ? { label: 'Service due', tone: 'amber' } : onNow ? { label: onNow.kind === 'job' ? `Working · ${onNow.number}` : 'In shop', tone: onNow.kind === 'job' ? 'green' : 'amber' } : { label: 'Available', tone: '' };
    return c.json({ entity, id: u.id, link: `/fleet/${u.id}`, avatar: u.unit_no, title: u.unit_no, subtitle: [u.type_label, [u.year, u.make, u.model].filter(Boolean).join(' '), u.yard?.replace(/ yard$/, '')].filter(Boolean).join(' · '), status, contact: null,
      facts: [
        ...(gps ? [['Location', `${gps.status}${gps.speed_kmh ? ` · ${Math.round(gps.speed_kmh)} km/h` : ''} · ${gps.place}`], ['Last seen', `${Math.max(0, Math.round((Date.now() - Date.parse(gps.at)) / 60000))} min ago (${gps.source === 'demo' ? 'demo GPS feed' : gps.source})`]] : []),
        ['Service', sv.blocked ?? sv.warn ?? (u.service_due_date ? `next ${u.service_due_date}` : 'not scheduled')],
        ['CVIP', u.cvip_expiry ?? '—'], ['Odometer', u.odometer_km ? `${u.odometer_km.toLocaleString('en-CA')} km` : '—'], ['Engine hours', u.engine_hours ?? '—'],
        ['Utilization, 30 days', `${Math.round(hours / (30 * 10) * 100)}% · ${Math.round(hours)} h`],
        ...(insp ? [['Last inspection', `${insp.passed ? 'Passed' : 'Defects'} · ${String(insp.at).slice(0, 10)} · ${insp.author}`]] : []),
        ...(fuel && fuel.total ? [['Fuel, 30 days', `$${Math.round(fuel.total).toLocaleString('en-CA')} · ${Math.round(fuel.litres)} L`]] : []),
      ],
      alerts: [u.status_note, sv.blocked ? `Service: ${sv.blocked}` : null].filter(Boolean),
      next: next.map(b => ({ when: `${b.start_at.slice(0, 10) === today ? 'Today' : b.start_at.slice(5, 10)} ${hm(b.start_at)}–${hm(b.end_at)}`, what: b.kind === 'job' ? `${b.number} · ${b.customer}` : `Shop: ${b.note}`, link: b.job_id ? `/jobs/${b.job_id}` : null })),
      logbook: await logbook(t, 'unit', u.id) });
  }

  if (entity === 'job') {
    const j = await db.prepare(`SELECT j.*, c.name customer, s.name site_name, s.lsd, s.lat, s.lon, ct.name contact_name, ct.phone contact_phone, ct.email contact_email FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id LEFT JOIN contacts ct ON ct.id=j.contact_id WHERE j.id=? OR j.number=?`).bind(id, id).first<any>();
    if (!j) return c.json({ error: 'Not found' }, 404);
    if (t.role === 'field') { const mine = await db.prepare('SELECT 1 FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.job_id=? AND cr.person_id=?').bind(j.id, t.personId).first(); if (!mine) return c.json({ error: 'Only jobs you are on.' }, 403); }
    const bks = (await db.prepare(`SELECT b.start_at, b.end_at, u.unit_no, (SELECT GROUP_CONCAT(p.name, ', ') FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=b.id) crew FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.job_id=? ORDER BY b.start_at`).bind(j.id).all<any>()).results;
    const needs: { type: string; qty: number }[] = JSON.parse(j.needs || '[]');
    const S: Record<string, string> = { requested: 'amber', scheduled: 'blue', dispatched: 'blue', on_site: 'green', complete: 'green' };
    return c.json({ entity, id: j.id, link: `/jobs/${j.id}`, image: j.lat != null ? `/api/sat?lat=${j.lat}&lon=${j.lon}&z=15` : null, title: `${j.number} · ${j.customer}`, subtitle: j.title,
      status: { label: j.status.replace('_', ' '), tone: S[j.status] ?? '' }, contact: t.role === 'field' || t.role === 'sales' ? (j.contact_phone ? { phone: j.contact_phone, email: null, name: j.contact_name } : null) : { phone: j.contact_phone || null, email: j.contact_email || null, name: j.contact_name },
      facts: [['When', `${j.req_date === today ? 'Today' : j.req_date} ${j.req_start}, ${j.hours} h`], ['Site', [j.lsd, j.site_name].filter(Boolean).join(' · ') || '—'], ['Needs', `${needs.map(n => `${n.qty}× ${n.type}`).join(', ')} · ${j.crew_size} per unit`], ...(j.po ? [['PO', j.po]] : [])],
      alerts: [j.priority === 'urgent' ? 'Urgent' : null, bks.length < needs.reduce((n, x) => n + x.qty, 0) ? `${needs.reduce((n, x) => n + x.qty, 0) - bks.length} unit(s) not booked yet` : null].filter(Boolean),
      next: bks.map(b => ({ when: `${hm(b.start_at)}–${hm(b.end_at)}`, what: `${b.unit_no}${b.crew ? ` · ${b.crew}` : ' · no crew yet'}`, link: null })),
      logbook: await logbook(t, 'job', j.id) });
  }

  // customer
  const cu = await db.prepare('SELECT * FROM customers WHERE id=?').bind(id).first<any>();
  if (!cu) return c.json({ error: 'Not found' }, 404);
  const [open, last, contact, sites, mail] = await Promise.all([
    db.prepare(`SELECT COUNT(*) n FROM jobs WHERE customer_id=? AND req_date>=? AND status NOT IN ('cancelled','complete','ticketed','invoiced')`).bind(id, today).first<any>(),
    db.prepare(`SELECT number, title, req_date FROM jobs WHERE customer_id=? AND req_date<=? ORDER BY req_date DESC LIMIT 1`).bind(id, today).first<any>(),
    db.prepare('SELECT name, role, phone, email FROM contacts WHERE customer_id=? LIMIT 1').bind(id).first<any>(),
    db.prepare('SELECT COUNT(*) n, MIN(lat) lat, MIN(lon) lon FROM sites WHERE customer_id=?').bind(id).first<any>(),
    db.prepare(`SELECT COUNT(*) n FROM messages WHERE customer_id=? AND state<>'done'`).bind(id).first<any>().catch(() => ({ n: 0 })),
  ]);
  return c.json({ entity, id, link: `/customers/${id}`, image: sites?.lat != null ? `/api/sat?lat=${sites.lat}&lon=${sites.lon}&z=12` : null, title: cu.name, subtitle: cu.operator_key ? `AER: ${cu.operator_key}` : 'Customer',
    status: { label: cu.msa_status === 'signed' ? 'MSA signed' : cu.msa_status === 'pending' ? 'MSA pending' : 'No MSA', tone: cu.msa_status === 'signed' ? 'green' : cu.msa_status === 'pending' ? 'amber' : '' },
    contact: contact ? { phone: contact.phone || null, email: contact.email || null, name: `${contact.name}${contact.role ? `, ${contact.role}` : ''}` } : null,
    facts: [['Open jobs', open?.n ?? 0], ['Sites', sites?.n ?? 0], ['Last job', last ? `${last.number} · ${last.req_date}` : '—'], ...(mail?.n ? [['Open emails', mail.n]] : []), ...(cu.rate_note ? [['Rates', cu.rate_note]] : [])],
    alerts: [], next: [], logbook: await logbook(t, 'customer', id) });
});
