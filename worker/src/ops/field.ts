// Field signals (docs/FIELD-SIGNALS-PLAN.md): what physically happened, feeding the job.
// - Clock: Start day / Arrived / Leaving / End day on the phone, one GPS point per tap, drafts the timesheet.
//   Location is only taken on a tap, never in the background, and only after the person has read the policy.
// - Photos: matched to the job the person was booked on at that time; feed the day report.
// - Job story: every record about a job in one list, plus a pinned AI summary where each line cites its entries.
// - Day report: AI drafts it from the day's photos and records; a person approves; the office shares it to the portal.
// - Tags: QR/NFC labels on trucks, trailers, tools, bins and lockboxes; scanning shows the thing and one-tap actions.
// - Inventory: items, stock per place, and every movement, with low-stock flags.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, can, type Tenant } from './tenant';
import { logEvent } from './timeline';
import { localToday } from './sample';
import { utcToLocal, localToUtc } from './safety';
import { km } from './suggest';
import { claude, newMeter } from '../ai';
import { putFile, getFile, fileBase64, fileResponse, isImageDataUrl } from '../files';
import { redraftFromClock } from './timesheets';
import { SAMPLE_PHOTOS } from './field-sample-photos';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const T = (c: Context<Ctx>) => c.get('tenant');
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const fail = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
const local = (t: Tenant, iso: string) => utcToLocal(iso, t.company.timezone);
const FAR_M = 1500;
export const RETAIN_DAYS = 90;

export const field = new Hono<Ctx>();

// ---------------- location policy ----------------
export function locationPolicy(t: Tenant) {
  const custom = str((t.settings as any).locationPolicy, 4000);
  return custom || `${t.company.name} location policy for the Service Road Ops app

What we collect: your phone's location only at the moment you tap Start day, Arrived, Leaving or End day, or attach a photo to a job. Nothing is collected in the background or outside your shift.

Why: to draft your timesheet from when you actually started and finished, to confirm arrival on a lease for lone-worker safety, and to attach photos to the right job.

Who sees it: you see your own taps. The owner, office and dispatch see the time and place of each tap during work. Customers never see it.

How long: exact positions are removed after ${RETAIN_DAYS} days. The times and the timesheet stay with your pay records.

Your choice: you can always enter your hours by hand instead. Questions go to the office.`;
}
async function policyAcked(t: Tenant, userId: string) {
  return !!(await t.db.prepare(`SELECT 1 FROM observations WHERE kind='policy' AND user_id=? LIMIT 1`).bind(userId).first());
}
field.get('/policy', async c => { const t = need(c, 'time.write'); return c.json({ text: locationPolicy(t), acked: await policyAcked(t, c.get('user').id) }); });
field.post('/policy/ack', async c => {
  const t = need(c, 'time.write'); const u = c.get('user');
  if (!(await policyAcked(t, u.id))) await t.db.prepare(`INSERT INTO observations (id,kind,action,at,work_date,person_id,user_id,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(nid('ob'), 'policy', 'ack', nowIso(), localToday(t.company.timezone), t.personId, u.id, 'Read the location policy', nowIso()).run();
  return c.json({ ok: true });
});

// ---------------- clock ----------------
const CLOCK = ['start', 'arrived', 'leaving', 'end'] as const;
const CLOCK_LABEL: Record<string, string> = { start: 'Started the day', arrived: 'Arrived on site', leaving: 'Left site', end: 'Ended the day' };

async function todaysStops(t: Tenant, personId: string, date: string) {
  return (await t.db.prepare(`SELECT b.id booking_id, b.job_id, b.unit_id, b.start_at, b.end_at, j.number, c.name customer, s.name site_name, s.lsd, s.lat, s.lon
    FROM crew cr JOIN bookings b ON b.id=cr.booking_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id
    WHERE cr.person_id=? AND b.kind='job' AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`).bind(personId, date + 'T23:59', date + 'T00:00').all<any>()).results;
}
function clockState(obs: any[]) {
  const last = obs.filter(o => o.kind === 'clock').at(-1);
  if (!last) return 'off';
  return last.action === 'end' ? 'done' : last.action === 'arrived' ? 'on_site' : last.action === 'leaving' ? 'between' : 'on_shift';
}
field.get('/clock', async c => {
  const t = need(c, 'time.write'); const u = c.get('user'); const date = localToday(t.company.timezone);
  if (!t.personId) return c.json({ linked: false, policy: locationPolicy(t), acked: await policyAcked(t, u.id) });
  const [obs, stops] = await Promise.all([
    t.db.prepare(`SELECT id, kind, action, at, job_id, distance_m, note FROM observations WHERE person_id=? AND work_date=? AND kind IN ('clock','photo') ORDER BY at`).bind(t.personId, date).all<any>().then(r => r.results),
    todaysStops(t, t.personId, date),
  ]);
  // People on a journey check in on site through the journey card, so the clock only does Start day and End day.
  const journey = !!(await t.db.prepare(`SELECT 1 FROM journeys WHERE person_id=? AND closed_at='' LIMIT 1`).bind(t.personId).first().catch(() => null));
  return c.json({ linked: true, date, journey, policy: locationPolicy(t), acked: await policyAcked(t, u.id), state: clockState(obs), taps: obs.filter(o => o.kind === 'clock').map(o => ({ ...o, local: local(t, o.at).slice(11, 16), label: CLOCK_LABEL[o.action] })), photos: obs.filter(o => o.kind === 'photo').length, stops: stops.map(s => ({ booking_id: s.booking_id, job_id: s.job_id, number: s.number, customer: s.customer, site: s.lsd || s.site_name, start_at: s.start_at, end_at: s.end_at })) });
});
field.post('/clock', async c => {
  const t = need(c, 'time.write'); const u = c.get('user'); const b = await c.req.json<any>();
  if (!t.personId) throw fail('Your sign-in isn\'t linked to an employee record yet. Ask the office to link it under People.');
  if (!CLOCK.includes(b.action)) throw fail('Unknown clock action.');
  const lat = num(b.lat), lon = num(b.lon), acc = num(b.accuracy);
  if (lat != null && !(await policyAcked(t, u.id))) throw fail('Read the location policy first.', 409);
  const at = nowIso(), date = localToday(t.company.timezone), here = local(t, at);
  const prev = (await t.db.prepare(`SELECT action FROM observations WHERE kind='clock' AND person_id=? AND work_date=? ORDER BY at`).bind(t.personId, date).all<any>()).results.map(r => r.action);
  if (b.action === 'start' && prev.includes('start') && !prev.includes('end')) throw fail('Your day is already started.');
  if (b.action === 'start' && prev.includes('end')) throw fail('You ended your day already. Ask the office to fix the time if that was a mistake.');
  if (b.action !== 'start' && !prev.includes('start')) throw fail('Tap Start day first.');
  if (b.action === 'end' && prev.includes('end')) throw fail('Your day is already ended.');
  const stops = await todaysStops(t, t.personId, date);
  // Which job: the one asked for, else the booking happening now, else the next one, else the last one.
  let stop = stops.find(s => s.booking_id === b.booking_id) ?? stops.find(s => s.start_at <= here && s.end_at >= here) ?? stops.find(s => s.start_at > here) ?? stops.at(-1);
  if (b.action === 'start' || b.action === 'end') stop = b.booking_id ? stop : undefined;
  let dist: number | null = null;
  if (stop && lat != null && lon != null && stop.lat != null) dist = Math.round(km({ lat, lon }, { lat: stop.lat, lon: stop.lon }) * 1000);
  const warn = (b.action === 'arrived' || b.action === 'leaving') && dist != null && dist > FAR_M ? `You're about ${(dist / 1000).toFixed(1)} km from ${stop!.number}'s site. Saved anyway; the office will see the distance.` : '';
  await t.db.prepare(`INSERT INTO observations (id,kind,action,at,work_date,person_id,user_id,job_id,booking_id,unit_id,lat,lon,accuracy,distance_m,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(nid('ob'), 'clock', b.action, at, date, t.personId, u.id, stop?.job_id ?? null, stop?.booking_id ?? null, stop?.unit_id ?? null, lat, lon, acc, dist, str(b.note, 300), at).run();
  const who = t.actor;
  await logEvent(t.db, { kind: 'clock', actor: who, title: `${who}: ${CLOCK_LABEL[b.action].toLowerCase()}${stop && (b.action === 'arrived' || b.action === 'leaving') ? ` at ${stop.number}` : ''} · ${here.slice(11, 16)}`, body: dist != null ? `${dist < 1000 ? `${dist} m` : `${(dist / 1000).toFixed(1)} km`} from the booked site${warn ? ' (far)' : ''}` : lat == null ? 'No location (entered without GPS)' : '', links: [['person', t.personId], ['job', stop?.job_id], ['unit', stop?.unit_id]] });
  const redrafted = await redraftFromClock(t, t.personId, date);
  return c.json({ ok: true, warn, redrafted });
});

// ---------------- photos ----------------
field.post('/photos', async c => {
  const t = need(c, 'tickets.write'); const u = c.get('user'); const b = await c.req.json<any>();
  if (!isImageDataUrl(b.data)) throw fail('Send a JPEG, PNG or WebP photo under about 4 MB.');
  const at = str(b.taken_at, 40) && Number.isFinite(Date.parse(b.taken_at)) && Math.abs(Date.parse(b.taken_at) - Date.now()) < 7 * 86400_000 ? new Date(b.taken_at).toISOString() : nowIso();
  const lat = num(b.lat), lon = num(b.lon); const here = local(t, at); const date = here.slice(0, 10);
  let job_id: string | null = null, booking_id: string | null = null, matched = 'none';
  if (b.job_id) {
    const j = await t.db.prepare('SELECT id FROM jobs WHERE id=?').bind(b.job_id).first<any>(); if (!j) throw fail('Job not found', 404);
    job_id = j.id; matched = 'chosen';
  } else if (t.personId) {
    const stops = await todaysStops(t, t.personId, date);
    const now = stops.find(s => s.start_at <= here && s.end_at >= here);
    if (now) { job_id = now.job_id; booking_id = now.booking_id; matched = 'booking'; }
    else if (lat != null && lon != null) {
      const near = stops.filter(s => s.lat != null).map(s => ({ s, d: km({ lat, lon }, { lat: s.lat, lon: s.lon }) })).sort((a, z) => a.d - z.d)[0];
      if (near && near.d < 2) { job_id = near.s.job_id; booking_id = near.s.booking_id; matched = 'site'; }
    }
  }
  if (t.role === 'field' && job_id && !(await onJob(t, job_id))) throw fail('You can only add photos to your own jobs.', 403);
  const file_id = await putFile(c.env, t.db, b.data);
  const id = nid('jp');
  await t.db.prepare(`INSERT INTO job_photos (id,job_id,booking_id,file_id,person_id,author,taken_at,work_date,lat,lon,caption,matched_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, job_id, booking_id, file_id, t.personId, t.actor, at, date, lat, lon, str(b.caption, 300), matched, nowIso()).run();
  await t.db.prepare(`INSERT INTO observations (id,kind,action,at,work_date,person_id,user_id,job_id,booking_id,lat,lon,data,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(nid('ob'), 'photo', 'add', at, date, t.personId, u.id, job_id, booking_id, lat, lon, JSON.stringify({ photo_id: id }), nowIso()).run();
  return c.json({ id, job_id, matched });
});
async function onJob(t: Tenant, jobId: string) {
  if (!t.personId) return false;
  return !!(await t.db.prepare('SELECT 1 FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE cr.person_id=? AND b.job_id=? LIMIT 1').bind(t.personId, jobId).first());
}
field.get('/photos', async c => {
  const t = need(c, 'ops.read'); const job = c.req.query('job_id') ?? '';
  const rows = (await t.db.prepare(`SELECT id, job_id, file_id, author, taken_at, work_date, caption, matched_by FROM job_photos WHERE job_id=? ORDER BY taken_at`).bind(job).all<any>()).results;
  return c.json({ photos: rows.map(r => ({ ...r, local: local(t, r.taken_at) })) });
});
field.patch('/photos/:id', async c => {
  const t = need(c, 'tickets.write'); const b = await c.req.json<any>();
  const p = await t.db.prepare('SELECT * FROM job_photos WHERE id=?').bind(c.req.param('id')).first<any>(); if (!p) throw fail('Photo not found', 404);
  if (t.role === 'field' && p.person_id !== t.personId) throw fail('You can only change your own photos.', 403);
  if ('job_id' in b && b.job_id && !(await t.db.prepare('SELECT 1 FROM jobs WHERE id=?').bind(b.job_id).first())) throw fail('Job not found', 404);
  await t.db.prepare('UPDATE job_photos SET caption=COALESCE(?,caption), job_id=COALESCE(?,job_id), matched_by=CASE WHEN ? IS NULL THEN matched_by ELSE \'chosen\' END WHERE id=?').bind('caption' in b ? str(b.caption, 300) : null, b.job_id || null, b.job_id || null, p.id).run();
  return c.json({ ok: true });
});
/** Photo bytes. Staff only; customers get photos through shared reports (portal route). */
field.get('/files/:id', async c => {
  const t = need(c, 'ops.read'); const f = await getFile(c.env, t.db, c.req.param('id'));
  if (!f) throw fail('Not found', 404); return fileResponse(f);
});

// ---------------- job story ----------------
type Entry = { id: string; at: string; cat: 'work' | 'people' | 'field' | 'money' | 'safety'; kind: string; title: string; body?: string; actor?: string; file_id?: string; href?: string };
const CAT: Record<string, Entry['cat']> = { ticket: 'money', invoice: 'money', billing: 'money', safety: 'safety', incident: 'safety', clock: 'field', scan: 'field', photo: 'field', journey: 'field', note: 'people', comment: 'people' };

export async function jobStory(t: Tenant, jobId: string): Promise<{ job: any; entries: Entry[] }> {
  const job = await t.db.prepare(`SELECT j.id, j.number, j.title, j.status, j.req_date, j.customer_id, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.id=? OR j.number=?`).bind(jobId, jobId).first<any>();
  if (!job) throw fail('Job not found', 404);
  const money = can(t.role, 'billing'), fieldRole = t.role === 'field';
  const [events, comments, photos, tickets, forms, journeys, invoices] = await Promise.all([
    t.db.prepare(`SELECT e.id, e.at, e.kind, e.title, e.body, e.actor FROM event_links l JOIN events e ON e.id=l.event_id WHERE l.entity='job' AND l.entity_id=? ORDER BY e.at`).bind(job.id).all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, author, author_role, body, photo, visibility, created_at FROM comments WHERE entity='job' AND entity_id=? AND deleted=0 ORDER BY created_at`).bind(job.id).all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, file_id, author, taken_at, caption FROM job_photos WHERE job_id=? ORDER BY taken_at`).bind(job.id).all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, number, status, total, signed_name, signed_at, work_date, start_at, end_at, created_at, updated_at FROM field_tickets WHERE job_id=? AND status<>'void'`).bind(job.id).all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, number, kind, title, severity, author, form_date, created_at FROM safety_forms WHERE job_id=?`).bind(job.id).all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, name, status, depart_at, arrived_at, left_at, closed_at FROM journeys WHERE job_id=?`).bind(job.id).all<any>().then(r => r.results).catch(() => [] as any[]),
    money ? t.db.prepare(`SELECT DISTINCT i.id, i.number, i.status, i.total, i.issue_date, i.paid_at, i.created_at FROM invoices i JOIN field_tickets f ON f.invoice_id=i.id WHERE f.job_id=?`).bind(job.id).all<any>().then(r => r.results) : Promise.resolve([] as any[]),
  ]);
  const out: Entry[] = [];
  // Ticket and invoice events are covered by their own entries below; skip their money lines for roles that can't see money.
  for (const e of events) {
    const cat = CAT[e.kind] ?? (/ticket|invoice|paid|billed/i.test(e.title) ? 'money' : /flha|hazard|incident|near miss|safety/i.test(e.title) ? 'safety' : 'work');
    if (cat === 'money' && !money && /\$\d/.test(`${e.title} ${e.body}`)) continue;
    out.push({ id: `e${e.id}`, at: e.at, cat, kind: e.kind, title: e.title, body: e.body || undefined, actor: e.actor || undefined });
  }
  for (const m of comments) {
    let vis: string[] = []; try { vis = JSON.parse(m.visibility || '[]'); } catch { /* */ }
    if (t.role !== 'owner' && !vis.includes(t.role)) continue;
    out.push({ id: `c${m.id}`, at: m.created_at, cat: 'people', kind: 'comment', title: `${m.author}${m.author_role ? ` (${m.author_role})` : ''}`, body: m.body || (m.photo ? 'Photo' : '') });
  }
  for (const p of photos) out.push({ id: `p${p.id}`, at: p.taken_at, cat: 'field', kind: 'photo', title: `Photo by ${p.author || 'crew'}`, body: p.caption || undefined, file_id: p.file_id });
  for (const tk of tickets) {
    out.push({ id: `t${tk.id}`, at: tk.created_at, cat: 'money', kind: 'ticket', title: `Field ticket ${tk.number} ${tk.status}`, body: `${tk.start_at?.slice(11, 16) ?? ''}–${tk.end_at?.slice(11, 16) ?? ''} on ${tk.work_date}${money || !fieldRole ? ` · $${Math.round(tk.total).toLocaleString('en-CA')}` : ''}`, href: `/tickets/${tk.id}` });
    if (tk.signed_at) out.push({ id: `ts${tk.id}`, at: tk.signed_at.length === 16 ? tk.signed_at + ':00.000Z' : tk.signed_at, cat: 'money', kind: 'ticket', title: `${tk.number} signed by ${tk.signed_name || 'the customer'}`, href: `/tickets/${tk.id}` });
  }
  for (const f of forms) out.push({ id: `s${f.id}`, at: f.created_at, cat: 'safety', kind: 'safety', title: `${f.kind === 'flha' ? 'Hazard assessment' : f.kind === 'incident' ? 'Incident report' : f.kind === 'near_miss' ? 'Near miss' : 'Safety form'} ${f.number}${f.title ? `: ${f.title}` : ''}`, body: f.author ? `by ${f.author}` : undefined, href: `/safety/${f.id}` });
  for (const j of journeys) {
    if (j.depart_at) out.push({ id: `jd${j.id}`, at: j.depart_at, cat: 'field', kind: 'journey', title: `${j.name} left for site` });
    if (j.arrived_at) out.push({ id: `ja${j.id}`, at: j.arrived_at, cat: 'field', kind: 'journey', title: `${j.name} checked in on site` });
    if (j.closed_at) out.push({ id: `jc${j.id}`, at: j.closed_at, cat: 'field', kind: 'journey', title: `${j.name} back safe` });
  }
  for (const i of invoices) {
    out.push({ id: `i${i.id}`, at: i.created_at, cat: 'money', kind: 'invoice', title: `Invoice ${i.number} ${i.status}`, body: `$${Math.round(i.total).toLocaleString('en-CA')} · issued ${i.issue_date}`, href: `/invoices/${i.id}` });
    if (i.paid_at) out.push({ id: `ip${i.id}`, at: i.paid_at.length === 10 ? i.paid_at + 'T20:00:00.000Z' : i.paid_at, cat: 'money', kind: 'invoice', title: `Invoice ${i.number} paid` });
  }
  out.sort((a, z) => a.at.localeCompare(z.at));
  return { job, entries: out };
}
field.get('/jobs/:id/story', async c => {
  const t = need(c, 'ops.read'); const { job, entries } = await jobStory(t, c.req.param('id'));
  const s = await t.db.prepare('SELECT lines, entries, created_by, created_at FROM job_summaries WHERE id=?').bind(job.id).first<any>();
  const reports = (await t.db.prepare('SELECT id, work_date, status, title FROM job_reports WHERE job_id=? ORDER BY work_date DESC').bind(job.id).all<any>()).results;
  const ids = new Set(entries.map(e => e.id));
  const summary = s ? { lines: (JSON.parse(s.lines) as any[]).map(l => ({ text: l.text, cites: (l.cites ?? []).filter((x: string) => ids.has(x)) })), stale: s.entries !== entries.length, created_by: s.created_by, created_at: s.created_at } : null;
  return c.json({ job, entries: entries.map(e => ({ ...e, local: local(t, e.at) })), summary, reports });
});
const brief = (t: Tenant) => (e: Entry) => `[${e.id}] ${local(t, e.at).slice(0, 16).replace('T', ' ')} ${e.cat}: ${e.title}${e.body ? ` — ${e.body.slice(0, 220)}` : ''}`;
field.post('/jobs/:id/summary', async c => {
  const t = need(c, 'ops.read'); const { job, entries } = await jobStory(t, c.req.param('id'));
  if (!entries.length) throw fail('Nothing on this job yet to sum up.');
  const recent = entries.slice(-160);
  const meter = newMeter();
  const r = await claude(c.env, meter, 'sr-haiku', {
    max_tokens: 900,
    system: 'You sum up one job for an oilfield services office in plain operator language. Use only the entries given. 3 to 6 short lines: where the job stands now, what happened in order, and anything that needs a person (unsigned ticket, far-from-site clock tap, missing hazard assessment, unpaid invoice). Every line must cite the entry ids it came from. No emoji, no guessing, never use he or she for people; use names.',
    tools: [{ name: 'summary', description: 'The job summary', input_schema: { type: 'object', properties: { lines: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } } }, required: ['text', 'cites'] } } }, required: ['lines'] } }],
    tool_choice: { type: 'tool', name: 'summary' },
    messages: [{ role: 'user', content: `Job ${job.number} for ${job.customer}: ${job.title}. Status: ${job.status}. Times are local (${t.company.timezone}).\n\nEntries:\n${recent.map(brief(t)).join('\n')}` }],
  });
  const x = r.content.find((p: any) => p.type === 'tool_use')?.input;
  const ids = new Set(entries.map(e => e.id));
  const lines = (x?.lines ?? []).slice(0, 8).map((l: any) => ({ text: str(l.text, 700), cites: (Array.isArray(l.cites) ? l.cites : []).map(String).filter((i: string) => ids.has(i)).slice(0, 8) })).filter((l: any) => l.text);
  if (!lines.length) throw fail('The summary came back empty. Try again.');
  await t.db.prepare('INSERT OR REPLACE INTO job_summaries (id,lines,entries,created_by,created_at) VALUES (?,?,?,?,?)').bind(job.id, JSON.stringify(lines), entries.length, t.actor, nowIso()).run();
  return c.json({ lines, cost: Math.round(meter.usd * 10000) / 10000 });
});

// ---------------- day report ----------------
field.post('/jobs/:id/report', async c => {
  const t = need(c, 'tickets.write'); const b = await c.req.json<any>().catch(() => ({}));
  const { job, entries } = await jobStory(t, c.req.param('id'));
  if (t.role === 'field' && !(await onJob(t, job.id))) throw fail('You can only draft reports for your own jobs.', 403);
  const date = DAY.test(b.date ?? '') ? b.date : localToday(t.company.timezone);
  const dayEntries = entries.filter(e => local(t, e.at).slice(0, 10) === date && e.cat !== 'money');
  const photos = (await t.db.prepare('SELECT id, file_id, caption, taken_at, author FROM job_photos WHERE job_id=? AND work_date=? ORDER BY taken_at LIMIT 8').bind(job.id, date).all<any>()).results;
  if (!photos.length && !dayEntries.length) throw fail(`Nothing recorded on ${job.number} for ${date} yet. Add photos from the job or My day first.`);
  const tk = await t.db.prepare(`SELECT number, description, start_at, end_at, crew FROM field_tickets WHERE job_id=? AND work_date=? AND status<>'void' LIMIT 1`).bind(job.id, date).first<any>();
  const content: any[] = [];
  for (const p of photos) {
    const f = await fileBase64(c.env, t.db, p.file_id); if (!f) continue;
    content.push({ type: 'text', text: `Photo ${p.id} at ${local(t, p.taken_at).slice(11, 16)} by ${p.author || 'crew'}${p.caption ? `, caption: "${p.caption}"` : ''}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } });
  }
  content.push({ type: 'text', text: `Job ${job.number} for ${job.customer}: ${job.title}. Day: ${date}.\n${tk ? `Field ticket ${tk.number}: ${tk.start_at.slice(11, 16)}–${tk.end_at.slice(11, 16)}. Description: ${tk.description}\n` : 'No field ticket yet.\n'}Records that day (local times):\n${dayEntries.map(brief(t)).join('\n') || 'none'}\n\nWrite the day's job report for the customer and call the report tool once.` });
  const meter = newMeter();
  const r = await claude(c.env, meter, 'sr-opus', {
    max_tokens: 2000,
    system: 'You draft a daily job report an oilfield services company sends its customer. Plain, factual operator language; no sales talk; no emoji. Only state what the photos and records show. Each section is 1 to 3 sentences, in time order, and lists the photo ids it shows and the record ids it relies on. Add flags for anything a person should check before it goes out: work in the photos that the ticket doesn\'t mention or the reverse, missing hazard assessment, photos that don\'t look like this job. Never name a person with he or she. Always answer by calling the report tool exactly once.',
    tools: [{ name: 'report', description: 'The draft day report', input_schema: { type: 'object', properties: { title: { type: 'string' }, sections: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, photos: { type: 'array', items: { type: 'string' } }, cites: { type: 'array', items: { type: 'string' } } }, required: ['text'] } }, flags: { type: 'array', items: { type: 'string' } } }, required: ['title', 'sections'] } }],
    tool_choice: { type: 'auto' },
    messages: [{ role: 'user', content }],
  });
  const x = r.content.find((p: any) => p.type === 'tool_use')?.input;
  if (!x) throw fail('The report didn\'t come back. Try again.');
  const pids = new Set(photos.map(p => p.id)), eids = new Set(dayEntries.map(e => e.id));
  const sections = (x.sections ?? []).slice(0, 12).map((s: any) => ({ text: str(s.text, 800), photos: (s.photos ?? []).map(String).filter((i: string) => pids.has(i)), cites: (s.cites ?? []).map(String).filter((i: string) => eids.has(i)) })).filter((s: any) => s.text);
  const flags = (x.flags ?? []).map((f: any) => str(f, 300)).filter(Boolean).slice(0, 8);
  const old = await t.db.prepare(`SELECT id FROM job_reports WHERE job_id=? AND work_date=? AND status='draft'`).bind(job.id, date).first<any>();
  const id = old?.id ?? nid('jr'); const now = nowIso();
  if (old) await t.db.prepare('UPDATE job_reports SET title=?, sections=?, flags=?, created_by=?, updated_at=? WHERE id=?').bind(str(x.title, 160), JSON.stringify(sections), JSON.stringify(flags), t.actor, now, id).run();
  else await t.db.prepare('INSERT INTO job_reports (id,job_id,work_date,status,title,sections,flags,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(id, job.id, date, 'draft', str(x.title, 160), JSON.stringify(sections), JSON.stringify(flags), t.actor, now, now).run();
  await logEvent(t.db, { kind: 'report', actor: t.actor, title: `Day report drafted for ${job.number} (${date})`, body: `${sections.length} sections, ${photos.length} photos${flags.length ? `, ${flags.length} to check` : ''}`, links: [['job', job.id], ['customer', job.customer_id]] });
  return c.json({ id, cost: Math.round(meter.usd * 10000) / 10000 });
});
async function reportFor(t: Tenant, id: string) {
  const r = await t.db.prepare('SELECT r.*, j.number, j.title job_title, j.customer_id, c.name customer FROM job_reports r JOIN jobs j ON j.id=r.job_id JOIN customers c ON c.id=j.customer_id WHERE r.id=?').bind(id).first<any>();
  if (!r) throw fail('Report not found', 404);
  const photos = (await t.db.prepare('SELECT id, file_id, caption, taken_at, author FROM job_photos WHERE job_id=? AND work_date=? ORDER BY taken_at').bind(r.job_id, r.work_date).all<any>()).results;
  return { ...r, sections: JSON.parse(r.sections || '[]'), flags: JSON.parse(r.flags || '[]'), photos: photos.map(p => ({ ...p, local: local(t, p.taken_at).slice(11, 16) })) };
}
field.get('/reports/:id', async c => { const t = need(c, 'ops.read'); return c.json(await reportFor(t, c.req.param('id'))); });
field.patch('/reports/:id', async c => {
  const t = need(c, 'tickets.write'); const r = await reportFor(t, c.req.param('id')); const b = await c.req.json<any>();
  if (r.status === 'shared') throw fail('This report is already with the customer.');
  const sections = Array.isArray(b.sections) ? b.sections.slice(0, 12).map((s: any, i: number) => ({ text: str(s.text, 800), photos: r.sections[i]?.photos ?? [], cites: r.sections[i]?.cites ?? [] })).filter((s: any) => s.text) : r.sections;
  await t.db.prepare(`UPDATE job_reports SET title=?, sections=?, status='draft', approved_by='', approved_at='', updated_at=? WHERE id=?`).bind(str(b.title ?? r.title, 160), JSON.stringify(sections), nowIso(), r.id).run();
  return c.json({ ok: true });
});
field.post('/reports/:id/approve', async c => {
  const t = need(c, 'tickets.write'); const r = await reportFor(t, c.req.param('id'));
  if (t.role === 'field' && !(await onJob(t, r.job_id))) throw fail('You can only approve reports for your own jobs.', 403);
  if (r.status !== 'draft') throw fail('Only drafts can be approved.');
  await t.db.prepare(`UPDATE job_reports SET status='approved', approved_by=?, approved_at=?, updated_at=? WHERE id=?`).bind(t.actor, nowIso(), nowIso(), r.id).run();
  await logEvent(t.db, { kind: 'report', actor: t.actor, title: `Day report for ${r.number} (${r.work_date}) checked by ${t.actor}`, links: [['job', r.job_id]] });
  return c.json({ ok: true });
});
field.post('/reports/:id/share', async c => {
  const t = need(c, 'jobs.write'); const r = await reportFor(t, c.req.param('id'));
  if (r.status !== 'approved') throw fail('The crew lead or office checks the report before it goes to the customer.');
  await t.db.prepare(`UPDATE job_reports SET status='shared', shared_by=?, shared_at=?, updated_at=? WHERE id=?`).bind(t.actor, nowIso(), nowIso(), r.id).run();
  await logEvent(t.db, { kind: 'report', actor: t.actor, title: `Day report for ${r.number} (${r.work_date}) shared with ${r.customer}`, body: 'Now in their portal', links: [['job', r.job_id], ['customer', r.customer_id]] });
  return c.json({ ok: true });
});

// ---------------- portal: shared reports only ----------------
export const portalReports = new Hono<Ctx>();
portalReports.get('/', async c => {
  const t = need(c, 'portal');
  const rows = (await t.db.prepare(`SELECT r.id, r.work_date, r.title, j.number FROM job_reports r JOIN jobs j ON j.id=r.job_id WHERE r.status='shared' AND j.customer_id=? ORDER BY r.work_date DESC LIMIT 60`).bind(t.customerId).all<any>()).results;
  return c.json({ reports: rows });
});
portalReports.get('/:id', async c => {
  const t = need(c, 'portal'); const r = await reportFor(t, c.req.param('id'));
  if (r.status !== 'shared' || r.customer_id !== t.customerId) throw fail('Report not found', 404);
  const used = new Set(r.sections.flatMap((s: any) => s.photos));
  return c.json({ id: r.id, number: r.number, job_title: r.job_title, work_date: r.work_date, title: r.title, shared_at: r.shared_at, sections: r.sections.map((s: any) => ({ text: s.text, photos: s.photos })), photos: r.photos.filter((p: any) => used.has(p.id)).map((p: any) => ({ id: p.id, caption: p.caption, local: p.local })) });
});
portalReports.get('/:id/photo/:pid', async c => {
  const t = need(c, 'portal'); const r = await reportFor(t, c.req.param('id'));
  if (r.status !== 'shared' || r.customer_id !== t.customerId) throw fail('Not found', 404);
  const p = r.photos.find((x: any) => x.id === c.req.param('pid')); if (!p || !r.sections.some((s: any) => s.photos.includes(p.id))) throw fail('Not found', 404);
  const f = await getFile(c.env, t.db, p.file_id); if (!f) throw fail('Not found', 404); return fileResponse(f);
});

// ---------------- tags (QR / NFC) ----------------
const KINDS = ['unit', 'trailer', 'tool', 'bin', 'lockbox', 'location'];
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map(x => CODE_CHARS[x % CODE_CHARS.length]).join('');
field.get('/assets', async c => {
  const t = need(c, 'ops.read');
  const rows = (await t.db.prepare(`SELECT a.*, p.name holder, j.number job_number, u.unit_no, h.name home FROM assets a LEFT JOIN people p ON p.id=a.holder_person_id LEFT JOIN jobs j ON j.id=a.job_id LEFT JOIN units u ON u.id=a.unit_id LEFT JOIN assets h ON h.id=a.home_id WHERE a.status<>'retired' ORDER BY CASE a.status WHEN 'problem' THEN 0 WHEN 'out' THEN 1 ELSE 2 END, CASE a.kind WHEN 'trailer' THEN 0 WHEN 'tool' THEN 1 WHEN 'lockbox' THEN 2 WHEN 'unit' THEN 3 WHEN 'bin' THEN 4 ELSE 5 END, a.name`).all<any>()).results;
  return c.json({ assets: rows });
});
field.post('/assets', async c => {
  const t = need(c, 'fleet.write'); const b = await c.req.json<any>();
  const name = str(b.name, 120); if (!name) throw fail('Name it.');
  const kind = KINDS.includes(b.kind) ? b.kind : 'tool';
  const id = nid('as'); const now = nowIso(); let code = newCode();
  for (let i = 0; i < 5 && await t.db.prepare('SELECT 1 FROM assets WHERE code=?').bind(code).first(); i++) code = newCode();
  await t.db.prepare('INSERT INTO assets (id,code,kind,name,unit_id,home_id,status,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(id, code, kind, name, b.unit_id || null, b.home_id || null, 'in', str(b.notes, 500), now, now).run();
  return c.json({ id, code });
});
/** Every fleet unit without a label gets one. */
field.post('/assets/label-fleet', async c => {
  const t = need(c, 'fleet.write');
  const units = (await t.db.prepare(`SELECT u.id, u.unit_no FROM units u WHERE u.status<>'retired' AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.unit_id=u.id)`).all<any>()).results;
  const now = nowIso();
  for (const u of units) await t.db.prepare('INSERT INTO assets (id,code,kind,name,unit_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').bind(nid('as'), newCode(), 'unit', u.unit_no, u.id, 'in', now, now).run();
  return c.json({ added: units.length });
});
async function assetByCode(t: Tenant, code: string) {
  const a = await t.db.prepare(`SELECT a.*, p.name holder, j.number job_number, u.unit_no, u.status unit_status, h.name home FROM assets a LEFT JOIN people p ON p.id=a.holder_person_id LEFT JOIN jobs j ON j.id=a.job_id LEFT JOIN units u ON u.id=a.unit_id LEFT JOIN assets h ON h.id=a.home_id WHERE a.code=?`).bind(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).first<any>();
  if (!a) throw fail('No tag with that code here. It may belong to another company.', 404); return a;
}
field.get('/t/:code', async c => {
  const t = need(c, 'ops.read'); const a = await assetByCode(t, c.req.param('code')); const date = localToday(t.company.timezone);
  const [history, stops, items] = await Promise.all([
    t.db.prepare(`SELECT o.action, o.at, o.note, p.name person, j.number job_number FROM observations o LEFT JOIN people p ON p.id=o.person_id LEFT JOIN jobs j ON j.id=o.job_id WHERE o.kind='scan' AND o.asset_id=? AND o.action<>'view' ORDER BY o.at DESC LIMIT 15`).bind(a.id).all<any>().then(r => r.results),
    t.personId ? todaysStops(t, t.personId, date) : Promise.resolve([] as any[]),
    a.kind === 'bin' || a.kind === 'location' ? t.db.prepare(`SELECT i.id, i.name, i.uom, i.min_qty, s.qty FROM stock s JOIN items i ON i.id=s.item_id WHERE s.place_id=? ORDER BY i.name`).bind(a.id).all<any>().then(r => r.results) : Promise.resolve([] as any[]),
  ]);
  await t.db.prepare(`INSERT INTO observations (id,kind,action,at,work_date,person_id,user_id,asset_id,unit_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(nid('ob'), 'scan', 'view', nowIso(), date, t.personId, c.get('user').id, a.id, a.unit_id, nowIso()).run();
  return c.json({ asset: a, history: history.map(h => ({ ...h, local: local(t, h.at) })), my_jobs: stops.filter(s => s.job_id).map(s => ({ job_id: s.job_id, number: s.number, customer: s.customer, site: s.lsd || s.site_name })), items });
});
const SCAN_LABEL: Record<string, string> = { take: 'taken', return: 'returned', problem: 'reported a problem with', note: 'added a note to' };
field.post('/t/:code', async c => {
  const t = need(c, 'tickets.write'); const a = await assetByCode(t, c.req.param('code')); const b = await c.req.json<any>();
  const action = String(b.action); if (!['take', 'return', 'problem', 'note'].includes(action)) throw fail('Unknown action.');
  const note = str(b.note, 500); if ((action === 'problem' || action === 'note') && !note) throw fail('Say what\'s wrong.');
  let job: any = null;
  if (action === 'take' && b.job_id) { job = await t.db.prepare('SELECT id, number FROM jobs WHERE id=?').bind(b.job_id).first<any>(); if (!job) throw fail('Job not found', 404); }
  const now = nowIso(); const date = localToday(t.company.timezone);
  if (action === 'take') await t.db.prepare(`UPDATE assets SET status='out', holder_person_id=?, job_id=?, out_at=?, updated_at=? WHERE id=?`).bind(t.personId, job?.id ?? null, now, now, a.id).run();
  if (action === 'return') await t.db.prepare(`UPDATE assets SET status=CASE WHEN status='problem' THEN 'problem' ELSE 'in' END, holder_person_id=NULL, job_id=NULL, out_at='', updated_at=? WHERE id=?`).bind(now, a.id).run();
  if (action === 'problem') await t.db.prepare(`UPDATE assets SET status='problem', notes=?, updated_at=? WHERE id=?`).bind(note, now, a.id).run();
  await t.db.prepare(`INSERT INTO observations (id,kind,action,at,work_date,person_id,user_id,asset_id,unit_id,job_id,lat,lon,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(nid('ob'), 'scan', action, now, date, t.personId, c.get('user').id, a.id, a.unit_id, job?.id ?? a.job_id ?? null, num(b.lat), num(b.lon), note, now).run();
  await logEvent(t.db, { kind: 'scan', actor: t.actor, title: `${t.actor} ${SCAN_LABEL[action]} ${a.name}${job ? ` for ${job.number}` : ''}`, body: note || undefined, links: [['job', job?.id ?? (action === 'return' ? a.job_id : null)], ['unit', a.unit_id], ['person', t.personId]] });
  return c.json({ ok: true });
});

// ---------------- inventory ----------------
field.get('/items', async c => {
  const t = need(c, 'ops.read');
  const [items, stock, places, moves] = await Promise.all([
    t.db.prepare('SELECT * FROM items ORDER BY name').all<any>().then(r => r.results),
    t.db.prepare('SELECT item_id, place_id, qty, counted_at FROM stock').all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, name, kind FROM assets WHERE kind IN ('location','bin') AND status<>'retired' UNION ALL SELECT id, unit_no name, 'unit' kind FROM units WHERE status<>'retired' ORDER BY kind, name`).all<any>().then(r => r.results),
    t.db.prepare(`SELECT m.*, i.name item, j.number job_number FROM stock_moves m JOIN items i ON i.id=m.item_id LEFT JOIN jobs j ON j.id=m.job_id ORDER BY m.at DESC LIMIT 40`).all<any>().then(r => r.results),
  ]);
  const name = new Map(places.map(p => [p.id, p.name]));
  return c.json({
    items: items.map(i => { const st = stock.filter(s => s.item_id === i.id && s.qty !== 0); const total = st.reduce((s, x) => s + x.qty, 0); return { ...i, total, low: i.min_qty > 0 && total <= i.min_qty, stock: st.map(s => ({ place_id: s.place_id, place: name.get(s.place_id) ?? s.place_id, qty: s.qty, counted_at: s.counted_at })) }; }),
    places, moves: moves.map(m => ({ ...m, from: m.from_place ? name.get(m.from_place) ?? m.from_place : null, to: m.to_place ? name.get(m.to_place) ?? m.to_place : null, local: local(t, m.at) })),
    canEdit: can(t.role, 'fleet.write') || can(t.role, 'billing'),
  });
});
field.post('/items', async c => {
  const t = c.get('tenant'); if (!can(t.role, 'fleet.write') && !can(t.role, 'billing')) throw fail('Only the owner, dispatch and office add items.', 403);
  const b = await c.req.json<any>(); const name = str(b.name, 120); if (!name) throw fail('Name the item.');
  const id = nid('it'); const now = nowIso();
  await t.db.prepare('INSERT INTO items (id,sku,name,uom,min_qty,reorder_qty,unit_cost,supplier,bin_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(id, str(b.sku, 40), name, str(b.uom, 20) || 'each', num(b.min_qty) ?? 0, num(b.reorder_qty) ?? 0, num(b.unit_cost) ?? 0, str(b.supplier, 120), b.bin_id || null, now, now).run();
  return c.json({ id });
});
async function addStock(db: D1Database, item: string, place: string, delta: number, counted?: string) {
  const id = `${item}|${place}`;
  const cur = await db.prepare('SELECT qty FROM stock WHERE id=?').bind(id).first<any>();
  if (cur) await db.prepare('UPDATE stock SET qty=?, counted_at=COALESCE(?,counted_at) WHERE id=?').bind(Math.round((cur.qty + delta) * 100) / 100, counted ?? null, id).run();
  else await db.prepare('INSERT INTO stock (id,item_id,place_id,qty,counted_at) VALUES (?,?,?,?,?)').bind(id, item, place, delta, counted ?? '').run();
}
field.post('/items/:id/move', async c => {
  const t = need(c, 'tickets.write'); const b = await c.req.json<any>();
  const it = await t.db.prepare('SELECT * FROM items WHERE id=?').bind(c.req.param('id')).first<any>(); if (!it) throw fail('Item not found', 404);
  const kind = String(b.kind); if (!['receive', 'move', 'use', 'count'].includes(kind)) throw fail('Unknown movement.');
  if ((kind === 'receive' || kind === 'count') && t.role === 'field') throw fail('Receiving and counts are done by the office or dispatch.', 403);
  const qty = num(b.qty); if (qty == null || qty < 0 || (kind !== 'count' && qty === 0)) throw fail('Enter a quantity.');
  const from = b.from || null, to = b.to || null; const now = nowIso();
  let job: any = null; if (b.job_id) { job = await t.db.prepare('SELECT id, number, customer_id FROM jobs WHERE id=?').bind(b.job_id).first<any>(); if (!job) throw fail('Job not found', 404); }
  let moved = qty;
  if (kind === 'receive') { if (!to) throw fail('Where did it go?'); await addStock(t.db, it.id, to, qty); }
  if (kind === 'move') { if (!from || !to || from === to) throw fail('Pick where it came from and where it went.'); await addStock(t.db, it.id, from, -qty); await addStock(t.db, it.id, to, qty); }
  if (kind === 'use') { if (!from) throw fail('Where did it come from?'); if (!job) throw fail('Which job was it used on?'); await addStock(t.db, it.id, from, -qty); }
  if (kind === 'count') { if (!to) throw fail('Which place did you count?'); const cur = await t.db.prepare('SELECT qty FROM stock WHERE id=?').bind(`${it.id}|${to}`).first<any>(); moved = qty - (cur?.qty ?? 0); await addStock(t.db, it.id, to, moved, now); }
  await t.db.prepare('INSERT INTO stock_moves (id,item_id,from_place,to_place,qty,job_id,person_id,kind,actor,note,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(nid('sm'), it.id, kind === 'count' ? null : from, kind === 'use' ? null : to, moved, job?.id ?? null, t.personId, kind, t.actor, str(b.note, 300), now).run();
  if (kind === 'use' && job) await logEvent(t.db, { kind: 'stock', actor: t.actor, title: `${qty} ${it.uom} ${it.name} used on ${job.number}`, body: it.unit_cost && can(t.role, 'billing') ? `$${Math.round(qty * it.unit_cost).toLocaleString('en-CA')} at cost` : undefined, links: [['job', job.id], ['customer', job.customer_id]] });
  const total = (await t.db.prepare('SELECT COALESCE(SUM(qty),0) n FROM stock WHERE item_id=?').bind(it.id).first<any>())?.n ?? 0;
  return c.json({ ok: true, total, low: it.min_qty > 0 && total <= it.min_qty });
});

/** For Home and Ask: what the field signals say today. */
export async function fieldFacts(t: Tenant) {
  const date = localToday(t.company.timezone);
  const [taps, far, out, problems, low, drafts] = await Promise.all([
    t.db.prepare(`SELECT COUNT(DISTINCT person_id) n FROM observations WHERE kind='clock' AND work_date=?`).bind(date).first<any>(),
    t.db.prepare(`SELECT o.distance_m, p.name, j.number FROM observations o LEFT JOIN people p ON p.id=o.person_id LEFT JOIN jobs j ON j.id=o.job_id WHERE o.kind='clock' AND o.work_date=? AND o.distance_m > ?`).bind(date, FAR_M).all<any>().then(r => r.results),
    t.db.prepare(`SELECT a.name, p.name holder, j.number job FROM assets a LEFT JOIN people p ON p.id=a.holder_person_id LEFT JOIN jobs j ON j.id=a.job_id WHERE a.status='out' AND a.kind<>'unit'`).all<any>().then(r => r.results),
    t.db.prepare(`SELECT name, notes FROM assets WHERE status='problem'`).all<any>().then(r => r.results),
    t.db.prepare(`SELECT i.name, i.min_qty, i.uom, COALESCE((SELECT SUM(qty) FROM stock s WHERE s.item_id=i.id),0) total FROM items i WHERE i.min_qty > 0`).all<any>().then(r => r.results.filter((x: any) => x.total <= x.min_qty)),
    t.db.prepare(`SELECT r.id, r.work_date, j.number FROM job_reports r JOIN jobs j ON j.id=r.job_id WHERE r.status IN ('draft','approved')`).all<any>().then(r => r.results),
  ]);
  return { date, clocked_in_today: taps?.n ?? 0, far_from_site: far, equipment_out: out, equipment_problems: problems, low_stock: low, reports_waiting: drafts };
}

field.get('/facts', async c => { const t = c.get('tenant'); if (!['owner', 'office', 'dispatcher'].includes(t.role)) throw fail('Not available for your role.', 403); return c.json(await fieldFacts(t)); });

/** Remove exact positions older than the retention period; keep the times. Runs nightly. */
export async function purgeOldPositions(db: D1Database) {
  const cut = new Date(Date.now() - RETAIN_DAYS * 86400_000).toISOString();
  await db.prepare(`UPDATE observations SET lat=NULL, lon=NULL, accuracy=NULL WHERE kind IN ('clock','photo','scan') AND at < ? AND lat IS NOT NULL`).bind(cut).run();
  await db.prepare(`UPDATE job_photos SET lat=NULL, lon=NULL WHERE taken_at < ? AND lat IS NOT NULL`).bind(cut).run();
}

// ---------------- sample data ----------------
export async function seedSampleField(t: Tenant, env: Env) {
  const db = t.db;
  if (await db.prepare('SELECT 1 FROM assets WHERE sample=1 LIMIT 1').first()) return { skipped: true };
  const tz = t.company.timezone, today = localToday(tz), now = nowIso();
  const toUtc = (localHm: string) => localToUtc(localHm, tz);
  // Places and labels
  const yard = nid('as'), parts = nid('as'), bins = [nid('as'), nid('as'), nid('as')];
  const A: [string, string, string, string | null, string | null][] = [
    [yard, 'location', 'Main yard shop', null, null], [parts, 'location', 'Parts room', null, null],
    [bins[0], 'bin', 'Bin A1 · hoses and fittings', null, parts], [bins[1], 'bin', 'Bin A2 · filters', null, parts], [bins[2], 'bin', 'Bin B1 · absorbents and spill kits', null, parts],
  ];
  const tools: [string, string][] = [['trailer', 'Light tower LT-07'], ['trailer', 'Light tower LT-09'], ['trailer', 'Steam trailer ST-02'], ['tool', 'Gas monitor GM-14 (4-head)'], ['tool', 'Gas monitor GM-15 (4-head)'], ['tool', 'Hydrovac wand kit HK-3'], ['tool', 'Trash pump TP-2 (3")'], ['lockbox', 'Key lockbox 3 (shop door)']];
  const st: D1PreparedStatement[] = [];
  const add = (id: string, kind: string, name: string, unit: string | null, home: string | null, status = 'in', holder: string | null = null, job: string | null = null, notes = '') =>
    st.push(db.prepare('INSERT INTO assets (id,code,kind,name,unit_id,home_id,holder_person_id,job_id,out_at,status,notes,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?)').bind(id, newCode(), kind, name, unit, home, holder, job, status === 'out' ? now : '', status, notes, now, now));
  for (const a of A) add(a[0], a[1], a[2], a[3], a[4]);
  const units = (await db.prepare(`SELECT id, unit_no FROM units WHERE status<>'retired' ORDER BY unit_no`).all<any>()).results;
  for (const u of units) add(nid('as'), 'unit', u.unit_no, u.id, yard);
  // Today's crews, to make the field record match the board.
  const crews = (await db.prepare(`SELECT DISTINCT cr.person_id, p.name, b.id booking_id, b.job_id, b.unit_id, b.start_at, b.end_at, j.number, s.lat, s.lon FROM crew cr JOIN people p ON p.id=cr.person_id JOIN bookings b ON b.id=cr.booking_id JOIN jobs j ON j.id=b.job_id LEFT JOIN sites s ON s.id=j.site_id WHERE b.kind='job' AND b.start_at >= ? AND b.start_at < ? ORDER BY b.start_at`).bind(today + 'T00:00', today + 'T23:59').all<any>()).results;
  const firstOf = new Map<string, any>(); for (const c of crews) if (!firstOf.has(c.person_id)) firstOf.set(c.person_id, c);
  const people = [...firstOf.values()];
  tools.forEach(([k, n], i) => { const who = i < 3 ? people[i] : null; add(nid('as'), k, n, null, yard, who ? 'out' : i === 6 ? 'problem' : 'in', who?.person_id ?? null, who?.job_id ?? null, i === 6 ? 'Impeller seized, needs rebuild' : ''); });
  // Items and stock
  const items: [string, string, string, number, number, number, string, number, number][] = [
    ['HOS-2SUC', '2" suction hose, 20 ft', 'each', 4, 6, 185, 'Acklands-Grainger', 0, 7],
    ['CAM-2', '2" camlock fittings', 'each', 10, 20, 18, 'Acklands-Grainger', 0, 26],
    ['FLT-OIL', 'Engine oil filter (Cummins X15)', 'each', 6, 12, 42, 'Cummins dealer', 1, 4],
    ['FLT-AIR', 'Air filter (Cummins X15)', 'each', 4, 8, 96, 'Cummins dealer', 1, 9],
    ['ABS-PAD', 'Absorbent pads, bale of 100', 'bale', 3, 6, 64, 'Spill Shop', 2, 5],
    ['ABS-BOOM', 'Absorbent boom, 10 ft', 'each', 4, 8, 48, 'Spill Shop', 2, 3],
    ['DEF-20', 'DEF, 20 L jug', 'jug', 8, 16, 22, 'Fas Gas', -1, 14],
    ['GLV-NIT', 'Nitrile gloves, box of 100', 'box', 10, 20, 16, 'Acklands-Grainger', -1, 31],
    ['H2S-CAL', 'H2S calibration gas, 34 L', 'cylinder', 2, 4, 210, 'Safety Supply Co.', -1, 2],
  ];
  const itemIds: string[] = [];
  for (const [sku, name, uom, min, re, cost, sup, bin, qty] of items) {
    const id = nid('it'); itemIds.push(id); const place = bin >= 0 ? bins[bin] : parts;
    st.push(db.prepare('INSERT INTO items (id,sku,name,uom,min_qty,reorder_qty,unit_cost,supplier,bin_id,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)').bind(id, sku, name, uom, min, re, cost, sup, bin >= 0 ? bins[bin] : null, now, now));
    st.push(db.prepare('INSERT INTO stock (id,item_id,place_id,qty,counted_at) VALUES (?,?,?,?,?)').bind(`${id}|${place}`, id, place, qty, now));
    st.push(db.prepare('INSERT INTO stock_moves (id,item_id,from_place,to_place,qty,kind,actor,note,at,sample) VALUES (?,?,?,?,?,?,?,?,?,1)').bind(nid('sm'), id, null, place, qty, 'count', 'Office', 'Opening count', new Date(Date.now() - 6 * 86400_000).toISOString()));
  }
  // A truck carries a few things too.
  if (units[0]) { st.push(db.prepare('INSERT INTO stock (id,item_id,place_id,qty,counted_at) VALUES (?,?,?,?,?)').bind(`${itemIds[1]}|${units[0].id}`, itemIds[1], units[0].id, 6, now)); st.push(db.prepare('INSERT INTO stock (id,item_id,place_id,qty,counted_at) VALUES (?,?,?,?,?)').bind(`${itemIds[4]}|${units[0].id}`, itemIds[4], units[0].id, 1, now)); }
  // Clock taps for today's crews: started at the yard 30 min before the first booking, arrived on site at the booking start.
  const yardRow = await db.prepare('SELECT lat, lon FROM yards WHERE lat IS NOT NULL LIMIT 1').first<any>();
  const nowLocal = utcToLocal(now, tz);
  people.forEach((c, i) => {
    const startL = new Date(Date.parse(c.start_at + ':00Z') - 30 * 60_000).toISOString().slice(0, 16);
    if (startL > nowLocal) return;
    const far = i === 2;   // one tap far from the site, to show the flag
    const taps: [string, string, number | null, number | null, number | null][] = [['start', startL, yardRow?.lat ?? null, yardRow?.lon ?? null, null]];
    if (c.start_at <= nowLocal && c.lat != null) taps.push(['arrived', c.start_at, c.lat + (far ? 0.03 : 0.0004), c.lon + (far ? 0.02 : 0.0003), far ? 3100 : 60]);
    for (const [action, l, la, lo, d] of taps) st.push(db.prepare(`INSERT INTO observations (id,kind,action,at,work_date,person_id,job_id,booking_id,unit_id,lat,lon,accuracy,distance_m,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`).bind(nid('ob'), 'clock', action, toUtc(l), today, c.person_id, action === 'arrived' ? c.job_id : null, action === 'arrived' ? c.booking_id : null, c.unit_id, la, lo, 12, d, now));
  });
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  // Photos on the first job of the day that has started, so the day report can be drafted in the demo.
  const pj = people.find(c => c.start_at <= nowLocal) ?? people[0];
  if (pj) {
    const base = Date.parse(toUtc(pj.start_at));
    for (let i = 0; i < SAMPLE_PHOTOS.length; i++) {
      const p = SAMPLE_PHOTOS[i]; const fid = await putFile(env, db, p.data, true); const at = new Date(Math.min(Date.now() - 60_000, base + i * 95 * 60_000 - (i === 0 ? 20 * 60_000 : 0))).toISOString();
      await db.prepare(`INSERT INTO job_photos (id,job_id,booking_id,file_id,person_id,author,taken_at,work_date,lat,lon,caption,matched_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)`).bind(nid('jp'), pj.job_id, pj.booking_id, fid, pj.person_id, pj.name, at, today, pj.lat, pj.lon, p.caption, 'booking', now).run();
    }
  }
  return { assets: A.length + units.length + tools.length, items: items.length, clocked: people.length };
}
export async function clearSampleField(db: D1Database) {
  await db.batch([
    db.prepare('DELETE FROM assets WHERE sample=1'), db.prepare('DELETE FROM stock WHERE item_id IN (SELECT id FROM items WHERE sample=1)'), db.prepare('DELETE FROM stock_moves WHERE sample=1 OR item_id IN (SELECT id FROM items WHERE sample=1)'),
    db.prepare('DELETE FROM items WHERE sample=1'), db.prepare('DELETE FROM observations WHERE sample=1'), db.prepare('DELETE FROM job_photos WHERE sample=1'), db.prepare('DELETE FROM files WHERE sample=1'),
  ]);
}
