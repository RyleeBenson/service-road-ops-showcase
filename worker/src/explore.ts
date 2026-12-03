// The public facility and market tool at /explore (docs/TIERS-PLAN.md). Mounted before the sign-in wall: anonymous
// visitors get counts, free accounts get facility names and LSDs, Individual and Team get everything. What a plan
// doesn't include is left out of the JSON on the server; Team mode refuses the market side entirely.
import { Hono, type Context } from 'hono';
import type { Env, User } from './env';
import { currentUser, usernameProblem } from './auth';
import { access, entitled, refusal, upgradeFor, PRICES, AI_CAP, type Access } from './plans';
import { allow, ipOf, isGuest } from './guest';
import { parseLsd, lsdLocation, fmtLsd } from './ops/roads';
import { claude, newMeter } from './ai';
import { sendEmail, shell, esc } from './email';
import { approveCompanyRequest, declineCompanyRequest } from './signup';

type Ctx = Context<{ Bindings: Env; Variables: any }>;
export const explore = new Hono<{ Bindings: Env; Variables: any }>();

const KM_PER_DEG_LAT = 111.32;
const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const dx = (a.lon - b.lon) * KM_PER_DEG_LAT * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), dy = (a.lat - b.lat) * KM_PER_DEG_LAT;
  return Math.sqrt(dx * dx + dy * dy);
};
export const titleCase = (s: string) => String(s ?? '').toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase());
const fail = (status: number, body: any) => Object.assign(new Error(body.error), { status, body });
const nowIso = () => new Date().toISOString();
const month = () => nowIso().slice(0, 7);
const LOCKED_FIELDS = ['operator', 'type', 'status', 'licence', 'drilling nearby', 'nearby facilities', 'AI summary'];

async function who(c: Ctx): Promise<Access> {
  const cached = c.get('access') as Access | undefined; if (cached) return cached;
  const u = (c.get('user') as User | undefined) ?? await currentUser(c);
  const a = await access(c.env, u, { company: c.req.header('x-company') ?? undefined, mode: c.req.header('x-mode') ?? undefined });
  c.set('access', a); return a;
}
async function needEnt(c: Ctx, key: string) {
  const a = await who(c);
  if (!entitled(a, key)) { const r = refusal(a, key); throw fail(r.status, r.body); }
  return a;
}
/** Anonymous and free use is rate limited per network (map searches cost us, and the data is the product). */
function limit(c: Ctx, a: Access, what: string, anon: number, free: number) {
  if (a.plan === 'individual' || a.plan === 'team') return;
  const max = a.plan === 'anonymous' ? anon : free;
  if (!allow(`ex:${what}:${a.user?.id ?? ipOf(c)}`, max, 3600_000)) throw fail(429, { error: a.plan === 'anonymous' ? 'That is a lot of looking for one hour. Create a free account to keep going.' : 'That is a lot of looking for one hour. Try again shortly.' });
}

explore.onError((e: any, c) => c.json(e.body ?? { error: e.message ?? 'Something went wrong.' }, (e.status ?? 400) as any));

/** Who am I here: plan, mode, what's included, price list. Works signed out. */
explore.get('/me', async c => {
  const a = await who(c);
  let profile: any = {}; try { profile = JSON.parse(a.user?.profile || '{}'); } catch { /* none */ }
  const used = a.user ? (await c.env.DB.prepare('SELECT questions FROM ai_usage WHERE user_id=? AND month=?').bind(a.user.id, month()).first<any>())?.questions ?? 0 : 0;
  return c.json({
    plan: a.plan, mode: a.mode, locked: a.locked, company: a.companyId ? { id: a.companyId, name: a.companyName, role: a.role } : null,
    entitlements: a.entitlements, platformOwner: a.platformOwner, guest: isGuest(a.user),
    user: a.user ? { name: a.user.name, username: a.user.username ?? null, company: a.user.company, kind: a.user.kind ?? 'ops', profile } : null,
    ai: { used, cap: AI_CAP[a.plan] }, upgrade: upgradeFor(a),
    prices: { individual: PRICES.individual },
  });
});

/** Username and profile (free accounts set these at sign-up; anyone can change them). */
explore.post('/profile', async c => {
  const a = await who(c); if (!a.user) throw fail(401, { error: 'Sign in first.' });
  if (isGuest(a.user)) throw fail(403, { error: 'The demo is read-only.' });
  const b = await c.req.json<any>().catch(() => ({}));
  const s = (v: any, n: number) => String(v ?? '').trim().slice(0, n);
  if (b.username != null && s(b.username, 40).toLowerCase() !== (a.user.username ?? '')) {
    const p = await usernameProblem(c.env, s(b.username, 40), a.user.id); if (p) throw fail(400, { error: p });
    await c.env.DB.prepare('UPDATE users SET username=? WHERE id=?').bind(s(b.username, 40).toLowerCase(), a.user.id).run();
  }
  const profile = { trade: s(b.trade, 60), area: s(b.area, 60), about: s(b.about, 280) };
  await c.env.DB.prepare('UPDATE users SET name=?, company=?, profile=? WHERE id=?').bind(s(b.name ?? a.user.name, 80), s(b.company ?? a.user.company, 80), JSON.stringify(profile), a.user.id).run();
  return c.json({ ok: true });
});

/** Market or Team mode for this company. Locked companies can't leave Team mode. Guests keep it in the browser (x-mode). */
explore.post('/mode', async c => {
  const a = await who(c);
  if (!a.companyId) throw fail(400, { error: 'Team mode is for companies on a Team plan.' });
  const { mode } = await c.req.json<{ mode: string }>().catch(() => ({ mode: '' }));
  if (mode !== 'market' && mode !== 'team') throw fail(400, { error: 'Pick market or team.' });
  if (a.locked && mode === 'market') throw fail(403, { error: 'Your company keeps everyone in Team mode. An owner can change that in Settings.', locked: true });
  if (mode === 'market' && !['owner', 'dispatcher', 'office', 'sales'].includes(a.role ?? '')) throw fail(403, { error: 'Market screens are for the office and sales.' });
  if (!isGuest(a.user)) await c.env.DB.prepare('UPDATE memberships SET mode=? WHERE user_id=? AND company_id=?').bind(mode, a.user!.id, a.companyId).run();
  return c.json({ mode });
});

/** Facilities in the map view or matching a search. The shape depends on the plan. */
explore.get('/facilities', async c => {
  const a = await needEnt(c, 'explore.counts');
  const b = (c.req.query('bbox') ?? '').split(',').map(Number);
  const q = (c.req.query('q') ?? '').trim().slice(0, 60);
  const box = b.length === 4 && b.every(Number.isFinite) ? b : null;
  limit(c, a, 'fac', 240, 900);
  if (!entitled(a, 'explore.pins')) {
    // Anonymous: counts by area only. Cell size follows the view so a click-zoom always shows a few dozen clusters.
    if (!box) throw fail(401, { error: 'Create a free account to search facilities.', upgrade: 'free' });
    const span = Math.max(0.05, Math.max(box[2] - box[0], box[3] - box[1]));
    const cell = span / 8;
    const rows = (await c.env.DB.prepare(`SELECT CAST(lat/? AS INTEGER) gy, CAST(lon/? AS INTEGER) gx, COUNT(*) n, AVG(lat) lat, AVG(lon) lon FROM facilities WHERE lat IS NOT NULL AND lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? GROUP BY 1,2`).bind(cell, cell, box[0], box[2], box[1], box[3]).all<any>()).results;
    return c.json({ plan: a.plan, clusters: rows.map(r => ({ n: Number(r.n), lat: +Number(r.lat).toFixed(4), lon: +Number(r.lon).toFixed(4) })), upgrade: upgradeFor(a) });
  }
  const full = entitled(a, 'facility.detail');
  const cols = full ? 'id,name,operator,type,subtype,status,lsd,lat,lon' : 'id,name,lsd,lat,lon';
  let rows: any[];
  if (q) {
    // Free accounts can't search by operator: the results would give the operator away.
    const like = `%${q.toUpperCase()}%`;
    rows = (await c.env.DB.prepare(`SELECT ${cols} FROM facilities WHERE lat IS NOT NULL AND (UPPER(name) LIKE ? OR UPPER(lsd) LIKE ? OR UPPER(id) LIKE ?${full ? ' OR UPPER(operator) LIKE ?' : ''}) ORDER BY name LIMIT 60`).bind(like, like, like, ...(full ? [like] : [])).all<any>()).results;
  } else if (box) {
    if (box[2] - box[0] > 3 || box[3] - box[1] > 2) return c.json({ plan: a.plan, facilities: [], zoomIn: true, upgrade: upgradeFor(a) });
    rows = (await c.env.DB.prepare(`SELECT ${cols} FROM facilities WHERE lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? ${full ? `ORDER BY CASE WHEN UPPER(status) LIKE 'ACTIVE%' THEN 0 ELSE 1 END` : ''} LIMIT 1500`).bind(box[0], box[2], box[1], box[3]).all<any>()).results;
  } else throw fail(400, { error: 'Search for a facility, or move the map.' });
  return c.json({ plan: a.plan, facilities: full ? rows.map(r => ({ ...r, operator_name: titleCase(r.operator) })) : rows, upgrade: upgradeFor(a) });
});

/** Public facts about one facility (no company data: that's the Team facility page at /api/ops/sites/facility). */
export async function facilityFacts(env: Env, id: string) {
  const f = await env.DB.prepare('SELECT * FROM facilities WHERE id=?').bind(id).first<any>();
  if (!f) return null;
  const here = { lat: f.lat, lon: f.lon }, box = 0.12;
  const [lic, spuds, near] = await Promise.all([
    env.DB.prepare(`SELECT licence, well_name, licensee, issued_date, substance, lat, lon FROM licences WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? ORDER BY issued_date DESC LIMIT 40`).bind(f.lat - box, f.lat + box, f.lon - box * 1.7, f.lon + box * 1.7).all<any>().then(r => r.results),
    env.DB.prepare(`SELECT uwi, well_name, licensee, activity_at, contractor, rig, lat, lon FROM spuds WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? ORDER BY activity_at DESC LIMIT 20`).bind(f.lat - box, f.lat + box, f.lon - box * 1.7, f.lon + box * 1.7).all<any>().then(r => r.results),
    env.DB.prepare(`SELECT id, name, operator, type, status, lsd, lat, lon FROM facilities WHERE id<>? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 200`).bind(f.id, f.lat - 0.05, f.lat + 0.05, f.lon - 0.08, f.lon + 0.08).all<any>().then(r => r.results),
  ]);
  const within = (rows: any[], k: number) => rows.filter(r => r.lat != null && km(here, r) <= k).map(r => ({ ...r, km: +km(here, r).toFixed(1) }));
  return {
    facility: { ...f, operator_name: titleCase(f.operator) },
    drilling: { licences: within(lic, 15).slice(0, 10), spuds: within(spuds, 15).slice(0, 8) },
    nearby: within(near, 5).sort((x, y) => x.km - y.km).slice(0, 10).map(n => ({ ...n, operator_name: titleCase(n.operator) })),
    directions: f.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${f.lat},${f.lon}` : null,
    source: 'Petrinex facility list; AER ST1 licences and ST49 spud reports',
  };
}

explore.get('/facility/:id', async c => {
  const a = await who(c);
  if (!entitled(a, 'explore.pins')) { const r = refusal(a, 'explore.pins'); throw fail(r.status, r.body); }
  limit(c, a, 'one', 0, 300);
  if (!entitled(a, 'facility.detail')) {
    const f = await c.env.DB.prepare('SELECT id, name, lsd, lat, lon FROM facilities WHERE id=?').bind(c.req.param('id')).first<any>();
    if (!f) throw fail(404, { error: 'No facility with that id.' });
    return c.json({ plan: a.plan, facility: f, locked: LOCKED_FIELDS, upgrade: upgradeFor(a) });
  }
  const facts = await facilityFacts(c.env, c.req.param('id'));
  if (!facts) throw fail(404, { error: 'No facility with that id.' });
  const summary = a.user ? await c.env.DB.prepare(`SELECT body, created_at FROM writeups WHERE user_id=? AND topic=? ORDER BY created_at DESC LIMIT 1`).bind(a.user.id, `facility:${facts.facility.id}`).first<any>() : null;
  return c.json({ plan: a.plan, ...facts, summary: summary ? { ...JSON.parse(summary.body), created_at: summary.created_at } : null, team: !!a.companyId && a.plan === 'team' });
});

/** Market activity. Totals for everyone; operator ranking and the activity list with Individual or Team. */
explore.get('/market', async c => {
  const a = await needEnt(c, 'market.totals');
  limit(c, a, 'mkt', 120, 300);
  const db = c.env.DB, d7 = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const [fac, lic7, sp7, rigs, last] = await Promise.all([
    db.prepare('SELECT COUNT(*) n FROM facilities').first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) n FROM licences WHERE issued_date>=?').bind(d7).first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) n FROM spuds WHERE activity_at>=?').bind(d7).first<{ n: number }>(),
    db.prepare("SELECT COUNT(DISTINCT contractor||'#'||rig) n FROM spuds WHERE activity_at>=?").bind(d7).first<{ n: number }>(),
    db.prepare('SELECT MAX(ran_at) at FROM ingest_runs WHERE ok=1').first<any>(),
  ]);
  const totals = { facilities: Number(fac?.n ?? 0), licences7: Number(lic7?.n ?? 0), spuds7: Number(sp7?.n ?? 0), rigs7: Number(rigs?.n ?? 0), updated: last?.at ?? null };
  if (!entitled(a, 'market.full')) return c.json({ plan: a.plan, totals, upgrade: upgradeFor(a), source: 'AER ST1 and ST49, Petrinex' });
  const days = Math.min(120, Math.max(7, Number(c.req.query('days') ?? 30) || 30));
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const area = (c.req.query('area') ?? '').trim().toUpperCase().slice(0, 40);
  const sp = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) spuds, COUNT(DISTINCT contractor||'#'||rig) rigs, MAX(activity_at) last FROM spuds WHERE activity_at>=? ${area ? 'AND (UPPER(field_centre) LIKE ? OR UPPER(well_name) LIKE ?)' : ''} GROUP BY 1`).bind(since, ...(area ? [`%${area}%`, `%${area}%`] : [])).all<any>()).results;
  const li = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) licences FROM licences WHERE issued_date>=? ${area ? 'AND (UPPER(field) LIKE ? OR UPPER(well_name) LIKE ?)' : ''} GROUP BY 1`).bind(since, ...(area ? [`%${area}%`, `%${area}%`] : [])).all<any>()).results;
  const m = new Map<string, any>();
  for (const r of sp) m.set(r.op, { operator: titleCase(r.op), spuds: Number(r.spuds), rigs: Number(r.rigs), last: r.last, licences: 0 });
  for (const r of li) { const o = m.get(r.op) ?? { operator: titleCase(r.op), spuds: 0, rigs: 0, last: '' }; o.licences = Number(r.licences); m.set(r.op, o); }
  const operators = [...m.values()].map(o => ({ ...o, score: o.licences + o.spuds * 2 + o.rigs * 3 })).sort((x, y) => y.score - x.score).slice(0, 30);
  const recent = (await db.prepare(`SELECT 'spud' kind, uwi id, well_name name, licensee AS operator, activity_at AS day, contractor, rig FROM spuds WHERE activity_at>=? ORDER BY activity_at DESC LIMIT 15`).bind(d7).all<any>()).results
    .map(r => ({ ...r, operator: titleCase(r.operator) }));
  return c.json({ plan: a.plan, totals, days, area, operators, recent, source: 'AER ST1 and ST49, Petrinex' });
});

/** LSD → GPS on the provincial grid. Anyone, rate limited. */
explore.get('/lsd', async c => {
  const a = await needEnt(c, 'lsd.lookup');
  if (a.plan === 'anonymous' && !allow(`ex:lsd:${ipOf(c)}`, 10, 86400_000)) throw fail(429, { error: 'Ten lookups a day without an account. Create a free account for more.', upgrade: 'free' });
  limit(c, a, 'lsd', 1000, 200);
  const l = parseLsd(c.req.query('q') ?? '');
  if (!l) throw fail(400, { error: 'Type an LSD like 10-09-053-13W5, or a quarter like NE-09-053-13W5.' });
  const loc = await lsdLocation(l);
  if (!loc) throw fail(404, { error: `${fmtLsd(l)} is not on the Alberta Township System grid.` });
  return c.json({ lsd: l.quarter ? `${l.quarter}-${fmtLsd(l).slice(3)}` : fmtLsd(l), lat: loc.lat, lon: loc.lon, directions: `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lon}`, source: 'Government of Alberta, Alberta Township System v4.1' });
});

// ---------- AI: facility summaries and sourced write-ups (counted against the monthly cap) ----------
async function spendAi(c: Ctx, a: Access) {
  if (!a.user || isGuest(a.user)) throw fail(403, { error: a.user ? 'The demo does not write AI summaries. Book a walkthrough to see one on your data.' : 'Sign in first.' });
  const used = (await c.env.DB.prepare('SELECT questions FROM ai_usage WHERE user_id=? AND month=?').bind(a.user.id, month()).first<any>())?.questions ?? 0;
  if (used >= AI_CAP[a.plan]) throw fail(429, { error: `You have used this month's ${AI_CAP[a.plan]} AI summaries. They reset on the 1st.` });
}
async function recordAi(c: Ctx, a: Access, usd: number) {
  const r = await c.env.DB.prepare('UPDATE ai_usage SET questions=questions+1, cost_usd=cost_usd+? WHERE user_id=? AND month=?').bind(usd, a.user!.id, month()).run();
  if (!(r as any).meta?.changes) await c.env.DB.prepare('INSERT OR REPLACE INTO ai_usage (user_id, month, questions, cost_usd) VALUES (?,?,1,?)').bind(a.user!.id, month(), usd).run();
}
const WRITEUP_TOOL = { name: 'writeup', description: 'The write-up', input_schema: { type: 'object', properties: { title: { type: 'string' }, paragraphs: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'integer' } } }, required: ['text', 'cites'] } } }, required: ['title', 'paragraphs'] } };
const WRITEUP_SYSTEM = 'You write short, plain-language industry notes for oilfield service companies in Alberta. Use only the numbered sources given; every paragraph cites the source numbers it relies on. 2 to 4 short paragraphs. Say what the activity means for a service company (where work is coming, who is busy). No emoji, no hype, no guessing beyond the sources, never use he or she for people.';

async function writeup(c: Ctx, a: Access, topic: string, heading: string, sources: { label: string; url?: string; text: string }[]) {
  if (!sources.length) throw fail(400, { error: 'There is no public activity to write about there yet.' });
  const meter = newMeter();
  const numbered = sources.slice(0, 40).map((s, i) => ({ n: i + 1, ...s }));
  const r = await claude(c.env, meter, 'sr-haiku', {
    max_tokens: 900, system: WRITEUP_SYSTEM, tools: [WRITEUP_TOOL], tool_choice: { type: 'tool', name: 'writeup' },
    messages: [{ role: 'user', content: `${heading}\n\nSources:\n${numbered.map(s => `[${s.n}] ${s.label}: ${s.text}`).join('\n')}` }],
  });
  const x = r.content.find((p: any) => p.type === 'tool_use')?.input;
  const ok = new Set(numbered.map(s => s.n));
  const paragraphs = (x?.paragraphs ?? []).slice(0, 5).map((p: any) => ({ text: String(p.text ?? '').slice(0, 900), cites: (p.cites ?? []).map(Number).filter((n: number) => ok.has(n)) })).filter((p: any) => p.text);
  if (!paragraphs.length) throw fail(502, { error: 'The write-up came back empty. Try again.' });
  const used = new Set(paragraphs.flatMap((p: any) => p.cites));
  const body = { title: String(x?.title ?? heading).slice(0, 140), paragraphs, sources: numbered.filter(s => used.has(s.n)).map(({ n, label, url }) => ({ n, label, url: url ?? null })) };
  await recordAi(c, a, meter.usd);
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO writeups (id,user_id,topic,body,cost_usd,created_at) VALUES (?,?,?,?,?,?)').bind(id, a.user!.id, topic, JSON.stringify(body), meter.usd, nowIso()).run();
  return { id, ...body, created_at: nowIso() };
}

explore.post('/facility/:id/summary', async c => {
  const a = await needEnt(c, 'ai.summary'); await spendAi(c, a);
  const facts = await facilityFacts(c.env, c.req.param('id')); if (!facts) throw fail(404, { error: 'No facility with that id.' });
  const f = facts.facility;
  const sources = [
    { label: `Petrinex facility ${f.id}`, text: `${f.name}, operated by ${f.operator_name}, ${f.type ?? ''} ${f.subtype ?? ''}, status ${f.status ?? 'unknown'}, LSD ${f.lsd ?? ''}.` },
    ...facts.drilling.licences.map((l: any) => ({ label: `AER licence ${l.licence}`, text: `${l.well_name}, ${l.licensee}, issued ${l.issued_date}, ${l.substance ?? ''}, ${l.km} km away.` })),
    ...facts.drilling.spuds.map((s: any) => ({ label: `AER spud ${s.uwi}`, text: `${s.well_name}, ${s.licensee}, spudded ${String(s.activity_at).slice(0, 10)} by ${s.contractor} rig ${s.rig}, ${s.km} km away.` })),
    ...facts.nearby.slice(0, 6).map((n: any) => ({ label: `Petrinex facility ${n.id}`, text: `${n.name}, ${n.operator_name}, ${n.type ?? ''}, ${n.status ?? ''}, ${n.km} km away.` })),
  ];
  return c.json(await writeup(c, a, `facility:${f.id}`, `Write a short note on facility ${f.name} (${f.lsd}) and the activity around it.`, sources));
});

/** A sourced write-up about an operator or an area (town, field or LSD). */
explore.post('/writeup', async c => {
  const a = await needEnt(c, 'writeups'); await spendAi(c, a);
  const b = await c.req.json<{ kind: string; value: string }>().catch(() => ({ kind: '', value: '' }));
  const v = String(b.value ?? '').trim().toUpperCase().slice(0, 60);
  if (!v) throw fail(400, { error: 'Name an operator or an area.' });
  const since = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
  const db = c.env.DB;
  let sources: { label: string; url?: string; text: string }[] = [];
  if (b.kind === 'operator') {
    const lic = (await db.prepare(`SELECT licence, well_name, field, issued_date, substance FROM licences WHERE UPPER(licensee) LIKE ? AND issued_date>=? ORDER BY issued_date DESC LIMIT 20`).bind(`%${v}%`, since).all<any>()).results;
    const sp = (await db.prepare(`SELECT uwi, well_name, activity_at, contractor, rig FROM spuds WHERE UPPER(licensee) LIKE ? AND activity_at>=? ORDER BY activity_at DESC LIMIT 15`).bind(`%${v}%`, since).all<any>()).results;
    sources = [...lic.map(l => ({ label: `AER licence ${l.licence}`, text: `${l.well_name}, field ${l.field}, issued ${l.issued_date}, ${l.substance ?? ''}.` })), ...sp.map(s => ({ label: `AER spud ${s.uwi}`, text: `${s.well_name}, spudded ${String(s.activity_at).slice(0, 10)} by ${s.contractor} rig ${s.rig}.` }))];
  } else {
    const lic = (await db.prepare(`SELECT licence, well_name, licensee, field, issued_date FROM licences WHERE (UPPER(field) LIKE ? OR UPPER(well_name) LIKE ? OR UPPER(surface_lsd) LIKE ?) AND issued_date>=? ORDER BY issued_date DESC LIMIT 20`).bind(`%${v}%`, `%${v}%`, `%${v}%`, since).all<any>()).results;
    const sp = (await db.prepare(`SELECT uwi, well_name, licensee, activity_at, contractor, rig FROM spuds WHERE (UPPER(field_centre) LIKE ? OR UPPER(well_name) LIKE ?) AND activity_at>=? ORDER BY activity_at DESC LIMIT 15`).bind(`%${v}%`, `%${v}%`, since).all<any>()).results;
    sources = [...lic.map(l => ({ label: `AER licence ${l.licence}`, text: `${l.well_name}, ${l.licensee}, field ${l.field}, issued ${l.issued_date}.` })), ...sp.map(s => ({ label: `AER spud ${s.uwi}`, text: `${s.well_name}, ${s.licensee}, spudded ${String(s.activity_at).slice(0, 10)} by ${s.contractor} rig ${s.rig}.` }))];
  }
  const news = (await db.prepare(`SELECT title, link, source, published_at FROM news_items WHERE UPPER(title) LIKE ? ORDER BY published_at DESC LIMIT 6`).bind(`%${v}%`).all<any>()).results;
  sources.push(...news.map(n => ({ label: `${n.source}, ${String(n.published_at).slice(0, 10)}`, url: n.link, text: n.title })));
  return c.json(await writeup(c, a, `${b.kind === 'operator' ? 'operator' : 'area'}:${v}`, `Write a short note on recent public activity for ${b.kind === 'operator' ? 'the operator' : 'the area'} ${titleCase(v)} over the last 60 days.`, sources));
});

explore.get('/writeups', async c => {
  const a = await needEnt(c, 'writeups');
  if (!a.user) throw fail(401, { error: 'Sign in first.' });
  const rows = (await c.env.DB.prepare('SELECT id, topic, body, created_at FROM writeups WHERE user_id=? ORDER BY created_at DESC LIMIT 30').bind(a.user.id).all<any>()).results;
  return c.json({ writeups: rows.map(r => ({ id: r.id, topic: r.topic, created_at: r.created_at, ...JSON.parse(r.body) })) });
});

/** Industry headlines from public feeds (title and link only; we link out). */
explore.get('/news', async c => {
  await needEnt(c, 'news');
  const q = (c.req.query('q') ?? '').trim().toUpperCase().slice(0, 40);
  const rows = (await c.env.DB.prepare(`SELECT id, source, title, link, published_at FROM news_items ${q ? 'WHERE UPPER(title) LIKE ?' : ''} ORDER BY published_at DESC LIMIT 30`).bind(...(q ? [`%${q}%`] : [])).all<any>()).results;
  return c.json({ news: rows });
});

/** End-of-day share prices. Empty until the founder approves a data source (docs/TIERS-PLAN.md section 8). */
explore.get('/stocks', async c => {
  await needEnt(c, 'stocks');
  const syms = (c.req.query('symbols') ?? '').toUpperCase().split(',').map(s => s.trim()).filter(s => /^[A-Z0-9.\-]{1,12}$/.test(s)).slice(0, 20);
  const rows = (await c.env.DB.prepare(`SELECT symbol, day, close, change_pct, source FROM stock_prices ${syms.length ? `WHERE symbol IN (${syms.map(() => '?').join(',')})` : ''} ORDER BY day DESC LIMIT 400`).bind(...syms).all<any>()).results;
  const latest = new Map<string, any>(); for (const r of rows) if (!latest.has(r.symbol)) latest.set(r.symbol, r);
  return c.json({ connected: rows.length > 0, prices: [...latest.values()], note: rows.length ? 'End-of-day closing prices.' : 'Share prices are not connected yet. Service Road is choosing an end-of-day data source.' });
});

// ---------- plans: request one (no billing), and the platform owner grants it ----------
explore.post('/request', async c => {
  const a = await who(c);
  if (!a.user) throw fail(401, { error: 'Create a free account first, then ask for a plan.', upgrade: 'free' });
  if (isGuest(a.user)) throw fail(403, { error: 'The demo is read-only. Book a walkthrough at serviceroad.ca.' });
  const b = await c.req.json<any>().catch(() => ({}));
  const plan = b.plan === 'team' ? 'team' : 'individual';
  if (!allow(`ex:req:${a.user.id}`, 5, 86400_000)) throw fail(429, { error: 'We have your request. Someone will be in touch.' });
  const s = (v: any, n: number) => String(v ?? '').trim().slice(0, n);
  const row = { id: crypto.randomUUID(), name: s(b.name || a.user.name, 80), company: s(b.company || a.user.company, 80), phone: s(b.phone, 30), message: s(b.message, 1000) };
  await c.env.DB.prepare('INSERT INTO plan_requests (id,user_id,plan,name,company,phone,message,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(row.id, a.user.id, plan, row.name, row.company, row.phone, row.message, nowIso()).run();
  // Tell Service Road. Only from the live app: local test runs must never email anyone.
  const to = String(c.env.ADMIN_CONTACT ?? '').replace(/^mailto:/, '');
  if (to && String(c.env.APP_URL ?? '').startsWith('https://')) {
    await sendEmail(c.env, [to], `Plan request: ${plan} from ${row.name || 'a new account'}`, shell('Plan request', `<p><b>${esc(row.name)}</b> (${esc(a.user.username ?? '')}) at ${esc(row.company)} asked for <b>${plan}</b>.</p><p>${esc(row.message)}</p><p>Grant it in the explorer's admin page.</p>`), `${row.name} asked for ${plan}.`).catch(() => {});
  }
  return c.json({ ok: true, message: plan === 'team' ? 'Thanks. Service Road will contact you to set up your company.' : 'Thanks. Service Road will contact you to start Individual. No card is charged here.' });
});

async function owner(c: Ctx) { const a = await who(c); if (!a.platformOwner) throw fail(403, { error: 'Service Road only.' }); return a; }

explore.get('/admin', async c => {
  await owner(c);
  const [requests, subs, kinds] = await Promise.all([
    c.env.DB.prepare(`SELECT r.*, u.username, u.email FROM plan_requests r LEFT JOIN users u ON u.id=r.user_id ORDER BY CASE WHEN r.status='open' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 100`).all<any>().then(r => r.results),
    c.env.DB.prepare(`SELECT s.*, u.username, u.email, co.name AS company_name FROM subscriptions s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN companies co ON co.id=s.company_id ORDER BY s.created_at DESC LIMIT 200`).all<any>().then(r => r.results),
    c.env.DB.prepare(`SELECT kind, COUNT(*) n FROM users WHERE id NOT LIKE 'guest-%' GROUP BY kind`).all<any>().then(r => r.results),
  ]);
  return c.json({ requests, subscriptions: subs, accounts: Object.fromEntries(kinds.map((k: any) => [k.kind, Number(k.n)])) });
});

/** Grant a plan by hand: { who: username or email, plan, period_end?, note?, request_id? } or { company_id, plan:'team', status } */
explore.post('/admin/grant', async c => {
  const a = await owner(c);
  const b = await c.req.json<any>().catch(() => ({}));
  const now = nowIso(), by = a.user!.name || a.user!.email;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(String(b.period_end ?? '')) ? b.period_end : null;
  if (b.company_id) {
    const co = await c.env.DB.prepare('SELECT id FROM companies WHERE id=?').bind(b.company_id).first<any>(); if (!co) throw fail(404, { error: 'No company with that id.' });
    await c.env.DB.prepare(`INSERT INTO subscriptions (id,company_id,plan,status,source,period_end,granted_by,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), co.id, 'team', b.status === 'ended' ? 'ended' : 'active', 'manual', end, by, String(b.note ?? '').slice(0, 200), now).run();
    return c.json({ ok: true });
  }
  if (b.plan !== 'individual') throw fail(400, { error: 'People get Individual; Teams are companies.' });
  const key = String(b.who ?? '').trim().toLowerCase();
  const u = key ? await c.env.DB.prepare(`SELECT id FROM users WHERE (username=? OR email=?) AND id NOT LIKE 'guest-%'`).bind(key, key).first<any>() : null;
  if (!u) throw fail(404, { error: 'No account with that username or email.' });
  await c.env.DB.prepare(`UPDATE subscriptions SET status='ended', ended_at=? WHERE user_id=? AND plan='individual' AND status='active'`).bind(now, u.id).run();
  await c.env.DB.prepare(`INSERT INTO subscriptions (id,user_id,plan,status,source,period_end,granted_by,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), u.id, 'individual', 'active', 'manual', end, by, String(b.note ?? '').slice(0, 200), now).run();
  if (b.request_id) await c.env.DB.prepare(`UPDATE plan_requests SET status='granted', answered_at=?, answered_by=? WHERE id=?`).bind(now, by, b.request_id).run();
  return c.json({ ok: true });
});

explore.post('/admin/end/:id', async c => {
  await owner(c);
  await c.env.DB.prepare(`UPDATE subscriptions SET status='ended', ended_at=? WHERE id=?`).bind(nowIso(), c.req.param('id')).run();
  return c.json({ ok: true });
});
explore.post('/admin/decline/:id', async c => {
  const a = await owner(c);
  try { await declineCompanyRequest(c.env, c.req.param('id'), a.user!.name || a.user!.email); } catch (e: any) { throw fail(e.status ?? 400, { error: e.message }); }
  return c.json({ ok: true });
});
/** Approve a company sign-up: creates the company in its own schema and makes the requester its owner. */
explore.post('/admin/approve/:id', async c => {
  const a = await owner(c);
  try { return c.json({ ok: true, ...(await approveCompanyRequest(c.env, c.req.param('id'), a.user!.name || a.user!.email)) }); }
  catch (e: any) { throw fail(e.status ?? 400, { error: e.message }); }
});

/** Team mode guard for market routes elsewhere in the app (legacy /api/* market endpoints, /api/ops/sites, prospects). */
export async function marketGuard(c: Ctx, next: () => Promise<void>) {
  const a = await who(c);
  if (a.mode === 'team') { const r = refusal(a, 'market.full'); return c.json(r.body, r.status as any); }
  return next();
}
