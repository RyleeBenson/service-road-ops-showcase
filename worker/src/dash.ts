// Dashboards a person builds (docs/TIERS-PLAN.md section 2). Market dashboards (Individual and Team in market mode)
// hold market widgets; Team dashboards (Team mode) hold widgets about the company's own trucks and people.
// Widgets only choose what to show: each one reads an API that already checks plan, mode and role on the server,
// so adding a widget never widens access. Saved in the control plane.
import { Hono, type Context } from 'hono';
import type { Env, User } from './env';
import { access, entitled, refusal, type Access } from './plans';
import { can, need, type Role } from './ops/tenant';
import { localToday } from './ops/sample';
import { isGuest } from './guest';

type Ctx = Context<{ Bindings: Env; Variables: any }>;
export const dash = new Hono<{ Bindings: Env; Variables: any }>();
const fail = (status: number, body: any) => Object.assign(new Error(body.error), { status, body });
dash.onError((e: any, c) => c.json(e.body ?? { error: e.message }, (e.status ?? 400) as any));

/** The widget list. `need` is an entitlement (market) or a role permission from CAN (team). */
export const WIDGETS: Record<'market' | 'team', { type: string; label: string; need: string; settings: string[] }[]> = {
  market: [
    { type: 'market_totals', label: 'Activity this week', need: 'market.totals', settings: [] },
    { type: 'operators', label: 'Busiest operators', need: 'market.full', settings: ['days', 'area'] },
    { type: 'activity', label: 'New wells spudded', need: 'market.full', settings: [] },
    { type: 'news', label: 'Industry headlines', need: 'news', settings: ['q'] },
    { type: 'writeups', label: 'AI write-ups with sources', need: 'writeups', settings: [] },
    { type: 'stocks', label: 'Share prices (end of day)', need: 'stocks', settings: ['symbols'] },
  ],
  team: [
    { type: 'fleet_map', label: 'Trucks on the map', need: 'ops.read', settings: ['yard'] },
    { type: 'fleet', label: 'Every truck', need: 'ops.read', settings: ['yard', 'status'] },
    { type: 'people', label: 'Every person', need: 'ops.read', settings: ['yard', 'status'] },
    { type: 'journeys', label: 'Check-ins and journeys', need: 'ops.read', settings: [] },
    { type: 'board', label: "Today's jobs", need: 'ops.read', settings: [] },
    { type: 'approvals', label: 'Tickets waiting for approval', need: 'tickets.approve', settings: [] },
    { type: 'safety', label: 'Safety to review', need: 'safety.review', settings: [] },
    { type: 'revenue', label: 'Revenue and money owed', need: 'finance', settings: [] },
  ],
};
const DEFAULTS: Record<'market' | 'team', string[]> = {
  market: ['market_totals', 'operators', 'news', 'activity'],
  team: ['fleet_map', 'fleet', 'people', 'journeys', 'board'],
};

async function who(c: Ctx) {
  const a = await access(c.env, c.get('user') as User, { company: c.req.header('x-company') ?? undefined, mode: c.req.header('x-mode') ?? undefined });
  return a;
}
const allowed = (a: Access, mode: 'market' | 'team', need: string) => mode === 'market' ? entitled(a, need) : !!a.role && can(a.role as Role, need);
const catalog = (a: Access, mode: 'market' | 'team') => WIDGETS[mode].filter(w => allowed(a, mode, w.need));
const SIZES = ['s', 'm', 'l'];

function clean(a: Access, mode: 'market' | 'team', raw: any) {
  const list = Array.isArray(raw) ? raw.slice(0, 16) : [];
  const ok = new Map(catalog(a, mode).map(w => [w.type, w]));
  return list.map((w: any, i: number) => {
    const def = ok.get(String(w?.type));
    if (!def) throw fail(400, { error: `"${String(w?.type ?? '')}" isn't a widget you can add here.` });
    const settings: Record<string, string> = {};
    for (const k of def.settings) if (w.settings?.[k] != null) settings[k] = String(w.settings[k]).slice(0, 80);
    return { id: String(w.id ?? `w${i}`).slice(0, 20), type: def.type, title: String(w.title ?? def.label).slice(0, 60), size: SIZES.includes(w.size) ? w.size : 'm', settings };
  });
}
const row = (r: any) => ({ ...r, widgets: JSON.parse(r.widgets || '[]') });

/** My dashboards for the mode I'm in, the ones published to my role, and the widgets I can add. */
dash.get('/', async c => {
  const a = await who(c);
  const mode = a.mode;
  const build = entitled(a, mode === 'team' ? 'dashboard.team' : 'dashboard.market');
  const guest = isGuest(c.get('user') as User);   // the demo is read-only: guests look at the suggested layout
  // Field staff can't build, but they see dashboards an owner published to their role.
  if (!build && !(mode === 'team' && a.companyId)) { const r = refusal(a, 'dashboard.market'); throw fail(r.status, r.body); }
  const u = c.get('user') as User;
  const mine = !build ? [] : mode === 'team'
    ? (await c.env.DB.prepare(`SELECT * FROM dashboards WHERE user_id=? AND mode='team' AND company_id=? ORDER BY created_at`).bind(u.id, a.companyId).all<any>()).results
    : (await c.env.DB.prepare(`SELECT * FROM dashboards WHERE user_id=? AND mode='market' ORDER BY created_at`).bind(u.id).all<any>()).results;
  const shared = a.companyId && a.role ? (await c.env.DB.prepare(`SELECT * FROM dashboards WHERE company_id=? AND mode=? AND shared_role=? AND user_id<>? ORDER BY created_at`).bind(a.companyId, mode, a.role, u.id).all<any>()).results : [];
  return c.json({
    mode, plan: a.plan, canBuild: build && !guest, canShare: !guest && mode === 'team' && entitled(a, 'dashboard.share') && a.role === 'owner',
    catalog: catalog(a, mode), dashboards: mine.map(row), max: a.plan === 'individual' ? 1 : 20,
    // A published dashboard only shows the widgets the viewer's role can use (a crew member never gets a money widget).
    shared: shared.map(r => { const d = row(r); return { ...d, readOnly: true, widgets: d.widgets.filter((w: any) => { const def = WIDGETS[mode].find(x => x.type === w.type); return !!def && allowed(a, mode, def.need); }) }; }),
    suggested: !build ? [] : DEFAULTS[mode].filter(t => catalog(a, mode).some(w => w.type === t)).map((type, i) => ({ id: `w${i}`, type, title: WIDGETS[mode].find(w => w.type === type)!.label, size: type === 'fleet_map' ? 'l' : 'm', settings: {} })),
  });
});

dash.post('/', async c => {
  const a = await who(c);
  const b = await c.req.json<any>().catch(() => ({}));
  const mode = b.mode === 'team' ? 'team' : 'market';
  if (mode !== a.mode) throw fail(403, { error: mode === 'team' ? 'Switch to Team mode to build a Team dashboard.' : a.mode === 'team' ? 'You are in Team mode. Switch to market mode to build a market dashboard.' : 'Team dashboards are part of the Team plan.' });
  if (!entitled(a, mode === 'team' ? 'dashboard.team' : 'dashboard.market')) { const r = refusal(a, mode === 'team' ? 'dashboard.team' : 'dashboard.market'); throw fail(r.status, r.body); }
  const u = c.get('user') as User;
  const n = (await c.env.DB.prepare('SELECT COUNT(*) n FROM dashboards WHERE user_id=?').bind(u.id).first<{ n: number }>())?.n ?? 0;
  const max = a.plan === 'individual' ? 1 : 20;
  if (Number(n) >= max) throw fail(403, { error: a.plan === 'individual' ? 'Individual includes one dashboard. Edit the one you have, or talk to us about Teams.' : 'That is a lot of dashboards. Remove one first.' });
  const id = crypto.randomUUID(), now = new Date().toISOString();
  await c.env.DB.prepare('INSERT INTO dashboards (id,user_id,company_id,mode,name,widgets,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, u.id, mode === 'team' ? a.companyId : null, mode, String(b.name ?? 'My dashboard').slice(0, 60) || 'My dashboard', JSON.stringify(clean(a, mode, b.widgets)), now, now).run();
  return c.json({ id });
});

async function mineOr404(c: Ctx) {
  const u = c.get('user') as User;
  const d = await c.env.DB.prepare('SELECT * FROM dashboards WHERE id=? AND user_id=?').bind(c.req.param('id'), u.id).first<any>();
  if (!d) throw fail(404, { error: 'No dashboard of yours with that id.' });
  return d;
}
dash.put('/:id', async c => {
  const a = await who(c); const d = await mineOr404(c);
  if (d.mode !== a.mode) throw fail(403, { error: 'Switch modes to edit that dashboard.' });
  const b = await c.req.json<any>().catch(() => ({}));
  await c.env.DB.prepare('UPDATE dashboards SET name=?, widgets=?, updated_at=? WHERE id=?')
    .bind(String(b.name ?? d.name).slice(0, 60) || d.name, JSON.stringify(b.widgets ? clean(a, d.mode, b.widgets) : JSON.parse(d.widgets)), new Date().toISOString(), d.id).run();
  return c.json({ ok: true });
});
dash.delete('/:id', async c => {
  const d = await mineOr404(c);
  await c.env.DB.prepare('DELETE FROM dashboards WHERE id=?').bind(d.id).run();
  return c.json({ ok: true });
});
/** An owner publishes a Team dashboard to everyone with one role (or takes it back with role: null). */
dash.post('/:id/share', async c => {
  const a = await who(c); const d = await mineOr404(c);
  if (d.mode !== 'team' || a.role !== 'owner' || !entitled(a, 'dashboard.share')) throw fail(403, { error: 'Only an owner can publish a Team dashboard to a role.' });
  const { role } = await c.req.json<{ role: string | null }>().catch(() => ({ role: null }));
  if (role != null && !['dispatcher', 'office', 'sales', 'field'].includes(role)) throw fail(400, { error: 'Pick dispatcher, office, sales or field.' });
  await c.env.DB.prepare('UPDATE dashboards SET shared_role=? WHERE id=?').bind(role, d.id).run();
  return c.json({ ok: true });
});

// ---------- Team view: every truck and every person, for the Team dashboard (mounted under /api/ops) ----------
export const teamView = new Hono<{ Bindings: Env; Variables: any }>();
teamView.get('/', async c => {
  const t = need(c, 'ops.read'); const db = t.db;
  const today = localToday(t.company.timezone);
  const nowLocal = new Intl.DateTimeFormat('sv-SE', { timeZone: t.company.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(' ', 'T');
  const next = new Date(Date.parse(today + 'T12:00:00Z') + 86400_000).toISOString().slice(0, 10);
  const [units, pos, people, bookings, crew, clocks, journeys] = await Promise.all([
    db.prepare(`SELECT u.id, u.unit_no, u.type, u.status, u.status_note, y.name yard, u.yard_id FROM units u LEFT JOIN yards y ON y.id=u.yard_id WHERE u.status<>'retired' ORDER BY u.unit_no`).all<any>().then(r => r.results),
    db.prepare(`SELECT unit_id, at, lat, lon, speed_kmh, status, place FROM unit_positions`).all<any>().then(r => r.results),
    db.prepare(`SELECT p.id, p.name, p.position, p.status, p.on_call, y.name yard, p.yard_id FROM people p LEFT JOIN yards y ON y.id=p.yard_id WHERE p.status<>'inactive' ORDER BY p.name`).all<any>().then(r => r.results),
    db.prepare(`SELECT b.id, b.unit_id, b.kind, b.note, b.start_at, b.end_at, j.number, j.title, c.name customer, s.lsd FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE b.start_at < ? AND b.end_at > ?`).bind(next + 'T00:00', today + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT cr.booking_id, cr.person_id, cr.role FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.start_at < ? AND b.end_at > ?`).bind(next + 'T00:00', today + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT person_id, action, at FROM observations WHERE kind='clock' AND work_date=? ORDER BY at`).bind(today).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT person_id, status, to_label, next_due_at, alert_level, last_checkin_at FROM journeys WHERE (closed_at IS NULL OR closed_at='') AND status<>'closed'`).all<any>().then(r => r.results).catch(() => [] as any[]),
  ]);
  const nameOf = new Map(people.map(p => [p.id, p.name]));
  const nowB = (b: any) => b.start_at <= nowLocal && b.end_at > nowLocal;
  const trucks = units.map(u => {
    const p = pos.find(x => x.unit_id === u.id);
    const mine = bookings.filter(b => b.unit_id === u.id).sort((x, y) => x.start_at.localeCompare(y.start_at));
    const cur = mine.find(nowB) ?? mine.find(b => b.start_at > nowLocal) ?? null;
    const crewNow = cur ? crew.filter(x => x.booking_id === cur.id).map(x => ({ name: nameOf.get(x.person_id) ?? '', role: x.role })) : [];
    const state = u.status === 'shop' || u.status === 'down' ? 'in the shop' : cur && nowB(cur) ? 'on a job' : cur ? 'booked later' : 'free';
    return { id: u.id, unit_no: u.unit_no, type: u.type, yard: u.yard, yard_id: u.yard_id, status: u.status, note: u.status_note, state, job: cur ? { number: cur.number, title: cur.title || cur.note || (cur.kind && cur.kind !== 'job' ? cur.kind : ''), customer: cur.customer, kind: cur.kind, lsd: cur.lsd, start: cur.start_at, end: cur.end_at } : null, crew: crewNow, position: p ? { lat: p.lat, lon: p.lon, at: p.at, speed_kmh: p.speed_kmh, place: p.place } : null, jobsToday: mine.length };
  });
  const crewToday = new Map<string, any>(); for (const x of crew) { const b = bookings.find(bb => bb.id === x.booking_id); if (b && (!crewToday.has(x.person_id) || nowB(b))) crewToday.set(x.person_id, { b, unit: units.find(u => u.id === b.unit_id)?.unit_no }); }
  const folks = people.map(p => {
    const taps = clocks.filter(x => x.person_id === p.id); const last = taps[taps.length - 1];
    const j = journeys.find(x => x.person_id === p.id);
    const ct = crewToday.get(p.id);
    const state = j && Number(j.alert_level) > 0 ? 'check-in overdue' : last && last.action !== 'end' ? 'on shift' : last?.action === 'end' ? 'done for the day' : ct ? 'booked today' : p.status === 'off' ? 'off' : 'not booked';
    return { id: p.id, name: p.name, position: p.position, yard: p.yard, yard_id: p.yard_id, on_call: !!p.on_call, state, clock: last ? { action: last.action, at: last.at } : null, journey: j ? { status: j.status, to: j.to_label, next_due_at: j.next_due_at, overdue: Number(j.alert_level) > 0, last_checkin_at: j.last_checkin_at } : null, today: ct ? { unit: ct.unit, job: ct.b.number, title: ct.b.title, customer: ct.b.customer } : null };
  });
  const count = (xs: any[], k: string) => xs.reduce((m: any, x: any) => (m[x[k]] = (m[x[k]] ?? 0) + 1, m), {});
  return c.json({ today, trucks, people: folks, counts: { trucks: count(trucks, 'state'), people: count(folks, 'state') } });
});
