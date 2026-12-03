// Zero-trust dispatch agent.
// 1) Haiku plans and calls retrieval tools. Every row a tool returns becomes an evidence record with an ID,
//    its source and a link. The model never sees anything that isn't in the ledger.
// 2) Opus writes the report by calling submit_report, citing evidence IDs for every claim and stop.
// 3) The server checks every citation against the ledger: uncited or mis-cited claims are moved to
//    "unverified" (never silently shown as fact). Stop coordinates always come from the ledger, not the model.
// 4) Azure Maps orders the stops and returns real drive times and the road geometry.
import type { Env, User } from './env';
import { claude, newMeter, type Meter } from './ai';
import { planRoute, type RoutePlan } from './maps';

export interface Evidence { id: string; kind: string; source: string; url: string; label: string; data: Record<string, unknown>; lat?: number | null; lon?: number | null }

const PETRINEX_URL = 'https://www.petrinex.ca/PD/Pages/APD.aspx';
const ST1_URL = 'https://www.aer.ca/data-and-performance-reports/statistical-reports/st1';
const ST49_URL = 'https://www.aer.ca/data-and-performance-reports/statistical-reports/st49';

function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLon = (b.lon - a.lon) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function box(lat: number, lon: number, r: number) {
  const dLat = r / 111.2, dLon = r / (111.32 * Math.cos(lat * Math.PI / 180));
  return [lat - dLat, lat + dLat, lon - dLon, lon + dLon];
}
const like = (s?: string) => `%${(s ?? '').trim().toUpperCase().replace(/[%_]/g, '')}%`;
const clampN = (n: unknown, d: number, max: number) => Math.max(1, Math.min(max, Number(n) || d));

class Ledger {
  map = new Map<string, Evidence>();
  add(e: Evidence) { if (!this.map.has(e.id)) this.map.set(e.id, e); return e.id; }
  has(id: string) { return this.map.has(id); }
  get(id: string) { return this.map.get(id); }
  list() { return [...this.map.values()]; }
}

// ---------- tools ----------
const TOOLS = [
  {
    name: 'find_facilities',
    description: 'Search the public Petrinex facility list (130k Alberta batteries, gas plants, compressor stations, satellites, etc.). Filter by operator name, facility type code (BT battery, GP gas plant, CS compressor station, SA satellite, GS gathering system, IF injection facility, TM terminal, MS meter station), status, free text in the name, and/or distance from a point. Returns facility owner (operator), legal land location and GPS.',
    input_schema: { type: 'object', properties: {
      operator: { type: 'string' }, type: { type: 'string' }, status: { type: 'string', description: 'e.g. ACTIVE' }, text: { type: 'string' },
      near_lat: { type: 'number' }, near_lon: { type: 'number' }, radius_km: { type: 'number' }, limit: { type: 'integer', description: 'max 40' },
    } },
  },
  {
    name: 'operator_activity',
    description: 'Rank Alberta producers by current drilling activity from AER public data: new well licences (ST1) and spuds/rigs (ST49) in the last N days, plus how many Petrinex facilities they operate. Use for "who is most active", "who should we sell to", rig counts by operator.',
    input_schema: { type: 'object', properties: { days: { type: 'integer', description: 'lookback, default 30' }, limit: { type: 'integer' }, near_lat: { type: 'number' }, near_lon: { type: 'number' }, radius_km: { type: 'number' } } },
  },
  {
    name: 'recent_licences',
    description: 'New AER well licences (ST1) — upcoming wells. Filter by licensee, substance, and/or distance from a point.',
    input_schema: { type: 'object', properties: { licensee: { type: 'string' }, substance: { type: 'string' }, days: { type: 'integer' }, near_lat: { type: 'number' }, near_lon: { type: 'number' }, radius_km: { type: 'number' }, limit: { type: 'integer' } } },
  },
  {
    name: 'recent_spuds',
    description: 'Wells spudded / rigs working (AER ST49) — includes drilling contractor and rig number. Filter by licensee, contractor, distance.',
    input_schema: { type: 'object', properties: { licensee: { type: 'string' }, contractor: { type: 'string' }, days: { type: 'integer' }, near_lat: { type: 'number' }, near_lon: { type: 'number' }, radius_km: { type: 'number' }, limit: { type: 'integer' } } },
  },
  {
    name: 'team_knowledge',
    description: "The team's own notes from the Facility Explorer: verified site contacts (name, role, phone, email), priority stars, and turnaround dates. Pass facility IDs and/or legal land locations with operator.",
    input_schema: { type: 'object', properties: { facility_ids: { type: 'array', items: { type: 'string' } }, sites: { type: 'array', items: { type: 'object', properties: { lsd: { type: 'string' }, operator: { type: 'string' } } } } } },
  },
  {
    name: 'fieldcap_history',
    description: 'Past field tickets imported from FieldCap: customer, location, crew, date, hours, amount. Filter by customer or facility.',
    input_schema: { type: 'object', properties: { customer: { type: 'string' }, facility_id: { type: 'string' }, limit: { type: 'integer' } } },
  },
  {
    name: 'locate_place',
    description: 'Turn a town or address into GPS (Azure Maps), e.g. "Drayton Valley, AB".',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
];

type Args = Record<string, any>;
async function runTool(env: Env, ledger: Ledger, name: string, a: Args): Promise<unknown> {
  const db = env.DB;
  const near = a.near_lat != null && a.near_lon != null ? { lat: +a.near_lat, lon: +a.near_lon, r: clampN(a.radius_km, 50, 400) } : null;
  const days = clampN(a.days, 30, 120);
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);

  if (name === 'find_facilities') {
    const where: string[] = [], bind: unknown[] = [];
    if (a.operator) { where.push('operator LIKE ?'); bind.push(like(a.operator)); }
    if (a.type) { where.push('type = ?'); bind.push(String(a.type).toUpperCase()); }
    if (a.status) { where.push('status LIKE ?'); bind.push(like(a.status)); }
    if (a.text) { where.push('(name LIKE ? OR subtype LIKE ?)'); bind.push(like(a.text), like(a.text)); }
    if (near) { const [a1, a2, o1, o2] = box(near.lat, near.lon, near.r); where.push('lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?'); bind.push(a1, a2, o1, o2); }
    const sql = `SELECT * FROM facilities ${where.length ? 'WHERE ' + where.join(' AND ') : ''} LIMIT 400`;
    let rows = (await db.prepare(sql).bind(...bind).all<any>()).results;
    if (near) rows = rows.map(r => ({ ...r, km: km(near, r) })).filter(r => r.km <= near.r).sort((x, y) => x.km - y.km);
    rows = rows.slice(0, clampN(a.limit, 20, 40));
    return rows.map(r => ({ evidence: ledger.add({ id: `F:${r.id}`, kind: 'facility', source: 'Petrinex facility list (snapshot 2026-10-08)', url: PETRINEX_URL, label: `${r.name} · ${r.operator}`, data: r, lat: r.lat, lon: r.lon }), id: r.id, name: r.name, operator: r.operator, type: r.type, subtype: r.subtype, status: r.status, lsd: r.lsd, lat: r.lat, lon: r.lon, km: r.km != null ? +r.km.toFixed(1) : undefined }));
  }

  if (name === 'operator_activity') {
    let geo = '', gb: unknown[] = [];
    if (near) { const [a1, a2, o1, o2] = box(near.lat, near.lon, near.r); geo = ' AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?'; gb = [a1, a2, o1, o2]; }
    const lic = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) n, GROUP_CONCAT(DISTINCT field) fields FROM licences WHERE issued_date >= ?${geo} GROUP BY op`).bind(since, ...gb).all<any>()).results;
    const sp = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) n, COUNT(DISTINCT contractor||rig) rigs, GROUP_CONCAT(DISTINCT contractor) contractors FROM spuds WHERE activity_at >= ?${geo} GROUP BY op`).bind(since, ...gb).all<any>()).results;
    const ops = new Map<string, any>();
    for (const r of lic) ops.set(r.op, { operator: r.op, licences: r.n, fields: r.fields, spuds: 0, rigs: 0, contractors: '' });
    for (const r of sp) { const o = ops.get(r.op) ?? { operator: r.op, licences: 0, fields: '', spuds: 0, rigs: 0, contractors: '' }; Object.assign(o, { spuds: r.n, rigs: r.rigs, contractors: r.contractors }); ops.set(r.op, o); }
    const ranked = [...ops.values()].map(o => ({ ...o, score: o.licences + o.spuds * 2 + o.rigs * 3 })).sort((x, y) => y.score - x.score).slice(0, clampN(a.limit, 15, 30));
    for (const o of ranked) {
      const f = await db.prepare('SELECT COUNT(*) n FROM facilities WHERE UPPER(operator) = ? OR UPPER(operator) LIKE ?').bind(o.operator, o.operator.split(' ').slice(0, 2).join(' ') + '%').first<{ n: number }>();
      o.facilities = f?.n ?? 0;
      o.evidence = ledger.add({ id: `A:${o.operator}:${days}d`, kind: 'activity', source: `AER ST1 + ST49, last ${days} days${near ? ` within ${near.r} km` : ''}`, url: ST49_URL, label: `${o.operator}: ${o.licences} licences, ${o.spuds} spuds, ${o.rigs} rigs`, data: o });
    }
    return { window_days: days, operators: ranked };
  }

  if (name === 'recent_licences' || name === 'recent_spuds') {
    const isLic = name === 'recent_licences';
    const where = [isLic ? 'issued_date >= ?' : 'activity_at >= ?'], bind: unknown[] = [since];
    if (a.licensee) { where.push('UPPER(licensee) LIKE ?'); bind.push(like(a.licensee)); }
    if (isLic && a.substance) { where.push('UPPER(substance) LIKE ?'); bind.push(like(a.substance)); }
    if (!isLic && a.contractor) { where.push('UPPER(contractor) LIKE ?'); bind.push(like(a.contractor)); }
    if (near) { const [a1, a2, o1, o2] = box(near.lat, near.lon, near.r); where.push('lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?'); bind.push(a1, a2, o1, o2); }
    let rows = (await db.prepare(`SELECT * FROM ${isLic ? 'licences' : 'spuds'} WHERE ${where.join(' AND ')} ORDER BY ${isLic ? 'issued_date' : 'activity_at'} DESC LIMIT 300`).bind(...bind).all<any>()).results;
    if (near) rows = rows.map(r => ({ ...r, km: r.lat ? km(near, r) : 9e9 })).filter(r => r.km <= near.r).sort((x, y) => x.km - y.km);
    rows = rows.slice(0, clampN(a.limit, 20, 40));
    return rows.map(r => isLic
      ? { evidence: ledger.add({ id: `L:${r.licence}`, kind: 'licence', source: `AER ST1 daily well licences (${r.issued_date})`, url: ST1_URL, label: `${r.well_name} · ${r.licensee}`, data: r, lat: r.lat, lon: r.lon }), licence: r.licence, issued: r.issued_date, well: r.well_name, licensee: r.licensee, field: r.field, substance: r.substance, drilling: r.drilling, depth_m: r.projected_depth_m, zone: r.zone, surface_lsd: r.surface_lsd, lat: r.lat, lon: r.lon, km: r.km != null ? +r.km.toFixed(1) : undefined }
      : { evidence: ledger.add({ id: `S:${r.uwi}@${r.activity_at}`, kind: 'spud', source: `AER ST49 daily drilling activity (${r.activity_at.slice(0, 10)})`, url: ST49_URL, label: `${r.well_name} · ${r.licensee} · ${r.contractor || 'contractor n/a'} rig ${r.rig}`, data: r, lat: r.lat, lon: r.lon }), uwi: r.uwi, well: r.well_name, licensee: r.licensee, contractor: r.contractor, rig: r.rig, spud_at: r.activity_at, field_centre: r.field_centre, lat: r.lat, lon: r.lon, km: r.km != null ? +r.km.toFixed(1) : undefined });
  }

  if (name === 'team_knowledge') {
    const ids: string[] = (a.facility_ids ?? []).slice(0, 40).map(String);
    const sites: string[] = (a.sites ?? []).slice(0, 40).map((s: any) => `${String(s.lsd ?? '').trim()}\x1f${String(s.operator ?? '').trim().toUpperCase()}`);
    // A facility ID also maps to its LSD+operator site key.
    for (const id of ids) { const f = await db.prepare('SELECT lsd, operator FROM facilities WHERE id=?').bind(id).first<any>(); if (f) sites.push(`${f.lsd}\x1f${String(f.operator).toUpperCase()}`); }
    const out: any[] = [];
    const ph = (n: number) => Array(n).fill('?').join(',');
    if (ids.length) {
      for (const r of (await env.EXPLORER.prepare(`SELECT * FROM contacts WHERE facility_id IN (${ph(ids.length)})`).bind(...ids).all<any>()).results)
        out.push({ evidence: ledger.add({ id: `C:${r.id}`, kind: 'contact', source: `Team contact, verified ${r.verified_date || 'n/a'} (Facility Explorer)`, url: '', label: `${r.name} · ${r.role}`, data: r }), facility_id: r.facility_id, name: r.name, role: r.role, phone: r.phone, email: r.email, verified: r.verified_date });
      for (const r of (await env.EXPLORER.prepare(`SELECT * FROM turnarounds WHERE facility_id IN (${ph(ids.length)})`).bind(...ids).all<any>()).results)
        out.push({ evidence: ledger.add({ id: `TA:${r.facility_id}`, kind: 'turnaround', source: `Team turnaround (${r.status})`, url: '', label: `Turnaround ${r.date}`, data: r }), facility_id: r.facility_id, turnaround: r.date, status: r.status });
    }
    if (sites.length) {
      for (const r of (await env.EXPLORER.prepare(`SELECT * FROM site_contacts WHERE site_key IN (${ph(sites.length)})`).bind(...sites).all<any>()).results)
        out.push({ evidence: ledger.add({ id: `C:${r.id}`, kind: 'contact', source: `Team site contact, verified ${r.verified_date || 'n/a'} (Facility Explorer)`, url: '', label: `${r.name} · ${r.role}`, data: r }), site: r.site_key.replace('\x1f', ' · '), name: r.name, role: r.role, phone: r.phone, email: r.email, verified: r.verified_date });
      for (const r of (await env.EXPLORER.prepare(`SELECT * FROM site_map_preferences WHERE site_key IN (${ph(sites.length)}) AND (star_color<>'' OR hidden=1)`).bind(...sites).all<any>()).results)
        out.push({ evidence: ledger.add({ id: `P:${r.site_key}`, kind: 'priority', source: 'Team map marks (Facility Explorer)', url: '', label: r.hidden ? 'Hidden by team' : `Starred ${r.star_color}`, data: r }), site: r.site_key.replace('\x1f', ' · '), star: r.star_color, hidden: !!r.hidden });
      for (const r of (await env.EXPLORER.prepare(`SELECT * FROM site_turnarounds WHERE site_key IN (${ph(sites.length)})`).bind(...sites).all<any>()).results)
        out.push({ evidence: ledger.add({ id: `TA:${r.site_key}`, kind: 'turnaround', source: `Team turnaround (${r.status})`, url: '', label: `Turnaround ${r.date}`, data: r }), site: r.site_key.replace('\x1f', ' · '), turnaround: r.date, status: r.status });
    }
    return out.length ? out : { note: 'No team contacts, stars or turnarounds recorded for these sites yet.' };
  }

  if (name === 'fieldcap_history') {
    const where: string[] = [], bind: unknown[] = [];
    if (a.customer) { where.push('UPPER(customer) LIKE ?'); bind.push(like(a.customer)); }
    if (a.facility_id) { where.push('facility_id = ?'); bind.push(a.facility_id); }
    const rows = (await db.prepare(`SELECT * FROM tickets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY work_date DESC LIMIT ?`).bind(...bind, clampN(a.limit, 20, 40)).all<any>()).results;
    if (!rows.length) return { note: 'No FieldCap tickets imported yet for this filter.' };
    return rows.map(r => ({ evidence: ledger.add({ id: `T:${r.id}`, kind: 'ticket', source: `FieldCap ticket (imported ${r.imported_at.slice(0, 10)})`, url: '', label: `${r.id} · ${r.customer} · ${r.work_date}`, data: r }), ...r }));
  }

  if (name === 'locate_place') {
    const u = `https://atlas.microsoft.com/search/address/json?api-version=1.0&countrySet=CA&limit=1&query=${encodeURIComponent(String(a.query))}&subscription-key=${env.MAPS_KEY}`;
    const j = await (await fetch(u, { signal: AbortSignal.timeout(5000) })).json() as any;   // a slow Azure Maps can't hold up the answer
    const r = j.results?.[0];
    if (!r) return { note: `No match for ${a.query}` };
    const id = ledger.add({ id: `G:${r.address.freeformAddress}`, kind: 'place', source: 'Azure Maps geocoder', url: '', label: r.address.freeformAddress, data: { query: a.query }, lat: r.position.lat, lon: r.position.lon });
    return { evidence: id, place: r.address.freeformAddress, lat: r.position.lat, lon: r.position.lon };
  }
  return { error: `Unknown tool ${name}` };
}

// ---------- the run ----------
export interface ReportStop { evidence: string; name: string; operator?: string; lsd?: string; lat: number; lon: number; why: string; cites: string[]; contacts: { name: string; role: string; phone: string; email: string; cite: string }[] }
export interface Report {
  title: string; summary: string; question: string;
  stops: ReportStop[]; findings: { text: string; cites: string[] }[]; next_actions: { text: string; cites: string[] }[];
  gaps: string[]; unverified: string[]; route: RoutePlan | null; route_error?: string;
  models: Meter; generated_at: string; origin: { lat: number; lon: number; label: string } | null;
}

const RETRIEVE_SYSTEM = `You are the retrieval half of a zero-trust dispatch system for Pilot Field Co, an Alberta oilfield services company.
Gather the evidence needed to answer the request using the tools. Be thorough but efficient (usually 3-7 tool calls):
- Resolve any town/area to coordinates with locate_place, then search near it.
- For sales targeting, use operator_activity and recent_licences/recent_spuds.
- For site visits, find the actual facilities, then call team_knowledge on them to get contacts, stars and turnarounds.
- Check fieldcap_history for past work with the operators involved.
Do not answer the question yourself. When you have enough evidence, reply with a one-line note of what you gathered.`;

const SYNTH_SYSTEM = `You write dispatch reports for Pilot Field Co field and sales teams. Zero-trust rules:
- Use ONLY the evidence ledger provided. Every finding, stop and next action must cite evidence IDs exactly as given (e.g. "F:ABBT0030001", "L:0527320").
- Stops must reference a ledger record that has coordinates (facility, licence, spud, or place). Do not invent coordinates, contacts, phone numbers, dollar figures or dates.
- If something the user asked for is not in the evidence (e.g. no contact on file), say so in gaps — that is useful, not a failure.
- Plain language a field supervisor can act on. Specific: names, legal land locations, licence numbers, contractors, rig numbers.
- 3-10 stops for a route request; for a pure sales/research question, stops can be the top targets' nearest active sites.
- Do not number stops or describe visiting order in "why" ("Stop 1", "do first", "on the way back"): the routing engine sets the order afterwards. Explain why the site is worth the visit and who to talk to.
Call submit_report exactly once.`;

const SUBMIT_TOOL = {
  name: 'submit_report',
  description: 'Submit the final dispatch report.',
  input_schema: {
    type: 'object', required: ['title', 'summary', 'stops', 'findings', 'next_actions', 'gaps'],
    properties: {
      title: { type: 'string' }, summary: { type: 'string', description: '2-4 sentences' },
      stops: { type: 'array', items: { type: 'object', required: ['evidence', 'why', 'cites'], properties: { evidence: { type: 'string', description: 'ledger ID of the site (must have coordinates)' }, why: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } }, contact_evidence: { type: 'array', items: { type: 'string' }, description: 'ledger IDs of contacts for this stop' } } } },
      findings: { type: 'array', items: { type: 'object', required: ['text', 'cites'], properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } } } } },
      next_actions: { type: 'array', items: { type: 'object', required: ['text', 'cites'], properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'string' } } } } },
      gaps: { type: 'array', items: { type: 'string' } },
    },
  },
};

export async function runDispatch(env: Env, user: User, question: string, origin: { lat: number; lon: number; label: string } | null, onStep?: (s: string) => void): Promise<{ report: Report; evidence: Evidence[] }> {
  const meter = newMeter();
  const ledger = new Ledger();
  if (origin) ledger.add({ id: 'G:origin', kind: 'place', source: 'Starting point chosen by the user', url: '', label: origin.label, data: origin, lat: origin.lat, lon: origin.lon });
  const today = new Date().toISOString().slice(0, 10);
  const messages: any[] = [{ role: 'user', content: `Today is ${today}. Requested by ${user.name || user.email} (${user.role}).${origin ? ` Starting point: ${origin.label} (${origin.lat}, ${origin.lon}).` : ''}\n\nRequest: ${question}` }];

  // Phase 1 — retrieval with Haiku.
  for (let turn = 0; turn < 8; turn++) {
    const res = await claude(env, meter, 'sr-haiku', { system: RETRIEVE_SYSTEM, max_tokens: 1500, tools: TOOLS, messages });
    messages.push({ role: 'assistant', content: res.content });
    const calls = res.content.filter((b: any) => b.type === 'tool_use');
    if (!calls.length) break;
    const results = [];
    for (const call of calls) {
      onStep?.(`${call.name.replace(/_/g, ' ')} ${summarizeArgs(call.input)}`);
      let out: unknown;
      try { out = await runTool(env, ledger, call.name, call.input ?? {}); } catch (e) { out = { error: String(e) }; }
      results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(out).slice(0, 24000) });
    }
    messages.push({ role: 'user', content: results });
  }

  // Phase 2 — synthesis with Opus over the ledger only.
  onStep?.('writing the report from the evidence');
  const compact = ledger.list().map(e => ({ id: e.id, source: e.source, label: e.label, has_coordinates: e.lat != null, data: trimData(e.data) }));
  // Opus 5.5 doesn't accept a forced tool_choice, so require the call in the prompt and retry once if missing.
  const synthMessages: any[] = [{ role: 'user', content: `Request: ${question}\n${origin ? `Starting point: ${origin.label}\n` : ''}Evidence ledger (${compact.length} records):\n${JSON.stringify(compact)}\n\nRespond only by calling submit_report.` }];
  let draft: any = null;
  for (let attempt = 0; attempt < 2 && !draft; attempt++) {
    const synth = await claude(env, meter, 'sr-opus', { system: SYNTH_SYSTEM, max_tokens: 6000, tools: [SUBMIT_TOOL], tool_choice: { type: 'auto' }, messages: synthMessages });
    draft = synth.content.find((b: any) => b.type === 'tool_use' && b.name === 'submit_report')?.input ?? null;
    if (!draft) { synthMessages.push({ role: 'assistant', content: synth.content }, { role: 'user', content: 'Call submit_report now with the report.' }); }
  }
  draft ??= { title: 'Report could not be completed', summary: 'The writing model did not return a structured report. Try again.', stops: [], findings: [], next_actions: [], gaps: [] };

  // Phase 3 — verify every citation.
  const unverified: string[] = [];
  const okCites = (c: unknown) => (Array.isArray(c) ? c : []).map(String).filter(id => ledger.has(id));
  const checkClaim = (x: any) => {
    const cites = okCites(x?.cites);
    if (!cites.length) { unverified.push(String(x?.text ?? x?.why ?? '')); return null; }
    return { text: String(x.text ?? ''), cites };
  };
  const stops: ReportStop[] = [];
  for (const s of (draft.stops ?? []) as any[]) {
    const ev = ledger.get(String(s.evidence));
    if (!ev || ev.lat == null || ev.lon == null) { unverified.push(`Stop "${s.why ?? s.evidence}" — no verified location in the evidence`); continue; }
    if (stops.some(x => x.evidence === ev.id)) continue;
    const d = ev.data as any;
    const contacts = okCites(s.contact_evidence).map(id => ledger.get(id)!).filter(c => c.kind === 'contact').map(c => { const cd = c.data as any; return { name: cd.name, role: cd.role, phone: cd.phone, email: cd.email, cite: c.id }; });
    stops.push({ evidence: ev.id, name: String(d.name ?? d.well_name ?? ev.label), operator: d.operator ?? d.licensee, lsd: d.lsd ?? d.surface_lsd ?? d.uwi, lat: ev.lat, lon: ev.lon!, why: String(s.why ?? ''), cites: Array.from(new Set([ev.id, ...okCites(s.cites)])), contacts });
  }
  const findings = ((draft.findings ?? []) as any[]).map(checkClaim).filter(Boolean) as Report['findings'];
  const next_actions = ((draft.next_actions ?? []) as any[]).map(checkClaim).filter(Boolean) as Report['next_actions'];

  // Phase 4 — route.
  let route: RoutePlan | null = null, route_error: string | undefined;
  // Start from the user's chosen point, else the first place the request named (e.g. "out of Drayton Valley"), else the first stop.
  const named = ledger.list().find(e => e.kind === 'place' && e.lat != null && e.id !== 'G:origin');
  const start = origin ?? (named ? { lat: named.lat!, lon: named.lon!, label: named.label } : stops[0] ? { lat: stops[0].lat, lon: stops[0].lon, label: stops[0].name } : null);
  if (start && stops.length) {
    onStep?.('planning the drive with Azure Maps');
    try {
      route = await planRoute(env, start, stops.slice(0, 20).map(s => ({ key: s.evidence, name: s.name, lat: s.lat, lon: s.lon })));
      const pos = new Map(route.order.map((k, i) => [k, i]));
      stops.sort((x, y) => (pos.get(x.evidence) ?? 99) - (pos.get(y.evidence) ?? 99));
    } catch (e) { route_error = String(e); }
  }

  const used = new Set<string>([...stops.flatMap(s => [...s.cites, ...s.contacts.map(c => c.cite)]), ...findings.flatMap(f => f.cites), ...next_actions.flatMap(f => f.cites)]);
  const report: Report = {
    title: String(draft.title ?? 'Dispatch report'), summary: String(draft.summary ?? ''), question,
    stops, findings, next_actions, gaps: (draft.gaps ?? []).map(String), unverified, route, route_error,
    models: meter, generated_at: new Date().toISOString(), origin: start,
  };
  return { report, evidence: ledger.list().filter(e => used.has(e.id)) };
}

function summarizeArgs(a: any) {
  if (!a) return '';
  const parts = Object.entries(a).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k.replace(/_/g, ' ')}: ${Array.isArray(v) ? v.length + ' items' : v}`);
  return parts.length ? `(${parts.slice(0, 3).join(', ')})` : '';
}
function trimData(d: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) if (v !== '' && v != null && k !== 'source_file') out[k] = typeof v === 'string' ? v.slice(0, 200) : v;
  return out;
}
