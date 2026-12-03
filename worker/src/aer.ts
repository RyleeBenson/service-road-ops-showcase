// Parsers + ingest for the AER's public daily files.
// ST1  (well licences issued daily): https://www.aer.ca/data/well-lic/WELLS{DAY}.TXT
// ST49 (daily spud / drilling activity): https://www.aer.ca/data/wells/SPUD{Day}.txt
import { dlsToLatLon } from './dls';

export interface Licence {
  licence: string; issued_date: string; well_name: string; uwi: string; licensee: string;
  field: string; field_centre: string; purpose: string; well_type: string; substance: string;
  drilling: string; projected_depth_m: number | null; zone: string; surface_lsd: string;
  lat: number | null; lon: number | null; source_file: string;
}
export interface Spud {
  uwi: string; licence: string; well_name: string; contractor: string; rig: string;
  activity_at: string; field_centre: string; licensee: string; lat: number | null; lon: number | null; source_file: string;
}

const cut = (s: string, a: number, b?: number) => (s.slice(a, b) ?? '').trim();
const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
function isoDate(d: string, mon: string, y: string) { return `${y}-${MONTHS[mon.slice(0, 3).toLowerCase()]}-${d.padStart(2, '0')}`; }

export function parseST1(text: string, sourceFile: string): Licence[] {
  const lines = text.split(/\r?\n/);
  const dm = text.match(/DATE:\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  const issued = dm ? isoDate(dm[1], dm[2], dm[3]) : '';
  const out: Licence[] = [];
  for (let i = 0; i < lines.length - 4; i++) {
    const l1 = lines[i], l2 = lines[i + 1];
    // A record starts where line 2 holds a UWI like 100/01-13-042-05W5/00 at col 4.
    if (!/^\s{4}\d{3}\/\d{2}-\d{2}-\d{3}-\d{2}W\d\/\d{2}/.test(l2) || !/^\s{4}\S/.test(l1)) continue;
    const l3 = lines[i + 2], l4 = lines[i + 3], l5 = lines[i + 4];
    const licence = cut(l1, 41, 50);
    if (!/^\d{7}$/.test(licence)) continue;
    const surface = cut(l5, 72);
    const pos = dlsToLatLon(surface) ?? dlsToLatLon(cut(l2, 4, 26));
    const depth = parseFloat(cut(l2, 72).replace(/M$/, ''));
    out.push({
      licence, issued_date: issued, well_name: cut(l1, 4, 41), uwi: cut(l2, 4, 26),
      licensee: cut(l5, 4, 72), field: cut(l3, 41, 72), field_centre: cut(l2, 51, 72),
      purpose: cut(l4, 51, 72), well_type: cut(l4, 41, 51), substance: cut(l4, 72),
      drilling: cut(l4, 4, 41), projected_depth_m: Number.isFinite(depth) ? depth : null,
      zone: cut(l3, 72), surface_lsd: surface, lat: pos?.lat ?? null, lon: pos?.lon ?? null, source_file: sourceFile,
    });
    i += 4;
  }
  return out;
}

export function parseST49(text: string, sourceFile: string): Spud[] {
  const out: Spud[] = [];
  const lines = text.split(/\r?\n/);
  // Column widths drift from day to day, so read them from the dashed rule under the header.
  const rule = lines.find(l => /^-{10,} -+/.test(l)) ?? '';
  const spans = [...rule.matchAll(/-+/g)].map(m => [m.index!, m.index! + m[0].length] as const);
  if (spans.length < 10) return out;
  const col = (line: string, i: number) => cut(line, spans[i][0], (spans[i + 1]?.[0] ?? line.length + 1) - 1);
  for (const line of lines) {
    if (!/^\d{2}\/\d{2}-\d{2}-\d{3}-\d{2}W\d\/\d/.test(line)) continue;
    const when = col(line, 6); // "24 Nov 2026 01:00:00 PM"
    const wm = when.match(/(\d{1,2}) (\w{3}) (\d{4}) (\d{2}):(\d{2}):\d{2} ([AP]M)/);
    let activity = when;
    if (wm) {
      let h = Number(wm[4]) % 12; if (wm[6] === 'PM') h += 12;
      activity = `${isoDate(wm[1], wm[2], wm[3])}T${String(h).padStart(2, '0')}:${wm[5]}`;
    }
    const uwi = col(line, 0);
    const pos = dlsToLatLon(uwi);
    out.push({
      uwi, well_name: col(line, 1), licence: col(line, 2), contractor: col(line, 4),
      rig: col(line, 5), activity_at: activity, field_centre: col(line, 7),
      licensee: col(line, 9), lat: pos?.lat ?? null, lon: pos?.lon ?? null, source_file: sourceFile,
    });
  }
  return out;
}

export const ST1_FILES = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map(d => `https://www.aer.ca/data/well-lic/WELLS${d}.TXT`);
export const ST49_FILES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'SAT', 'Sun'].map(d => `https://www.aer.ca/data/wells/SPUD${d}.txt`);

async function fetchText(url: string) {
  const r = await fetch(url, { headers: { 'user-agent': 'SolutionsHub/1.0 (AER public data ingest)' } });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.text();
}

const LIC_COLS = ['licence', 'issued_date', 'well_name', 'uwi', 'licensee', 'field', 'field_centre', 'purpose', 'well_type', 'substance', 'drilling', 'projected_depth_m', 'zone', 'surface_lsd', 'lat', 'lon', 'source_file'] as const;
const SPUD_COLS = ['uwi', 'licence', 'well_name', 'contractor', 'rig', 'activity_at', 'field_centre', 'licensee', 'lat', 'lon', 'source_file'] as const;

export async function ingestAER(db: D1Database) {
  const log: string[] = [];
  const now = new Date().toISOString();
  for (const url of ST1_FILES) {
    try {
      const rows = parseST1(await fetchText(url), url);
      const stmt = db.prepare(`INSERT OR REPLACE INTO licences (${LIC_COLS.join(',')}) VALUES (${LIC_COLS.map(() => '?').join(',')})`);
      for (let i = 0; i < rows.length; i += 80) await db.batch(rows.slice(i, i + 80).map(r => stmt.bind(...LIC_COLS.map(c => r[c]))));
      await db.prepare('INSERT INTO ingest_runs (source,file,rows,ran_at,ok) VALUES (?,?,?,?,1)').bind('AER ST1', url, rows.length, now).run();
      log.push(`ST1 ${url.split('/').pop()}: ${rows.length}`);
    } catch (e) {
      await db.prepare('INSERT INTO ingest_runs (source,file,rows,ran_at,ok,note) VALUES (?,?,0,?,0,?)').bind('AER ST1', url, now, String(e)).run();
      log.push(`ST1 ${url} failed: ${e}`);
    }
  }
  for (const url of ST49_FILES) {
    try {
      const rows = parseST49(await fetchText(url), url);
      const stmt = db.prepare(`INSERT OR REPLACE INTO spuds (${SPUD_COLS.join(',')}) VALUES (${SPUD_COLS.map(() => '?').join(',')})`);
      for (let i = 0; i < rows.length; i += 80) await db.batch(rows.slice(i, i + 80).map(r => stmt.bind(...SPUD_COLS.map(c => r[c]))));
      await db.prepare('INSERT INTO ingest_runs (source,file,rows,ran_at,ok) VALUES (?,?,?,?,1)').bind('AER ST49', url, rows.length, now).run();
      log.push(`ST49 ${url.split('/').pop()}: ${rows.length}`);
    } catch (e) {
      await db.prepare('INSERT INTO ingest_runs (source,file,rows,ran_at,ok,note) VALUES (?,?,0,?,0,?)').bind('AER ST49', url, now, String(e)).run();
      log.push(`ST49 ${url} failed: ${e}`);
    }
  }
  return log;
}
