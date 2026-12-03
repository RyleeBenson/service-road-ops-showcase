// Facility browser: every Petrinex facility in Alberta (public data, in the control-plane database) on a map, with a
// full page for each one: what it is, who operates it, new drilling nearby, whether we already work there (customer,
// contacts, recent jobs), and site-visit routes: add it to your day, see who else has it planned, get the best order.
import { Hono } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { planRoute } from '../maps';
import { localToday } from './sample';
import { seedSampleSiteNotes } from './space';

type Ctx = { Bindings: Env; Variables: any };
export const sites = new Hono<Ctx>();
const KM_PER_DEG_LAT = 111.32;
const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const dx = (a.lon - b.lon) * KM_PER_DEG_LAT * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), dy = (a.lat - b.lat) * KM_PER_DEG_LAT;
  return Math.sqrt(dx * dx + dy * dy);
};
const title = (s: string) => String(s ?? '').toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\b(Ltd|Inc|Ulc|Corp)\b\.?/g, m => m);

/** Facilities in the map view (or matching words), with how many of ours are on someone's route. */
sites.get('/', async c => {
  const t = need(c, 'sites');
  const q = (c.req.query('q') ?? '').trim();
  const b = (c.req.query('bbox') ?? '').split(',').map(Number);
  let rows: any[];
  if (q) {
    const like = `%${q.toUpperCase()}%`;
    rows = (await c.env.DB.prepare(`SELECT id,name,operator,type,subtype,status,lsd,lat,lon FROM facilities WHERE lat IS NOT NULL AND (UPPER(name) LIKE ? OR UPPER(operator) LIKE ? OR UPPER(lsd) LIKE ? OR UPPER(id) LIKE ?) ORDER BY status, name LIMIT 60`).bind(like, like, like, like).all<any>()).results;
  } else if (b.length === 4 && b.every(Number.isFinite)) {
    rows = (await c.env.DB.prepare(`SELECT id,name,operator,type,subtype,status,lsd,lat,lon FROM facilities WHERE lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? ORDER BY CASE WHEN UPPER(status) LIKE 'ACTIVE%' THEN 0 ELSE 1 END LIMIT 1500`).bind(b[0], b[2], b[1], b[3]).all<any>()).results;
  } else return c.json({ error: 'Search for a facility, or move the map.' }, 400);
  const today = localToday(t.company.timezone);
  const planned = rows.length ? (await t.db.prepare(`SELECT facility_id, owner_name, day FROM route_stops WHERE day >= ? AND facility_id IN (${rows.map(() => '?').join(',')})`).bind(today, ...rows.map(r => r.id)).all<any>()).results : [];
  return c.json({ facilities: rows.map(r => ({ ...r, operator_name: title(r.operator), planned: planned.filter(p => p.facility_id === r.id).map(p => ({ who: p.owner_name, day: p.day })) })) });
});

/** One facility's whole page. */
sites.get('/facility/:id', async c => {
  const t = need(c, 'sites'); const u = c.get('user') as User;
  if (((await t.db.prepare('SELECT COUNT(*) n FROM comments WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) await seedSampleSiteNotes(t).catch(() => 0);
  const f = await c.env.DB.prepare('SELECT * FROM facilities WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!f) return c.json({ error: 'No facility with that id.' }, 404);
  const here = { lat: f.lat, lon: f.lon };
  const box = 0.12;   // about 13 km north-south
  const [lic, spuds, near] = await Promise.all([
    c.env.DB.prepare(`SELECT licence, well_name, licensee, issued_date, substance, lat, lon FROM licences WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? ORDER BY issued_date DESC LIMIT 40`).bind(f.lat - box, f.lat + box, f.lon - box * 1.7, f.lon + box * 1.7).all<any>().then(r => r.results),
    c.env.DB.prepare(`SELECT uwi, well_name, licensee, activity_at, contractor, rig, lat, lon FROM spuds WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? ORDER BY activity_at DESC LIMIT 20`).bind(f.lat - box, f.lat + box, f.lon - box * 1.7, f.lon + box * 1.7).all<any>().then(r => r.results),
    c.env.DB.prepare(`SELECT id, name, operator, type, status, lsd, lat, lon FROM facilities WHERE id<>? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 200`).bind(f.id, f.lat - 0.05, f.lat + 0.05, f.lon - 0.08, f.lon + 0.08).all<any>().then(r => r.results),
  ]);
  const within = (rows: any[], k: number) => rows.filter(r => r.lat != null && km(here, r) <= k).map(r => ({ ...r, km: +km(here, r).toFixed(1) }));
  // Do we already work here? A company site within 500 m, or a site that names this facility.
  const ourSites = (await t.db.prepare(`SELECT s.id, s.name, s.lsd, s.lat, s.lon, s.customer_id, s.access_notes, cu.name AS customer FROM sites s LEFT JOIN customers cu ON cu.id=s.customer_id WHERE s.facility_id=? OR (s.lat BETWEEN ? AND ? AND s.lon BETWEEN ? AND ?)`).bind(f.id, f.lat - 0.006, f.lat + 0.006, f.lon - 0.01, f.lon + 0.01).all<any>()).results
    .filter(s => s.facility_id === f.id || (s.lat != null && km(here, s) <= 0.5));
  const custIds = [...new Set(ourSites.map(s => s.customer_id).filter(Boolean))];
  const seeMoney = ['owner', 'office', 'sales'].includes(t.role);
  const contacts = custIds.length ? (await t.db.prepare(`SELECT id, name, role, phone, email, customer_id FROM contacts WHERE customer_id IN (${custIds.map(() => '?').join(',')}) ORDER BY last_touch DESC LIMIT 12`).bind(...custIds).all<any>().catch(() => ({ results: [] as any[] }))).results : [];
  const jobs = ourSites.length ? (await t.db.prepare(`SELECT j.id, j.number, j.title, j.status, j.req_start FROM jobs j WHERE j.site_id IN (${ourSites.map(() => '?').join(',')}) ORDER BY j.req_start DESC LIMIT 8`).bind(...ourSites.map(s => s.id)).all<any>().catch(() => ({ results: [] as any[] }))).results : [];
  const today = localToday(t.company.timezone);
  const planned = (await t.db.prepare(`SELECT user_id, owner_name, day, note FROM route_stops WHERE facility_id=? AND day >= ? ORDER BY day`).bind(f.id, today).all<any>()).results;
  const notes = (await t.db.prepare(`SELECT COUNT(*) n FROM comments WHERE entity='facility' AND entity_id=? AND deleted=0`).bind(f.id).first<{ n: number }>())?.n ?? 0;
  return c.json({
    notes,
    facility: { ...f, operator_name: title(f.operator) },
    ours: { sites: ourSites, customers: custIds, contacts: seeMoney || t.role === 'dispatcher' ? contacts : [], jobs },
    drilling: { licences: within(lic, 15).slice(0, 10), spuds: within(spuds, 15).slice(0, 8) },
    nearby: within(near, 5).sort((a, b) => a.km - b.km).slice(0, 10),
    planned: planned.map(p => ({ who: p.user_id === u.id ? 'You' : p.owner_name, day: p.day, note: p.note, mine: p.user_id === u.id })),
  });
});

/** My route for a day, in order, with drive times when there are two or more stops. */
sites.get('/route', async c => {
  const t = need(c, 'sites'); const u = c.get('user') as User;
  const day = c.req.query('day') || localToday(t.company.timezone);
  const stops = (await t.db.prepare('SELECT id, seq, facility_id, name, operator, lsd, lat, lon, note, done FROM route_stops WHERE user_id=? AND day=? ORDER BY seq, created_at').bind(u.id, day).all<any>()).results;
  const others = stops.length ? (await t.db.prepare(`SELECT facility_id, owner_name, day FROM route_stops WHERE user_id<>? AND day >= ? AND facility_id IN (${stops.map(() => '?').join(',')})`).bind(u.id, localToday(t.company.timezone), ...stops.map(s => s.facility_id)).all<any>()).results : [];
  return c.json({ day, stops: stops.map(s => ({ ...s, operator_name: title(s.operator), alsoPlanned: others.filter(o => o.facility_id === s.facility_id).map(o => ({ who: o.owner_name, day: o.day })) })) });
});

sites.post('/route', async c => {
  const t = need(c, 'sites'); const u = c.get('user') as User;
  const b = await c.req.json<{ facility_id: string; day?: string; note?: string }>();
  const f = await c.env.DB.prepare('SELECT id, name, operator, lsd, lat, lon FROM facilities WHERE id=?').bind(b.facility_id).first<any>();
  if (!f) return c.json({ error: 'No facility with that id.' }, 404);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(b.day ?? '') ? b.day! : localToday(t.company.timezone);
  if (await t.db.prepare('SELECT 1 FROM route_stops WHERE user_id=? AND day=? AND facility_id=?').bind(u.id, day, f.id).first()) return c.json({ error: 'It’s already on your route for that day.' }, 409);
  const n = (await t.db.prepare('SELECT COUNT(*) n FROM route_stops WHERE user_id=? AND day=?').bind(u.id, day).first<{ n: number }>())?.n ?? 0;
  if (n >= 25) return c.json({ error: 'A route can hold 25 stops.' }, 400);
  await t.db.prepare('INSERT INTO route_stops (id,user_id,owner_name,day,seq,facility_id,name,operator,lsd,lat,lon,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(`rs-${crypto.randomUUID()}`, u.id, t.actor, day, n, f.id, f.name, f.operator, f.lsd, f.lat, f.lon, String(b.note ?? '').slice(0, 300), new Date().toISOString()).run();
  return c.json({ ok: true, day });
});

sites.delete('/route/:id', async c => {
  const t = need(c, 'sites'); const u = c.get('user') as User;
  await t.db.prepare('DELETE FROM route_stops WHERE id=? AND user_id=?').bind(c.req.param('id'), u.id).run();
  return c.json({ ok: true });
});

/** Best order for my day (Azure Maps, truck routing), starting and ending at a yard. Saves the order. */
sites.post('/route/optimize', async c => {
  const t = need(c, 'sites'); const u = c.get('user') as User;
  const b = await c.req.json<{ day?: string; yard?: string }>();
  const day = b.day || localToday(t.company.timezone);
  const stops = (await t.db.prepare('SELECT id, name, lat, lon FROM route_stops WHERE user_id=? AND day=? AND lat IS NOT NULL ORDER BY seq').bind(u.id, day).all<any>()).results;
  if (stops.length < 2) return c.json({ error: 'Add at least two stops to plan the order.' }, 400);
  const yard = (await t.db.prepare(`SELECT name, lat, lon FROM yards WHERE ${b.yard ? 'id=?' : '1=1'} ORDER BY name LIMIT 1`).bind(...(b.yard ? [b.yard] : [])).first<any>());
  const origin = yard ? { lat: yard.lat, lon: yard.lon, label: yard.name } : { lat: stops[0].lat, lon: stops[0].lon, label: stops[0].name };
  const plan = await planRoute(c.env, origin, stops.map((s: any) => ({ key: s.id, name: s.name, lat: s.lat, lon: s.lon })), true);
  await t.db.batch(plan.order.map((id, i) => t.db.prepare('UPDATE route_stops SET seq=? WHERE id=? AND user_id=?').bind(i, id, u.id)));
  return c.json({ order: plan.order, totalKm: Math.round(plan.totalKm), totalMinutes: Math.round(plan.totalMinutes), from: origin.label, geometry: plan.geometry });
});

/** Demo: other salespeople already have a few facilities planned, so "who else has it" shows something. */
export async function seedSampleRoutes(t: Tenant, env: Env) {
  // Our customers' sites sit on real Petrinex coordinates: link each to the facility it's on, so a facility page shows
  // "we work here", the customer's contacts and our jobs.
  const unlinked = (await t.db.prepare(`SELECT id, lat, lon FROM sites WHERE (facility_id IS NULL OR facility_id='') AND lat IS NOT NULL`).all<any>()).results;
  for (const s of unlinked) {
    const f = await env.DB.prepare(`SELECT id, lat, lon FROM facilities WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 20`).bind(s.lat - 0.004, s.lat + 0.004, s.lon - 0.006, s.lon + 0.006).all<any>().then(r => r.results);
    const best = f.map((x: any) => ({ id: x.id, d: km(s, x) })).sort((a: any, b: any) => a.d - b.d)[0];
    if (best && best.d <= 0.4) await t.db.prepare('UPDATE sites SET facility_id=? WHERE id=?').bind(best.id, s.id).run();
  }
  if (((await t.db.prepare('SELECT COUNT(*) n FROM route_stops WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) return;
  const yard = await t.db.prepare('SELECT lat, lon FROM yards ORDER BY name LIMIT 1').first<any>(); if (!yard) return;
  const fac = (await env.DB.prepare(`SELECT id, name, operator, lsd, lat, lon FROM facilities WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND UPPER(status) LIKE 'ACTIVE%' LIMIT 12`).bind(yard.lat - 0.25, yard.lat + 0.25, yard.lon - 0.4, yard.lon + 0.4).all<any>()).results;
  const today = localToday(t.company.timezone);
  const day = (n: number) => new Date(Date.parse(today + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
  const who = [['sample-sales-1', 'Sam Whitford'], ['sample-sales-2', 'Jordan Pelletier']];
  const now = new Date().toISOString();
  await t.db.batch(fac.slice(0, 8).map((f, i) => t.db.prepare('INSERT INTO route_stops (id,user_id,owner_name,day,seq,facility_id,name,operator,lsd,lat,lon,note,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)')
    .bind(`rs-sample-${i}`, who[i % 2][0], who[i % 2][1], day(i < 4 ? 1 : 2), i, f.id, f.name, f.operator, f.lsd, f.lat, f.lon, i % 3 === 0 ? 'Drop off the winter rate sheet' : '', now)));
}
