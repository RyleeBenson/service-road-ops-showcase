// Safety: field-level hazard assessments (FLHA) signed by the whole crew before work starts, tailgate meetings,
// near-miss and incident reports with corrective actions, and journey management: every trip to a remote site
// has an ETA and check-in times; a missed check-in reminds the person, then alerts dispatch and #safety.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { logEvent } from './timeline';
import { km } from './suggest';
import { localToday } from './sample';
import { pushToUser } from '../push';
import { ensureChannels } from './space';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const T = (c: Context<Ctx>) => c.get('tenant');
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const MIN = 60_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
const okPhoto = (p: unknown) => typeof p === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(p) && p.length < 900_000;
const okSig = (p: unknown) => typeof p === 'string' && p.startsWith('data:image/png;base64,') && p.length < 200_000;
/** Demo only: a handwritten-looking signature drawn from the name, so sample forms don't show blank signatures. */
export function sampleSig(name: string) {
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const r = (n: number) => { h = (h * 1103515245 + 12345) >>> 0; return (h % 1000) / 1000 * n; };
  let x = 8, d = `M${x} ${30 + r(8)}`;
  for (const w of name.split(' ')) { for (let i = 0; i < Math.min(7, w.length + 1); i++) { const nx = x + 8 + r(9); d += ` Q${(x + nx) / 2} ${8 + r(14)} ${nx} ${26 + r(14)}`; x = nx; } x += 10; d += ` M${x} ${28 + r(8)}`; }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(x + 10)} 50"><path d="${d} L${x + 6} ${34}" fill="none" stroke="#1f2a44" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return 'data:image/svg+xml;base64,' + btoa(svg);
}

// ---------------- time zones (bookings are local wall-clock times) ----------------
function offsetMin(tz: string, at: Date) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(at).find(p => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/); if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}
export function localToUtc(local: string, tz: string) { const guess = Date.parse(local.slice(0, 16) + ':00Z'); return new Date(guess - offsetMin(tz, new Date(guess)) * MIN).toISOString(); }
export function utcToLocal(iso: string, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// ---------------- templates ----------------
export const KIND_LABEL: Record<string, string> = { flha: 'Hazard assessment (FLHA)', tailgate: 'Tailgate meeting', near_miss: 'Near miss', incident: 'Incident' };
const PREFIX: Record<string, string> = { flha: 'FLHA', tailgate: 'TG', near_miss: 'NM', incident: 'INC' };
export const SEVERITY: Record<string, string> = { first_aid: 'First aid', medical_aid: 'Medical aid', lost_time: 'Lost time', property: 'Property or equipment damage', spill: 'Spill or release', vehicle: 'Vehicle incident' };
const RECORDABLE = ['medical_aid', 'lost_time'];
// hazard → the controls a crew usually puts in place (pre-filled, editable)
export const HAZARDS: [string, string][] = [
  ['H2S / sour gas', 'Personal H2S monitors on and bump tested; wind direction checked; muster point upwind'],
  ['Buried lines / ground disturbance', 'Locates and crossing agreement on site; expose by hydrovac or hand near lines; ground disturbance supervisor present'],
  ['Overhead power lines', 'Spotter; keep 7 m clear; boom down while moving'],
  ['Pressure / stored energy', 'Isolate, bleed off and lock out; confirm zero pressure before opening'],
  ['Flammable atmosphere / static', 'Bond and ground the truck; LEL check; no ignition sources'],
  ['Hot or hazardous fluids', 'Face shield and gloves; check fluid temperature; stay clear of the discharge'],
  ['Hoses, fittings and pinch points', 'Whip checks on hoses; inspect fittings; hands clear of pinch points'],
  ['Confined space', 'Entry permit; gas test; attendant posted; rescue plan before entry'],
  ['Open excavation', 'Barricade the hole; no one in the hole without sloping or shoring'],
  ['Backing and spotting', 'Walk-around first; spotter when backing; horn before reversing'],
  ['Lease road traffic', '30 km/h on lease roads; lights on; radio calls at blind corners'],
  ['Slips, trips and ice', 'Three-point contact; ice cleats or sand; clear walkways'],
  ['Cold or severe weather', 'Cold weather gear; warm-up breaks; forecast checked'],
  ['Noise', 'Hearing protection near pumps and blowers'],
  ['Chemicals / hydrocarbons', 'SDS reviewed; nitrile gloves; spill kit ready'],
  ['Lifting and manual handling', 'Two-person lift or mechanical aid; keep the load close'],
  ['Working alone / remote site', 'Journey check-in set; phone or radio coverage checked'],
  ['Fatigue', 'Hours checked; breaks taken; speak up if not fit for duty'],
  ['Wildlife', 'Bear spray in the truck; make noise; stay near the truck'],
];
export const PPE = ['Hard hat', 'Safety glasses', 'FR coveralls', 'Steel-toe boots', 'Gloves', 'Hearing protection', 'H2S monitor', 'Face shield', 'Hi-vis', 'SCBA / SABA', 'Fall protection'];
export const CHECKS = [
  'Operator’s safe work permit received and reviewed',
  'Line locates / ground disturbance permit on site (if digging)',
  'H2S monitors bump tested today',
  'Muster point and wind direction known',
  'Emergency plan reviewed: site LSD, nearest hospital, 911 / STARS',
  'Fire extinguisher, first aid and spill kit on the truck',
  'Everyone is fit for duty',
  'Everyone knows they can stop work if it’s unsafe',
];
export const TOPICS = ['H2S awareness and bump testing', 'Backing and spotting', 'Ground disturbance and locates', 'Cold weather and frostbite', 'Hose and fitting failures', 'Lease road driving', 'Spill response', 'Fatigue and hours of service', 'Stop work authority', 'Static and bonding at tanks'];

/** Hazards a crew is likely to face on this job, from the unit type, scope and site notes. */
function likelyHazards(x: any) {
  const text = `${x.title ?? ''} ${x.scope ?? ''} ${x.jnotes ?? ''} ${x.access_notes ?? ''} ${x.site_name ?? ''}`.toLowerCase();
  const out = new Set<string>(['Backing and spotting', 'Lease road traffic', 'Hoses, fittings and pinch points', 'Slips, trips and ice']);
  if (/sour|h2s|battery|well|tank|separator|wellsite/.test(text) || ['vac', 'flushby', 'pressure'].includes(x.type)) out.add('H2S / sour gas');
  if (x.type === 'hydrovac' || /excavat|daylight|locate|dig|expos|pipeline|line/.test(text)) { out.add('Buried lines / ground disturbance'); out.add('Open excavation'); }
  if (x.type === 'pressure' || /pressure|test|flush|bleed/.test(text)) out.add('Pressure / stored energy');
  if (['vac', 'flushby'].includes(x.type) || /tank|crude|oil|condensate|fluid|emulsion/.test(text)) { out.add('Flammable atmosphere / static'); out.add('Chemicals / hydrocarbons'); }
  if (/spill|release/.test(text)) out.add('Chemicals / hydrocarbons');
  if (/power|overhead|line/.test(text) || x.type === 'picker') out.add('Overhead power lines');
  if (/confined|vessel|entry/.test(text)) out.add('Confined space');
  if (/remote|lone|alone/.test(text)) out.add('Working alone / remote site');
  return HAZARDS.filter(([h]) => out.has(h)).map(([hazard, controls]) => ({ hazard, controls, risk: 'low' }));
}

// ---------------- helpers ----------------
async function nextNumber(db: D1Database, kind: string) {
  const p = PREFIX[kind];
  const r = await db.prepare(`SELECT number FROM safety_forms WHERE kind=? ORDER BY created_at DESC LIMIT 50`).bind(kind).all<any>();
  const max = r.results.reduce((m, x) => Math.max(m, Number(String(x.number).split('-')[1]) || 0), 1000);
  return `${p}-${max + 1}`;
}
async function staffUsers(env: Env, t: Tenant, roles = ['owner', 'dispatcher']) {
  return (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN (${roles.map(() => '?').join(',')})`).bind(t.company.id, ...roles).all<any>()).results.map(r => r.user_id as string);
}
async function postSafety(db: D1Database, author: string, role: string, body: string, link = '', sample = false) {
  await ensureChannels(db);
  await db.prepare('INSERT INTO posts (id,channel_id,parent_id,user_id,author,author_role,body,photo,link,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(nid('po'), 'ch-safety', null, 'system', author, role, body, '', link, sample ? 1 : 0, nowIso()).run();
}
async function stopContext(db: D1Database, bookingId: string, personId?: string | null) {
  const x = await db.prepare(`SELECT b.id bid, b.start_at, b.end_at, b.job_id, b.unit_id, u.unit_no, u.type, j.number, j.title, j.scope, j.notes jnotes, j.customer_id, j.site_id, c.name customer, s.name site_name, s.lsd, s.lat, s.lon, s.access_notes, y.name yard, y.lat ylat, y.lon ylon
    FROM bookings b JOIN units u ON u.id=b.unit_id LEFT JOIN yards y ON y.id=u.yard_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE b.id=?`).bind(bookingId).first<any>();
  if (!x) return null;
  const crew = (await db.prepare('SELECT cr.person_id, cr.role, p.name FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=? ORDER BY cr.role, p.name').bind(bookingId).all<any>()).results;
  void personId;
  return { ...x, crew };
}
/** Field staff see forms they wrote or signed and forms on their own jobs. */
async function mayRead(t: Tenant, f: any) {
  if (t.role === 'customer') return f.customer_id === t.customerId && !!f.share_customer && f.kind !== 'near_miss';
  if (t.role !== 'field') return true;
  if (!t.personId) return false;
  if (f.person_id === t.personId || JSON.parse(f.crew || '[]').some((c: any) => c.person_id === t.personId)) return true;
  if (f.booking_id) return !!(await t.db.prepare('SELECT 1 FROM crew WHERE booking_id=? AND person_id=?').bind(f.booking_id, t.personId).first());
  return false;
}

async function full(t: Tenant, id: string) {
  const db = t.db;
  const f = await db.prepare(`SELECT f.*, c.name customer, j.number job_number, j.title job_title, s.name site_name, s.lsd, u.unit_no FROM safety_forms f LEFT JOIN customers c ON c.id=f.customer_id LEFT JOIN jobs j ON j.id=f.job_id LEFT JOIN sites s ON s.id=f.site_id LEFT JOIN units u ON u.id=f.unit_id WHERE f.id=? OR f.number=?`).bind(id, id).first<any>();
  if (!f || !(await mayRead(t, f))) return null;
  const [photos, actions] = await Promise.all([
    db.prepare('SELECT id, data, caption FROM safety_photos WHERE form_id=? ORDER BY created_at').bind(f.id).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM safety_actions WHERE form_id=? ORDER BY created_at').bind(f.id).all<any>().then(r => r.results),
  ]);
  const customer = t.role === 'customer';
  return { ...f, data: JSON.parse(f.data || '{}'), hazards: JSON.parse(f.hazards || '[]'), crew: JSON.parse(f.crew || '[]'), photos, actions: customer ? [] : actions, kind_label: KIND_LABEL[f.kind], severity_label: SEVERITY[f.severity] ?? '', review_note: customer ? '' : f.review_note };
}

// ---------------- create ----------------
export async function createForm(env: Env, t: Tenant, b: any, sample = false) {
  const db = t.db;
  const kind = KIND_LABEL[b.kind] ? b.kind : null; if (!kind) throw new Error('Unknown form');
  if (b.client_id) { const ex = await db.prepare('SELECT id, number FROM safety_forms WHERE client_id=?').bind(str(b.client_id, 60)).first<any>(); if (ex) return { ...ex, existing: true }; }
  const ctx = b.booking_id ? await stopContext(db, str(b.booking_id, 40)) : null;
  const job = !ctx && b.job_id ? await db.prepare('SELECT id, customer_id, site_id FROM jobs WHERE id=?').bind(str(b.job_id, 40)).first<any>() : null;
  const today = localToday(t.company.timezone);
  const formDate = /^\d{4}-\d{2}-\d{2}$/.test(b.form_date ?? '') ? b.form_date : ctx?.start_at?.slice(0, 10) && ctx.start_at.slice(0, 10) <= today ? today : today;
  const sigOk = (v: unknown) => okSig(v) || (sample && typeof v === 'string' && v.startsWith('data:image/svg+xml;base64,'));
  const crew = (Array.isArray(b.crew) ? b.crew : []).slice(0, 20).map((c: any) => ({ person_id: str(c.person_id, 40) || null, name: str(c.name, 80), signature: sigOk(c.signature) ? c.signature : '', signed_at: sigOk(c.signature) ? (str(c.signed_at, 30) || nowIso()) : '' })).filter((c: any) => c.name);
  const hazards = (Array.isArray(b.hazards) ? b.hazards : []).slice(0, 40).map((h: any) => ({ hazard: str(h.hazard, 80), controls: str(h.controls, 400), risk: ['low', 'medium', 'high'].includes(h.risk) ? h.risk : 'low' })).filter((h: any) => h.hazard);
  const data = typeof b.data === 'object' && b.data ? JSON.parse(JSON.stringify(b.data).slice(0, 20000)) : {};
  if (kind === 'flha') {
    if (!hazards.length) throw new Error('Pick at least one hazard and how you’re controlling it.');
    if (!crew.some((c: any) => c.signature)) throw new Error('At least one person on the crew has to sign.');
  }
  if (kind === 'tailgate' && !str(data.topic)) throw new Error('What was the meeting about?');
  if (['near_miss', 'incident'].includes(kind) && !str(data.what, 2000)) throw new Error('Say what happened.');
  const severity = kind === 'incident' ? (SEVERITY[b.severity] ? b.severity : 'first_aid') : kind === 'near_miss' ? 'near_miss' : '';
  const status = ['near_miss', 'incident'].includes(kind) ? 'open' : 'submitted';
  const id = nid('sf'), number = await nextNumber(db, kind), now = nowIso();
  const title = str(b.title, 140) || (kind === 'flha' ? `${ctx?.number ?? 'Job'} hazard assessment` : kind === 'tailgate' ? str(data.topic, 140) : str(data.what, 140).split(/[.\n]/)[0]);
  const share = b.share_customer === undefined ? (['flha', 'tailgate'].includes(kind) ? 1 : 0) : b.share_customer ? 1 : 0;
  await db.prepare(`INSERT INTO safety_forms (id,number,client_id,kind,status,job_id,booking_id,customer_id,site_id,unit_id,person_id,author,form_date,happened_at,location,lat,lon,title,severity,data,hazards,crew,share_customer,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, number, b.client_id ? str(b.client_id, 60) : null, kind, status, ctx?.job_id ?? job?.id ?? null, ctx?.bid ?? null, ctx?.customer_id ?? job?.customer_id ?? null, ctx?.site_id ?? job?.site_id ?? null, ctx?.unit_id ?? (str(b.unit_id, 40) || null), t.personId, data.anonymous && kind === 'near_miss' ? 'Anonymous' : t.actor, formDate, str(b.happened_at, 16), str(b.location, 160) || (ctx?.lsd ?? ''), num(b.lat), num(b.lon), title, severity, JSON.stringify(data), JSON.stringify(hazards), JSON.stringify(crew), share, sample ? 1 : 0, now, now).run();
  const photos = (Array.isArray(b.photos) ? b.photos : []).filter(okPhoto).slice(0, 6);
  if (photos.length) await db.batch(photos.map((p: string) => db.prepare('INSERT INTO safety_photos (id,form_id,data,caption,created_at) VALUES (?,?,?,?,?)').bind(nid('sp'), id, p, '', now)));
  if (sample) return { id, number };
  const where = ctx ? `${ctx.number ?? ''} ${ctx.customer ?? ''}${ctx.lsd ? ` · ${ctx.lsd}` : ''}`.trim() : str(b.location, 80);
  await logEvent(db, { kind: 'safety', actor: t.actor, title: `${KIND_LABEL[kind]} ${number}${where ? ` · ${where}` : ''}`, body: kind === 'flha' ? `${crew.filter((c: any) => c.signature).length} signed · ${hazards.map((h: any) => h.hazard).join(', ')}` : title, links: [['job', ctx?.job_id ?? job?.id], ['unit', ctx?.unit_id], ['person', t.personId], ['customer', ctx?.customer_id ?? job?.customer_id]] });
  if (['near_miss', 'incident'].includes(kind) && !t.viewing) {
    const head = kind === 'incident' ? `Incident (${SEVERITY[severity]})` : 'Near miss';
    const who = data.anonymous && kind === 'near_miss' ? 'Someone on the crew' : t.actor;
    for (const u of await staffUsers(env, t, ['owner', 'dispatcher', 'office'])) await pushToUser(env, u, { title: `${head} reported`, body: `${who}: ${title}`.slice(0, 140), url: `/safety/${id}` }).catch(() => 0);
    await postSafety(db, 'Safety', 'owner', `${head} ${number} reported by ${who}${where ? ` at ${where}` : ''}: ${title}. Open it to add the fix.`, ctx?.job_id ? `job:${ctx.job_id}` : '');
  }
  return { id, number };
}

export async function safetyFacts(t: Tenant, env?: Env) {
  const db = t.db; const tz = t.company.timezone; const today = localToday(tz); const nowLocal = utcToLocal(nowIso(), tz);
  if (t.settings.presentation) await simulateDemoJourneys(db, tz).catch(() => {});
  const [missing, open, actions, lastRec, done30, total30, journeys] = await Promise.all([
    // Crews at work today with no hazard assessment on file for that booking.
    db.prepare(`SELECT b.id booking_id, j.id job_id, j.number, c.name customer, u.unit_no, b.start_at, (SELECT GROUP_CONCAT(p.name, ', ') FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=b.id) crew
      FROM bookings b JOIN jobs j ON j.id=b.job_id JOIN customers c ON c.id=j.customer_id JOIN units u ON u.id=b.unit_id
      WHERE b.kind='job' AND b.start_at < ? AND b.start_at >= ? AND j.status IN ('dispatched','on_site','complete','ticketed')
      AND NOT EXISTS (SELECT 1 FROM safety_forms f WHERE f.kind='flha' AND (f.booking_id=b.id OR (f.job_id=j.id AND f.form_date=?))) ORDER BY b.start_at LIMIT 12`).bind(nowLocal, today + 'T00:00', today).all<any>().then(r => r.results),
    db.prepare(`SELECT id, number, kind, severity, title, author, form_date, status FROM safety_forms WHERE kind IN ('near_miss','incident') AND status IN ('open','investigating') ORDER BY created_at DESC LIMIT 10`).all<any>().then(r => r.results),
    db.prepare(`SELECT a.id, a.what, a.owner, a.due_date, f.number, f.id form_id FROM safety_actions a JOIN safety_forms f ON f.id=a.form_id WHERE a.done_at='' ORDER BY a.due_date`).all<any>().then(r => r.results),
    db.prepare(`SELECT MAX(form_date) d FROM safety_forms WHERE kind='incident' AND severity IN ('medical_aid','lost_time')`).first<any>(),
    db.prepare(`SELECT COUNT(DISTINCT b.id) n FROM bookings b JOIN jobs j ON j.id=b.job_id WHERE b.kind='job' AND b.start_at >= ? AND b.start_at < ? AND j.status IN ('complete','ticketed','invoiced') AND EXISTS (SELECT 1 FROM safety_forms f WHERE f.kind='flha' AND (f.booking_id=b.id OR (f.job_id=j.id AND f.form_date=SUBSTR(b.start_at,1,10))))`).bind(addDays(today, -30) + 'T00:00', today + 'T00:00').first<any>(),
    db.prepare(`SELECT COUNT(DISTINCT b.id) n FROM bookings b JOIN jobs j ON j.id=b.job_id WHERE b.kind='job' AND b.start_at >= ? AND b.start_at < ? AND j.status IN ('complete','ticketed','invoiced')`).bind(addDays(today, -30) + 'T00:00', today + 'T00:00').first<any>(),
    journeyList(db, tz),
  ]);
  void env;
  const now = Date.now();
  const active = journeys.filter((j: any) => j.status !== 'closed');
  const overdue = active.filter((j: any) => Date.parse(j.next_due_at) < now).map((j: any) => ({ id: j.id, name: j.name, to: j.to_label, status: j.status, minutes: Math.round((now - Date.parse(j.next_due_at)) / MIN), escalated: j.alert_level >= 2 }));
  const daysSince = lastRec?.d ? Math.round((Date.parse(today) - Date.parse(lastRec.d)) / 86400_000) : null;
  return {
    today, daysSinceRecordable: daysSince,
    flhaRate30: total30?.n ? Math.round((done30?.n ?? 0) / total30.n * 100) : null,
    missingFlha: missing, openReports: open, actions: actions.map((a: any) => ({ ...a, overdue: !!a.due_date && a.due_date < today })),
    journeys: { out: active.length, travelling: active.filter((j: any) => j.status === 'travelling').length, onSite: active.filter((j: any) => j.status === 'on_site').length, overdue },
  };
}

// ---------------- routes: forms ----------------
export const safety = new Hono<Ctx>();
safety.get('/templates', c => c.json({ hazards: HAZARDS, ppe: PPE, checks: CHECKS, topics: TOPICS, severity: SEVERITY, kinds: KIND_LABEL }));
safety.get('/facts', async c => { const t = need(c, 'safety.review'); return c.json(await safetyFacts(t, c.env)); });
safety.get('/', async c => {
  const t = need(c, 'safety.write'); const db = t.db;
  const kind = c.req.query('kind'); const job = c.req.query('job');
  const where: string[] = [], args: unknown[] = [];
  if (kind && KIND_LABEL[kind]) { where.push('f.kind=?'); args.push(kind); }
  if (job) { where.push('f.job_id=?'); args.push(job); }
  if (t.role === 'field') { where.push(`(f.person_id=? OR f.crew LIKE ? OR f.booking_id IN (SELECT booking_id FROM crew WHERE person_id=?))`); args.push(t.personId ?? '-', `%"${t.personId ?? '-'}"%`, t.personId ?? '-'); }
  const rows = (await db.prepare(`SELECT f.id, f.number, f.kind, f.status, f.form_date, f.title, f.severity, f.author, f.crew, f.hazards, f.job_id, f.booking_id, f.customer_id, f.created_at, j.number job_number, c.name customer, s.lsd, u.unit_no,
    (SELECT COUNT(*) FROM safety_actions a WHERE a.form_id=f.id AND a.done_at='') open_actions
    FROM safety_forms f LEFT JOIN jobs j ON j.id=f.job_id LEFT JOIN customers c ON c.id=f.customer_id LEFT JOIN sites s ON s.id=f.site_id LEFT JOIN units u ON u.id=f.unit_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY f.form_date DESC, f.created_at DESC LIMIT 300`).bind(...args).all<any>()).results;
  return c.json({ forms: rows.map(r => { const crew = JSON.parse(r.crew || '[]'); const hz = JSON.parse(r.hazards || '[]'); return { ...r, crew: undefined, hazards: undefined, signed: crew.filter((x: any) => x.signature).length, crew_names: crew.map((x: any) => x.name), hazard_count: hz.length, high: hz.filter((h: any) => h.risk === 'high').length, kind_label: KIND_LABEL[r.kind], severity_label: SEVERITY[r.severity] ?? '' }; }) });
});
/** Everything a new FLHA needs, pre-filled from the booking: job, site, crew, likely hazards, and last time at this site. */
safety.get('/context/:booking', async c => {
  const t = need(c, 'safety.write');
  const x = await stopContext(t.db, c.req.param('booking')); if (!x) throw new Error('Booking not found');
  if (t.role === 'field' && !x.crew.some((m: any) => m.person_id === t.personId)) throw Object.assign(new Error('You’re not on this booking.'), { status: 403 });
  const last = x.site_id ? await t.db.prepare(`SELECT number, form_date, hazards, data FROM safety_forms WHERE kind='flha' AND site_id=? ORDER BY form_date DESC LIMIT 1`).bind(x.site_id).first<any>() : null;
  const existing = await t.db.prepare(`SELECT id, number FROM safety_forms WHERE kind='flha' AND booking_id=? LIMIT 1`).bind(x.bid).first<any>();
  return c.json({ booking_id: x.bid, job_id: x.job_id, number: x.number, title: x.title, customer: x.customer, site_name: x.site_name, lsd: x.lsd, lat: x.lat, lon: x.lon, unit_no: x.unit_no, unit_type: x.type, yard: x.yard, start_at: x.start_at, crew: x.crew, suggested: likelyHazards(x), last: last ? { number: last.number, form_date: last.form_date, hazards: JSON.parse(last.hazards || '[]'), data: JSON.parse(last.data || '{}') } : null, existing });
});
safety.post('/', async c => { const t = need(c, 'safety.write'); return c.json(await createForm(c.env, t, await c.req.json())); });
safety.get('/:id', async c => { const t = need(c, 'safety.write'); const f = await full(t, c.req.param('id')); if (!f) return c.json({ error: 'Not found' }, 404); return c.json({ ...f, can_review: ['owner', 'dispatcher', 'office'].includes(t.role) }); });
/** Someone who arrives later signs an FLHA or tailgate already on file. */
safety.post('/:id/sign', async c => {
  const t = need(c, 'safety.write'); const b = await c.req.json<any>();
  const f = await t.db.prepare('SELECT * FROM safety_forms WHERE id=?').bind(c.req.param('id')).first<any>(); if (!f || !(await mayRead(t, f))) throw new Error('Not found');
  if (!okSig(b.signature) || !str(b.name)) throw new Error('Sign with your name.');
  const crew = JSON.parse(f.crew || '[]'); const i = crew.findIndex((x: any) => (b.person_id && x.person_id === b.person_id) || x.name.toLowerCase() === str(b.name, 80).toLowerCase());
  const row = { person_id: str(b.person_id, 40) || null, name: str(b.name, 80), signature: b.signature, signed_at: nowIso() };
  if (i >= 0) crew[i] = row; else crew.push(row);
  await t.db.prepare('UPDATE safety_forms SET crew=?, updated_at=? WHERE id=?').bind(JSON.stringify(crew), nowIso(), f.id).run();
  return c.json({ ok: true });
});
safety.post('/:id/review', async c => {
  const t = need(c, 'safety.review'); const b = await c.req.json<any>();
  const f = await t.db.prepare('SELECT * FROM safety_forms WHERE id=?').bind(c.req.param('id')).first<any>(); if (!f) throw new Error('Not found');
  const incident = ['near_miss', 'incident'].includes(f.kind);
  const status = incident ? (['open', 'investigating', 'closed'].includes(b.status) ? b.status : 'investigating') : 'reviewed';
  if (incident && status === 'closed') { const open = await t.db.prepare(`SELECT COUNT(*) n FROM safety_actions WHERE form_id=? AND done_at=''`).bind(f.id).first<{ n: number }>(); if (open?.n) throw new Error(`Finish or remove the ${open.n} open corrective action${open.n > 1 ? 's' : ''} first.`); }
  const data = JSON.parse(f.data || '{}'); if (incident && b.root_cause !== undefined) data.root_cause = str(b.root_cause, 2000);
  await t.db.prepare('UPDATE safety_forms SET status=?, reviewed_by=?, reviewed_at=?, review_note=?, data=?, share_customer=?, updated_at=? WHERE id=?').bind(status, t.actor, nowIso(), str(b.note ?? f.review_note, 1000), JSON.stringify(data), b.share_customer === undefined ? f.share_customer : b.share_customer ? 1 : 0, nowIso(), f.id).run();
  await logEvent(t.db, { kind: 'safety', actor: t.actor, title: `${f.number} ${status === 'reviewed' ? 'reviewed' : status === 'closed' ? 'closed' : 'under investigation'}`, body: str(b.note, 200), links: [['job', f.job_id]] });
  return c.json({ ok: true, status });
});
safety.post('/:id/actions', async c => {
  const t = need(c, 'safety.review'); const b = await c.req.json<any>();
  const f = await t.db.prepare('SELECT id FROM safety_forms WHERE id=?').bind(c.req.param('id')).first<any>(); if (!f) throw new Error('Not found');
  if (!str(b.what)) throw new Error('What needs to be done?');
  const id = nid('sa');
  await t.db.prepare('INSERT INTO safety_actions (id,form_id,what,owner,due_date,created_at) VALUES (?,?,?,?,?,?)').bind(id, f.id, str(b.what, 300), str(b.owner, 80), /^\d{4}-\d{2}-\d{2}$/.test(b.due_date ?? '') ? b.due_date : '', nowIso()).run();
  await t.db.prepare(`UPDATE safety_forms SET status=CASE WHEN status='open' THEN 'investigating' ELSE status END, updated_at=? WHERE id=?`).bind(nowIso(), f.id).run();
  return c.json({ id });
});
safety.patch('/actions/:aid', async c => {
  const t = need(c, 'safety.review'); const b = await c.req.json<any>();
  if (b.remove) await t.db.prepare('DELETE FROM safety_actions WHERE id=?').bind(c.req.param('aid')).run();
  else await t.db.prepare('UPDATE safety_actions SET done_at=?, done_by=? WHERE id=?').bind(b.done ? nowIso() : '', b.done ? t.actor : '', c.req.param('aid')).run();
  return c.json({ ok: true });
});

/** Customer portal: hazard assessments and tailgates for their own jobs, and incidents the company chose to share. */
export const portalSafety = new Hono<Ctx>();
portalSafety.get('/', async c => {
  const t = need(c, 'portal');
  const rows = (await t.db.prepare(`SELECT f.id, f.number, f.kind, f.form_date, f.title, f.severity, f.crew, j.number job_number, s.lsd FROM safety_forms f LEFT JOIN jobs j ON j.id=f.job_id LEFT JOIN sites s ON s.id=f.site_id WHERE f.customer_id=? AND f.share_customer=1 AND f.kind<>'near_miss' ORDER BY f.form_date DESC LIMIT 100`).bind(t.customerId).all<any>()).results;
  return c.json({ forms: rows.map(r => ({ ...r, crew: undefined, signed: JSON.parse(r.crew || '[]').filter((x: any) => x.signature).length, kind_label: KIND_LABEL[r.kind], severity_label: SEVERITY[r.severity] ?? '' })) });
});
portalSafety.get('/:id', async c => { const t = need(c, 'portal'); const f = await full(t, c.req.param('id')); if (!f) return c.json({ error: 'Not found' }, 404); return c.json(f); });

// ---------------- journeys ----------------
const CHECK_MIN = 120, GRACE_MIN = 30, ESCALATE_MIN = 15;
async function journeyList(db: D1Database, tz: string) {
  const since = localToUtc(localToday(tz) + 'T00:00', tz);
  return (await db.prepare(`SELECT jr.*, u.unit_no, j.number job_number, c.name customer, p.phone FROM journeys jr LEFT JOIN units u ON u.id=jr.unit_id LEFT JOIN jobs j ON j.id=jr.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN people p ON p.id=jr.person_id
    WHERE jr.status<>'closed' OR jr.closed_at >= ? ORDER BY jr.status='closed', jr.next_due_at`).bind(since).all<any>()).results;
}
const driveMin = (x: any) => x.lat != null && x.ylat != null ? Math.round(km({ lat: x.ylat, lon: x.ylon }, { lat: x.lat, lon: x.lon }) * 1.3 / 70 * 60) + 10 : 75;
async function active(db: D1Database, personId: string, bookingId?: string) {
  return db.prepare(`SELECT * FROM journeys WHERE person_id=? AND status<>'closed' ${bookingId ? 'AND booking_id=?' : ''} ORDER BY created_at DESC LIMIT 1`).bind(...(bookingId ? [personId, bookingId] : [personId])).first<any>();
}
async function startJourney(t: Tenant, userId: string, bookingId: string, pos?: { lat?: number | null; lon?: number | null }) {
  if (!t.personId) throw new Error('Your sign-in isn’t linked to an employee record yet. Ask the office.');
  const db = t.db; const x = await stopContext(db, bookingId); if (!x) throw new Error('Booking not found');
  const ex = await active(db, t.personId, bookingId);
  if (ex) { if (ex.sample) await db.prepare('UPDATE journeys SET sample=0, user_id=? WHERE id=?').bind(userId, ex.id).run(); return ex.id; }
  // One trip at a time: close an older one still open.
  await db.prepare(`UPDATE journeys SET status='closed', closed_at=?, note=CASE WHEN note='' THEN 'Closed when the next trip started' ELSE note END, updated_at=? WHERE person_id=? AND status<>'closed'`).bind(nowIso(), nowIso(), t.personId).run();
  const now = Date.now(), eta = new Date(now + driveMin(x) * MIN).toISOString();
  const id = nid('jr');
  await db.prepare(`INSERT INTO journeys (id,person_id,user_id,name,unit_id,job_id,booking_id,status,from_label,to_label,to_lat,to_lon,depart_at,eta_at,last_checkin_at,next_due_at,interval_min,lat,lon,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'travelling',?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, t.personId, userId, t.actor, x.unit_id, x.job_id, x.bid, x.yard ?? 'Yard', [x.lsd, x.customer].filter(Boolean).join(' · ') || x.site_name || 'Site', x.lat ?? null, x.lon ?? null, new Date(now).toISOString(), eta, new Date(now).toISOString(), new Date(Date.parse(eta) + GRACE_MIN * MIN).toISOString(), CHECK_MIN, num(pos?.lat), num(pos?.lon), nowIso(), nowIso()).run();
  return id;
}
async function step(t: Tenant, j: any, what: 'arrive' | 'checkin' | 'leave' | 'close' | 'safe', pos?: { lat?: unknown; lon?: unknown; note?: unknown }, userId?: string) {
  const db = t.db; const now = Date.now(); const iso = new Date(now).toISOString();
  const lat = num(pos?.lat), lon = num(pos?.lon); const note = str(pos?.note, 300);
  let status = j.status, nextDue = j.next_due_at, eta = j.eta_at, extra = '';
  if (what === 'arrive') { status = 'on_site'; nextDue = new Date(now + j.interval_min * MIN).toISOString(); extra = `, arrived_at='${iso}'`; }
  if (what === 'checkin' || what === 'safe') nextDue = j.status === 'on_site' ? new Date(now + j.interval_min * MIN).toISOString() : new Date(Math.max(now + 30 * MIN, Date.parse(j.eta_at || iso) + GRACE_MIN * MIN)).toISOString();
  if (what === 'leave') {
    status = 'returning';
    const x = j.booking_id ? await stopContext(db, j.booking_id) : null;
    eta = new Date(now + (x ? driveMin(x) : 75) * MIN).toISOString(); nextDue = new Date(Date.parse(eta) + GRACE_MIN * MIN).toISOString(); extra = `, left_at='${iso}'`;
  }
  if (what === 'close') { status = 'closed'; extra = `, closed_at='${iso}'`; }
  // A demo trip someone acted on becomes a real one, so the demo's simulation leaves it alone.
  if (j.sample) await db.prepare(`UPDATE journeys SET sample=0, user_id=CASE WHEN person_id=? THEN ? ELSE user_id END WHERE id=?`).bind(t.personId ?? '-', userId ?? '', j.id).run();
  await db.prepare(`UPDATE journeys SET status=?, eta_at=?, next_due_at=?, last_checkin_at=?, alert_level=0, lat=COALESCE(?, lat), lon=COALESCE(?, lon), safe_by=?, note=CASE WHEN ?<>'' THEN ? ELSE note END, updated_at=?${extra} WHERE id=?`)
    .bind(status, eta, nextDue, iso, lat, lon, what === 'safe' ? `${t.actor} confirmed safe ${utcToLocal(iso, t.company.timezone).slice(11)}` : j.safe_by, note, note, iso, j.id).run();
  if (what === 'safe' || (j.alert_level >= 2 && what !== 'close')) await postSafety(db, 'Safety', 'dispatcher', `${j.name} is OK${what === 'safe' ? ` (confirmed by ${t.actor})` : ' (checked in)'}.`).catch(() => {});
  return { status, next_due_at: nextDue };
}
/** Called when the crew taps On my way / On site / Job done on My day. */
export async function journeyFromStatus(t: Tenant, userId: string, jobId: string, status: string) {
  if (t.role !== 'field' || !t.personId || t.viewing) return;
  const db = t.db; const today = localToday(t.company.timezone);
  const b = await db.prepare(`SELECT b.id FROM bookings b JOIN crew cr ON cr.booking_id=b.id WHERE b.job_id=? AND cr.person_id=? AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at LIMIT 1`).bind(jobId, t.personId, addDays(today, 1) + 'T00:00', today + 'T00:00').first<any>();
  if (!b) return;
  if (status === 'dispatched') { await startJourney(t, userId, b.id); return; }
  let j = await active(db, t.personId, b.id);
  if (!j && status === 'on_site') { await startJourney(t, userId, b.id); j = await active(db, t.personId, b.id); }
  if (!j) return;
  if (status === 'on_site' && j.status === 'travelling') await step(t, j, 'arrive', {}, userId);
  if (status === 'complete' && j.status !== 'returning') await step(t, j, 'leave', {}, userId);
}

export const journeys = new Hono<Ctx>();
journeys.get('/', async c => {
  const t = need(c, 'safety.review'); const tz = t.company.timezone;
  if (t.settings.presentation) await simulateDemoJourneys(t.db, tz).catch(() => {});
  const list = await journeyList(t.db, tz);
  const pos = new Map((await t.db.prepare('SELECT unit_id, lat, lon, at, place FROM unit_positions').all<any>().catch(() => ({ results: [] as any[] }))).results.map(p => [p.unit_id, p]));
  const L = (v: string) => v ? utcToLocal(v, tz).slice(11) : '';
  return c.json({ journeys: list.map(j => ({ ...j, truck: pos.get(j.unit_id) ?? null, overdue: j.status !== 'closed' && Date.parse(j.next_due_at) < Date.now(), local_times: { departed: L(j.depart_at), eta: L(j.eta_at), last_checkin: L(j.last_checkin_at), check_in_due: L(j.next_due_at), back: L(j.closed_at) } })), now_local: utcToLocal(nowIso(), tz) });
});
journeys.get('/mine', async c => {
  const t = need(c, 'safety.write'); if (!t.personId) return c.json({ journey: null });
  const j = await t.db.prepare(`SELECT jr.*, j.number job_number FROM journeys jr LEFT JOIN jobs j ON j.id=jr.job_id WHERE jr.person_id=? AND jr.status<>'closed' ORDER BY jr.created_at DESC LIMIT 1`).bind(t.personId).first<any>();
  return c.json({ journey: j ? { ...j, overdue: Date.parse(j.next_due_at) < Date.now() } : null });
});
journeys.post('/start', async c => { const t = need(c, 'safety.write'); const b = await c.req.json<any>(); return c.json({ id: await startJourney(t, (c.get('user') as User).id, str(b.booking_id, 40), b) }); });
journeys.post('/:id/:what', async c => {
  const t = need(c, 'safety.write'); const what = c.req.param('what') as any;
  if (!['arrive', 'checkin', 'leave', 'close', 'safe'].includes(what)) throw new Error('Unknown step');
  const j = await t.db.prepare('SELECT * FROM journeys WHERE id=?').bind(c.req.param('id')).first<any>(); if (!j) throw new Error('Trip not found');
  const mine = j.person_id === t.personId;
  if (!mine && !['owner', 'dispatcher', 'office'].includes(t.role)) throw Object.assign(new Error('Only the driver or dispatch can update this trip.'), { status: 403 });
  if (what === 'safe' && mine) throw new Error('Use Check in.');
  return c.json(await step(t, j, what, await c.req.json<any>().catch(() => ({})), (c.get('user') as User).id));
});

/** Every 5 minutes: a missed check-in reminds the person; 15 minutes later it alerts dispatch and #safety. */
export async function journeyWatch(env: Env) {
  const cos = (await env.DB.prepare('SELECT id, name, timezone, db_binding FROM companies').all<any>()).results;
  for (const co of cos) {
    const db = companyDb(env, co.db_binding); if (!db) continue;
    const late = (await db.prepare(`SELECT * FROM journeys WHERE status<>'closed' AND sample=0 AND next_due_at < ? AND alert_level < 2`).bind(nowIso()).all<any>().catch(() => ({ results: [] as any[] }))).results;
    for (const j of late) {
      const mins = Math.round((Date.now() - Date.parse(j.next_due_at)) / MIN);
      if (j.alert_level < 1) {
        if (j.user_id) await pushToUser(env, j.user_id, { title: 'Check in now', body: `You were due to check in ${mins} min ago. Tap if you’re OK.`, url: '/sheets' }).catch(() => 0);
        await db.prepare('UPDATE journeys SET alert_level=1, updated_at=? WHERE id=?').bind(nowIso(), j.id).run();
      } else if (mins >= ESCALATE_MIN) {
        const where = j.status === 'travelling' ? `driving to ${j.to_label}` : j.status === 'returning' ? `driving back from ${j.to_label}` : `working at ${j.to_label}`;
        const pos = j.lat != null ? ` Last phone position ${Number(j.lat).toFixed(4)}, ${Number(j.lon).toFixed(4)}.` : '';
        const users = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','dispatcher')`).bind(co.id).all<any>()).results;
        for (const u of users) await pushToUser(env, u.user_id, { title: `OVERDUE: ${j.name}`, body: `${mins} min past check-in, ${where}. Call them now.`, url: '/safety/journeys' }).catch(() => 0);
        await postSafety(db, 'Safety', 'dispatcher', `${j.name} is ${mins} min overdue checking in, ${where}.${pos} Dispatch has been alerted. Reply here once someone has reached them.`, j.job_id ? `job:${j.job_id}` : '').catch(() => {});
        await db.prepare('UPDATE journeys SET alert_level=2, escalated_at=?, updated_at=? WHERE id=?').bind(nowIso(), nowIso(), j.id).run();
      }
    }
  }
}

// ---------------- demo ----------------
const simulated = new Map<D1Database, number>();
/** The demo company's trips follow today's board and the clock: who's driving, who's on site, one person overdue. */
export async function simulateDemoJourneys(db: D1Database, tz: string) {
  if ((simulated.get(db) ?? 0) > Date.now() - 60_000) return;
  simulated.set(db, Date.now());
  const today = localToday(tz);
  const rows = (await db.prepare(`SELECT cr.person_id, p.name, b.id bid, b.start_at, b.end_at, b.job_id, b.unit_id, u.type, j.number, c.name customer, s.lsd, s.lat, s.lon, y.name yard, y.lat ylat, y.lon ylon
    FROM crew cr JOIN people p ON p.id=cr.person_id JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN yards y ON y.id=u.yard_id JOIN jobs j ON j.id=b.job_id JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id
    WHERE b.kind='job' AND b.start_at < ? AND b.end_at > ? ORDER BY p.name, b.start_at`).bind(addDays(today, 1) + 'T00:00', today + 'T00:00').all<any>()).results;
  const now = Date.now(); const out: D1PreparedStatement[] = [db.prepare('DELETE FROM journeys WHERE sample=1'), db.prepare(`UPDATE journeys SET status='closed', closed_at=?, note='Closed overnight (demo)' WHERE sample=0 AND status<>'closed' AND depart_at < ?`).bind(new Date(now).toISOString(), new Date(now - 20 * 3600_000).toISOString())];
  const real = new Set((await db.prepare(`SELECT person_id FROM journeys WHERE sample=0 AND status<>'closed' AND depart_at >= ?`).bind(new Date(now - 20 * 3600_000).toISOString()).all<any>()).results.map(r => r.person_id as string));
  let overdueSet = false; const seen = new Set<string>(real);
  for (const r of rows) {
    const start = Date.parse(localToUtc(r.start_at, tz)), end = Date.parse(localToUtc(r.end_at, tz)), drive = driveMin(r) * MIN;
    const dep = start - drive, back = end + drive;
    if (now < dep || seen.has(r.person_id)) continue;
    const iso = (ms: number) => new Date(ms).toISOString();
    let status = 'closed', eta = iso(start), arrived = '', left = '', closed = '', last = iso(dep), next = iso(start + GRACE_MIN * MIN), level = 0;
    if (now < start) { status = 'travelling'; seen.add(r.person_id); }
    else if (now < end) {
      status = 'on_site'; arrived = iso(start); seen.add(r.person_id);
      const k = Math.floor((now - start) / (CHECK_MIN * MIN)); last = iso(start + k * CHECK_MIN * MIN); next = iso(Date.parse(last) + CHECK_MIN * MIN);
      if (!overdueSet && now - start > 3 * 3600_000 && /hydrovac|vac/.test(r.type)) { overdueSet = true; last = iso(now - (CHECK_MIN + 22) * MIN); next = iso(now - 22 * MIN); level = 2; }
    } else if (now < back) { status = 'returning'; arrived = iso(start); left = iso(end); eta = iso(back); last = iso(end); next = iso(back + GRACE_MIN * MIN); seen.add(r.person_id); }
    else { arrived = iso(start); left = iso(end); closed = iso(back); last = iso(back); next = iso(back); }
    out.push(db.prepare(`INSERT INTO journeys (id,person_id,user_id,name,unit_id,job_id,booking_id,status,from_label,to_label,to_lat,to_lon,depart_at,eta_at,arrived_at,left_at,closed_at,last_checkin_at,next_due_at,interval_min,lat,lon,alert_level,escalated_at,sample,created_at,updated_at) VALUES (?,?,'',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
      .bind(nid('jr'), r.person_id, r.name, r.unit_id, r.job_id, r.bid, status, r.yard ?? 'Yard', [r.lsd, r.customer].filter(Boolean).join(' · '), r.lat, r.lon, iso(dep), eta, arrived, left, closed, last, next, CHECK_MIN, status === 'on_site' ? r.lat : null, status === 'on_site' ? r.lon : null, level, level ? iso(now - 7 * MIN) : '', iso(dep), iso(now)));
  }
  for (let i = 0; i < out.length; i += 100) await db.batch(out.slice(i, i + 100));
}

/** Sample safety records for the demo company: FLHAs on most past jobs (a few missing), tailgates, near misses, one first-aid incident. */
export async function seedSampleSafety(t: Tenant, env: Env) {
  const db = t.db;
  if (((await db.prepare('SELECT COUNT(*) n FROM safety_forms WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) return;
  const today = localToday(t.company.timezone);
  const bks = (await db.prepare(`SELECT b.id, b.start_at FROM bookings b JOIN jobs j ON j.id=b.job_id WHERE b.kind='job' AND j.sample=1 AND b.start_at >= ? AND b.start_at < ? AND j.status IN ('complete','ticketed','invoiced','on_site','dispatched') ORDER BY b.start_at`).bind(addDays(today, -21) + 'T00:00', today + 'T00:00').all<any>()).results;
  const sys = (name: string, personId: string | null): Tenant => ({ ...t, actor: name, personId } as Tenant);
  let i = 0;
  for (const b of bks) {
    i++; if (i % 9 === 0) continue;   // a few jobs nobody did a hazard assessment for
    const x = await stopContext(db, b.id); if (!x || !x.crew.length) continue;
    const hz = likelyHazards(x).map((h, k) => ({ ...h, risk: k === 0 && /H2S/.test(h.hazard) ? 'medium' : 'low' }));
    const r = await createForm(env, sys(x.crew[0].name, x.crew[0].person_id), { kind: 'flha', booking_id: b.id, form_date: b.start_at.slice(0, 10), hazards: hz, crew: x.crew.map((m: any) => ({ person_id: m.person_id, name: m.name, signature: sampleSig(m.name), signed_at: localToUtc(b.start_at, t.company.timezone) })), data: { task: x.title ?? '', ppe: ['Hard hat', 'Safety glasses', 'FR coveralls', 'Steel-toe boots', 'Gloves', 'H2S monitor'], checks: Object.fromEntries(CHECKS.map(q => [q, 'yes'])), muster: 'Upwind at the lease entrance', hospital: 'Nearest hospital per the site ERP; STARS landing at the lease entrance', wind: ['NW', 'W', 'SW', 'N'][i % 4] } }, true);
    const at = localToUtc(b.start_at, t.company.timezone);
    await db.prepare(`UPDATE safety_forms SET created_at=?, updated_at=?, status=? WHERE id=?`).bind(at, at, i % 3 ? 'reviewed' : 'submitted', r.id).run();
  }
  const people = (await db.prepare(`SELECT id, name FROM people WHERE status='active' ORDER BY name LIMIT 8`).all<any>()).results;
  const cust = (await db.prepare(`SELECT id FROM customers WHERE sample=1 ORDER BY name LIMIT 1`).first<any>());
  const site = cust ? await db.prepare('SELECT id, lsd FROM sites WHERE customer_id=? LIMIT 1').bind(cust.id).first<any>() : null;
  for (let k = 0; k < 3; k++) {
    const d = addDays(today, -[2, 9, 16][k]);
    const r = await createForm(env, sys('Dispatch', null), { kind: 'tailgate', form_date: d, crew: people.slice(0, 6).map(p => ({ person_id: p.id, name: p.name, signature: sampleSig(p.name), signed_at: d + 'T13:05:00Z' })), data: { topic: TOPICS[k * 3], notes: ['Bump test every monitor before leaving the yard. Clip it on the collar, not the belt.', 'Frostbite signs and warm-up schedule below −20 °C. Check each other.', 'Hose restraints on every connection. Two whip-check failures this year across the industry in our area.'][k], questions: k === 1 ? 'Asked for more hand warmers in the trucks; ordered.' : '' }, share_customer: false }, true);
    await db.prepare(`UPDATE safety_forms SET created_at=?, updated_at=?, status='reviewed' WHERE id=?`).bind(d + 'T13:00:00Z', d + 'T13:00:00Z', r.id).run();
  }
  const nm = [
    { d: -1, who: people[3], what: 'Pickup came around the blind corner on the lease road doing about 60 while we were backing in. Spotter waved him down.', could: 'Could have hit the spotter or the truck.', fix: 'Ask the operator for a speed sign and a radio call at the corner.', loc: site?.lsd ?? 'Lease road', open: true },
    { d: -6, who: people[1], what: 'Hose fitting on the vac truck let go when pressure came up. Whip check held it.', could: 'Hose could have struck the operator.', fix: 'Replace worn cam-lock gaskets; add fitting check to the pre-trip.', loc: 'Yard', open: false },
  ];
  for (const n of nm) {
    const d = addDays(today, n.d);
    const r = await createForm(env, sys(n.who?.name ?? 'Crew', n.who?.id ?? null), { kind: 'near_miss', form_date: d, happened_at: d + 'T10:40', location: n.loc, data: { what: n.what, could: n.could, immediate: 'Stopped work and talked it through with the crew.', fix: n.fix } }, true);
    await db.prepare(`UPDATE safety_forms SET created_at=?, updated_at=?, status=?, job_id=NULL WHERE id=?`).bind(d + 'T17:00:00Z', d + 'T17:00:00Z', n.open ? 'open' : 'closed', r.id).run();
    if (!n.open) await db.prepare('INSERT INTO safety_actions (id,form_id,what,owner,due_date,done_at,done_by,sample,created_at) VALUES (?,?,?,?,?,?,?,1,?)').bind(nid('sa'), r.id, 'Replace cam-lock gaskets on all vac trucks', 'Shop', addDays(today, -3), addDays(today, -4) + 'T20:00:00Z', 'Shop', d + 'T18:00:00Z').run();
  }
  const d = addDays(today, -12);
  const inc = await createForm(env, sys(people[2]?.name ?? 'Crew', people[2]?.id ?? null), { kind: 'incident', severity: 'first_aid', form_date: d, happened_at: d + 'T14:15', location: site?.lsd ?? 'Wellsite', data: { what: 'Swamper cut the back of a hand on a sharp edge of the tank hatch while closing it.', people: people[4]?.name ?? '', injury: 'Small cut, back of left hand', treatment: 'Cleaned and bandaged on site from the first aid kit. Back to work.', operator_told: 'yes', immediate: 'Taped the hatch edge; reminded crew to wear cut-resistant gloves at hatches.', root_cause: 'Not wearing cut-resistant gloves; burr on the hatch lip.' } }, true);
  await db.prepare(`UPDATE safety_forms SET created_at=?, updated_at=?, status='investigating', customer_id=?, site_id=?, share_customer=1 WHERE id=?`).bind(d + 'T21:00:00Z', d + 'T21:00:00Z', cust?.id ?? null, site?.id ?? null, inc.id).run();
  await db.batch([
    db.prepare('INSERT INTO safety_actions (id,form_id,what,owner,due_date,done_at,done_by,sample,created_at) VALUES (?,?,?,?,?,?,?,1,?)').bind(nid('sa'), inc.id, 'Cut-resistant gloves in every truck', 'Office', addDays(today, -5), addDays(today, -6) + 'T18:00:00Z', 'Office', d + 'T22:00:00Z'),
    db.prepare('INSERT INTO safety_actions (id,form_id,what,owner,due_date,done_at,done_by,sample,created_at) VALUES (?,?,?,?,?,?,?,1,?)').bind(nid('sa'), inc.id, 'Ask the operator to grind the burr off the tank hatch', 'Dispatch', addDays(today, -1), '', '', d + 'T22:00:00Z'),
  ]);
}
export async function clearSampleSafety(db: D1Database) {
  await db.batch([
    db.prepare('DELETE FROM safety_photos WHERE form_id IN (SELECT id FROM safety_forms WHERE sample=1)'),
    db.prepare('DELETE FROM safety_actions WHERE form_id IN (SELECT id FROM safety_forms WHERE sample=1)'),
    db.prepare('DELETE FROM safety_forms WHERE sample=1'), db.prepare('DELETE FROM journeys WHERE sample=1'),
  ]);
}
