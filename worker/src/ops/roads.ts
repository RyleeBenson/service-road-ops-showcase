// LSD finder and road reports.
// LSDs: the Government of Alberta's own Alberta Township System layer (ATS v4.1) gives each legal subdivision's
// outline; its centre is the GPS point crews drive to. Cached forever (the survey grid doesn't move).
// Roads: Alberta 511 (the source behind AMA's road reports) as published on its public ArcGIS feed: road
// conditions, incidents and roadwork, and highway cameras, filtered to the corridor between a yard and a site.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import type { Tenant } from './tenant';
import { localToday } from './sample';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const ATS = 'https://geospatial.alberta.ca/titan/rest/services/base/alberta_township_system/MapServer/20/query';
const AB511 = 'https://services.arcgis.com/wjcPoefzjpzCgffS/ArcGIS/rest/services/Alberta511/FeatureServer';

export interface Lsd { lsd: number; sec: number; twp: number; rge: number; mer: number; quarter?: string }
/** Reads 10-09-053-13W5, 10-9-53-13-W5M, LSD 10 SEC 9 TWP 53 RGE 13 W5, 100/10-09-053-13W5/00, NE-09-053-13-W5. */
export function parseLsd(raw: string): Lsd | null {
  let s = String(raw ?? '').toUpperCase().trim();
  s = s.replace(/^1\d\d\//, '').replace(/\/\d{2}$/, '');          // UWI wrapper 100/…/00
  const q = /^(NE|NW|SE|SW)\s*[- ]\s*(\d{1,2})\s*[- ]\s*(\d{1,3})\s*[- ]\s*(\d{1,2})\s*[- ]?\s*W\s*(\d)/.exec(s);
  if (q) { const lsd = { NE: 16, NW: 13, SE: 1, SW: 4 }[q[1] as 'NE']; return valid({ lsd, sec: +q[2], twp: +q[3], rge: +q[4], mer: +q[5], quarter: q[1] }); }
  const w = /LSD\s*(\d{1,2}).*?SEC\w*\s*(\d{1,2}).*?TWP\w*\s*(\d{1,3}).*?R(?:GE|ANGE)?\s*(\d{1,2}).*?W\s*(\d)/.exec(s);
  if (w) return valid({ lsd: +w[1], sec: +w[2], twp: +w[3], rge: +w[4], mer: +w[5] });
  const m = /(\d{1,2})\s*[- ]\s*(\d{1,2})\s*[- ]\s*(\d{1,3})\s*[- ]\s*(\d{1,2})\s*[- ]?\s*W\s*(\d)/.exec(s);
  if (m) return valid({ lsd: +m[1], sec: +m[2], twp: +m[3], rge: +m[4], mer: +m[5] });
  return null;
}
const valid = (l: Lsd) => l.lsd >= 1 && l.lsd <= 16 && l.sec >= 1 && l.sec <= 36 && l.twp >= 1 && l.twp <= 126 && l.rge >= 1 && l.rge <= 30 && l.mer >= 4 && l.mer <= 6 ? l : null;
export const fmtLsd = (l: Lsd) => `${String(l.lsd).padStart(2, '0')}-${String(l.sec).padStart(2, '0')}-${String(l.twp).padStart(3, '0')}-${String(l.rge).padStart(2, '0')}W${l.mer}`;

const lsdCache = new Map<string, { lat: number; lon: number; corners: [number, number][] } | null>();
/** Centre of a legal subdivision (or quarter section) from the provincial ATS layer. */
export async function lsdLocation(l: Lsd) {
  const key = l.quarter ? `${l.quarter}-${l.sec}-${l.twp}-${l.rge}-${l.mer}` : fmtLsd(l);
  if (lsdCache.has(key)) return lsdCache.get(key)!;
  const ls = l.quarter ? ({ NE: [9, 10, 15, 16], NW: [11, 12, 13, 14], SE: [1, 2, 7, 8], SW: [3, 4, 5, 6] } as Record<string, number[]>)[l.quarter] : [l.lsd];
  const url = `${ATS}?${new URLSearchParams({ where: `M=${l.mer} AND RGE=${l.rge} AND TWP=${l.twp} AND SEC=${l.sec} AND LS IN (${ls.join(',')})`, outFields: 'LS,RA', returnGeometry: 'true', outSR: '4326', f: 'json' })}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) }); const j = await r.json() as any;
    const pts: [number, number][] = [];
    for (const f of j.features ?? []) if (!String(f.attributes.RA ?? '').trim()) for (const ring of f.geometry?.rings ?? []) for (const p of ring) pts.push([p[0], p[1]]);
    if (!pts.length) { lsdCache.set(key, null); return null; }
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const out = { lat: +((Math.min(...ys) + Math.max(...ys)) / 2).toFixed(6), lon: +((Math.min(...xs) + Math.max(...xs)) / 2).toFixed(6), corners: [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]] as [number, number][] };
    lsdCache.set(key, out); return out;
  } catch { return null; }
}

export const roads = new Hono<Ctx>();

roads.get('/lsd', async c => {
  const l = parseLsd(c.req.query('q') ?? '');
  if (!l) throw new Error('Type an LSD like 10-09-053-13W5, or a quarter like NE-09-053-13W5.');
  const loc = await lsdLocation(l);
  if (!loc) throw new Error(`${fmtLsd(l)} isn’t on the Alberta Township System grid.`);
  const t = c.get('tenant');
  const sites = (await t.db.prepare(`SELECT s.id, s.name, s.lsd, c.name customer, c.id customer_id FROM sites s JOIN customers c ON c.id=s.customer_id WHERE UPPER(REPLACE(s.lsd,' ','')) LIKE ?`).bind(`${fmtLsd(l).slice(0, 12)}%`).all<any>().catch(() => ({ results: [] as any[] }))).results;
  const near = (await t.db.prepare(`SELECT id, name, operator, lat, lon, lsd FROM facilities WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 8`).bind(loc.lat - 0.012, loc.lat + 0.012, loc.lon - 0.02, loc.lon + 0.02).all<any>().catch(() => ({ results: [] as any[] }))).results;
  return c.json({ lsd: l.quarter ? `${l.quarter}-${fmtLsd(l).slice(3)}` : fmtLsd(l), ...loc, sites, facilities: near, directions: `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lon}`, source: 'Government of Alberta, Alberta Township System v4.1' });
});

/** Fill in GPS for every site that has an LSD but no coordinates. */
roads.post('/lsd/backfill', async c => {
  const t = c.get('tenant'); if (!['owner', 'office', 'dispatcher'].includes(t.role)) throw Object.assign(new Error('Not for your role.'), { status: 403 });
  const rows = (await t.db.prepare(`SELECT id, lsd FROM sites WHERE (lat IS NULL OR lon IS NULL) AND lsd<>'' LIMIT 60`).all<any>()).results;
  let n = 0;
  for (const s of rows) { const l = parseLsd(s.lsd); const loc = l && await lsdLocation(l); if (loc) { await t.db.prepare('UPDATE sites SET lat=?, lon=? WHERE id=?').bind(loc.lat, loc.lon, s.id).run(); n++; } }
  return c.json({ filled: n, checked: rows.length });
});

// ---------- road reports ----------
const roadCache = new Map<string, { at: number; data: any }>();
async function layer(n: number, bbox: [number, number, number, number], fields: string) {
  const key = `${n}:${bbox.map(x => x.toFixed(2)).join(',')}`; const hit = roadCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
  const q = new URLSearchParams({ where: '1=1', geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '300', f: 'json' });
  const r = await fetch(`${AB511}/${n}/query?${q}`, { signal: AbortSignal.timeout(12000) }); const j = await r.json() as any;
  const data = j.features ?? []; roadCache.set(key, { at: Date.now(), data }); return data;
}
const BAD = /(snow|ice|icy|slush|drift|poor|closed|travel not|frost|wet|freezing|partly|covered|track|fog|limited|blowing)/i;
const segDist = (p: [number, number], a: [number, number], b: [number, number]) => { const dx = b[0] - a[0], dy = b[1] - a[1]; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / ((dx * dx + dy * dy) || 1))); const x = a[0] + t * dx - p[0], y = (a[1] + t * dy - p[1]) * 1.6; return Math.hypot(x, y); };

/** Road conditions, incidents/roadwork and cameras along the corridor between two points (yard → site). */
export async function roadReport(from: { lat: number; lon: number }, to: { lat: number; lon: number }) {
  const pad = 0.12;
  const bbox: [number, number, number, number] = [Math.min(from.lon, to.lon) - pad * 1.6, Math.min(from.lat, to.lat) - pad, Math.max(from.lon, to.lon) + pad * 1.6, Math.max(from.lat, to.lat) + pad];
  const A: [number, number] = [from.lon, from.lat], B: [number, number] = [to.lon, to.lat];
  const nearRoute = (pts: number[][]) => pts.some(p => segDist([p[0], p[1]], A, B) < 0.11);
  const [conds, evPts, evLines, cams] = await Promise.all([
    layer(3, bbox, 'LocationDescription,Primary_Condition,Secondary_Conditions,Visibility,AreaName,RoadwayName,LastUpdated').catch(() => []),
    layer(1, bbox, 'Description,Details,EventType,EventSubType,RoadwayName,PlannedEndDate,LastUpdated,DirectionOfTravel').catch(() => []),
    layer(2, bbox, 'Description,Details,EventType,EventSubType,RoadwayName,PlannedEndDate,LastUpdated,DirectionOfTravel').catch(() => []),
    layer(0, bbox, 'Location,Url,Status,Description').catch(() => []),
  ]);
  const conditions = conds.filter((f: any) => nearRoute((f.geometry?.paths ?? []).flat())).map((f: any) => ({ road: f.attributes.RoadwayName, where: f.attributes.LocationDescription, condition: f.attributes.Primary_Condition, also: f.attributes.Secondary_Conditions ?? '', visibility: f.attributes.Visibility ?? '', updated: f.attributes.LastUpdated, bad: BAD.test(`${f.attributes.Primary_Condition} ${f.attributes.Secondary_Conditions ?? ''}`) || /poor/i.test(f.attributes.Visibility ?? '') }));
  const events = [...evPts.filter((f: any) => f.geometry && nearRoute([[f.geometry.x, f.geometry.y]])), ...evLines.filter((f: any) => nearRoute((f.geometry?.paths ?? []).flat()))]
    .map((f: any) => ({ type: f.attributes.EventSubType || f.attributes.EventType, road: f.attributes.RoadwayName, what: String(f.attributes.Description ?? '').trim(), details: String(f.attributes.Details ?? '').trim().slice(0, 400), until: f.attributes.PlannedEndDate ?? '', updated: f.attributes.LastUpdated }));
  const cameras = cams.filter((f: any) => f.geometry && f.attributes.Status !== 'Disabled' && nearRoute([[f.geometry.x, f.geometry.y]])).slice(0, 4).map((f: any) => ({ where: f.attributes.Location, url: f.attributes.Url }));
  const seen = new Set<string>(); const uniq = (arr: any[], k: (x: any) => string) => arr.filter(x => { const v = k(x); if (seen.has(v)) return false; seen.add(v); return true; });
  const c2 = uniq(conditions, x => `${x.road}|${x.where}`).sort((a, b) => Number(b.bad) - Number(a.bad));
  const today = new Date().toISOString().slice(0, 10);
  const e2 = uniq(events.filter(x => !x.until || String(x.until).slice(0, 10) >= today), x => `${x.road}|${x.what}`);
  return { conditions: c2.slice(0, 12), events: e2.slice(0, 8), cameras, worst: c2.find(x => x.bad)?.condition ?? (c2[0]?.condition ?? null), alerts: c2.filter(x => x.bad).length + e2.filter(x => /closure|closed|incident|collision/i.test(`${x.type} ${x.what}`)).length, source: 'Alberta 511' };
}

roads.get('/report', async c => {
  const t = c.get('tenant'); const db = t.db;
  const jobId = c.req.query('job');
  if (jobId) {
    const j = await db.prepare(`SELECT j.id, j.number, s.lat, s.lon, s.lsd, s.name site FROM jobs j LEFT JOIN sites s ON s.id=j.site_id WHERE j.id=?`).bind(jobId).first<any>();
    if (!j?.lat) return c.json({ error: 'This job’s site has no GPS location yet.' }, 404);
    const yard = await db.prepare(`SELECT y.name, y.lat, y.lon FROM bookings b JOIN units u ON u.id=b.unit_id JOIN yards y ON y.id=u.yard_id WHERE b.job_id=? AND y.lat IS NOT NULL LIMIT 1`).bind(j.id).first<any>() ?? await db.prepare('SELECT name, lat, lon FROM yards WHERE lat IS NOT NULL ORDER BY name LIMIT 1').first<any>();
    if (!yard) return c.json({ error: 'No yard location set.' }, 404);
    return c.json({ from: yard.name, to: `${j.lsd ?? ''} ${j.site ?? ''}`.trim(), ...(await roadReport(yard, j)) });
  }
  // Today's routes: every booked job today, one report per yard → site.
  const today = c.req.query('date') ?? localToday(t.company.timezone);
  const rows = (await db.prepare(`SELECT DISTINCT j.id, j.number, c.name customer, s.lat, s.lon, s.lsd, y.name yard, y.lat ylat, y.lon ylon FROM bookings b JOIN jobs j ON j.id=b.job_id JOIN customers c ON c.id=j.customer_id JOIN sites s ON s.id=j.site_id JOIN units u ON u.id=b.unit_id JOIN yards y ON y.id=u.yard_id ${t.role === 'field' ? 'JOIN crew cr ON cr.booking_id=b.id AND cr.person_id=?' : ''} WHERE SUBSTR(b.start_at,1,10)=? AND s.lat IS NOT NULL AND y.lat IS NOT NULL LIMIT 25`).bind(...(t.role === 'field' ? [t.personId ?? '~'] : []), today).all<any>()).results;
  const out = [];
  for (const r of rows) out.push({ job_id: r.id, number: r.number, customer: r.customer, lsd: r.lsd, yard: r.yard, ...(await roadReport({ lat: r.ylat, lon: r.ylon }, r)) });
  return c.json({ date: today, routes: out.sort((a, b) => b.alerts - a.alerts) });
});
