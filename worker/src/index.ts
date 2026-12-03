import { Hono } from 'hono';
import { smsHooks } from './sms';
import type { Env, User } from './env';
import { requestCode, verifyCode, currentUser, signOut } from './auth';
import { startGuest, guestGuard, isGuest, allow, ipOf, isClientHost, DEMO_TRY_URL } from './guest';
import { explore, marketGuard } from './explore';
import { signup } from './signup';
import { dash } from './dash';
import { pushToUser } from './push';
import { tile, staticSatellite } from './maps';
import { ingestAER } from './aer';
import { ingestNews } from './news';
import { runDispatch } from './agent';
import { reportEmail } from './render';
import { sendEmail, shell, esc } from './email';
import { terra, newMeter } from './ai';
import { ops, eveningSheets, mondayReports } from './ops/routes';
import { approveLink } from './ops/tickets';
import { icsFeed } from './ops/calendar';
import { rollDemo } from './ops/demo';
import { purgeOldPositions } from './ops/field';
import { journeyWatch } from './ops/safety';
import { registerAsk } from './ask';
import { runDueReports } from './ops/reports';
import { remindTasks } from './ops/accounts';
import { quoteLink } from './ops/quotes';
import { inboundFieldcap } from './ops/fieldcap';
import { companyDb } from './db/companies';

type Ctx = { Bindings: Env; Variables: any };
const app = new Hono<Ctx>();

app.use('/api/*', async (c, next) => {
  await next();
  c.header('cache-control', c.res.headers.get('cache-control') ?? 'private, no-store');
  c.header('x-content-type-options', 'nosniff');
});

const err = (c: any, e: unknown, status = 400) => c.json({ error: e instanceof Error ? e.message : String(e) }, status);

// ---------- public ----------
app.post('/api/auth/code', async c => {
  const { email } = await c.req.json<{ email: string }>();
  try { await requestCode(c.env, email, c.req.header('cf-connecting-ip') ?? 'local'); return c.json({ ok: true }); } catch (e) { return err(c, e); }
});
app.post('/api/auth/verify', async c => {
  const b = await c.req.json<{ email: string; code: string; name?: string; company?: string; phone?: string }>();
  try { const user = await verifyCode(c, b.email, b.code, b); return c.json({ user }); } catch (e) { return err(c, e); }
});
app.get('/api/health', c => c.json({ ok: true }));
// Scheduled jobs: last run of each, and whether any is overdue or failing (for an uptime check to alert on).
const STARTED = Date.now();
app.get('/api/health/jobs', async c => {
  const JOBS: [string, string, number][] = [['30 12 * * *', 'aer-ingest', 1560], ['15 13 * * *', 'morning-brief', 1560], ['0 2 * * *', 'crew-sheets', 1560], ['0 14 * * 1', 'monday-reports', 11520], ['0 8 * * *', 'nightly-roll', 1560], ['*/5 * * * *', 'journey-watch', 15], ['*/15 * * * *', 'reports-and-reminders', 40]];
  const rows = (await c.env.DB.prepare(`SELECT cron, MAX(finished_at) last, MAX(CASE WHEN ok=1 THEN finished_at END) last_ok FROM job_runs GROUP BY cron`).all<any>().catch(() => ({ results: [] as any[] }))).results;
  const now = Date.now();
  const jobs = JOBS.map(([cron, name, staleMin]) => {
    const r = rows.find(x => x.cron === cron);
    const lastOk = r?.last_ok ? Date.parse(r.last_ok) : 0;
    // A job that has never run is only overdue once this server has been up longer than its interval (after a deploy the weekly report waits for Monday).
    const waiting = !r?.last && now - STARTED <= staleMin * 60_000;
    return { name, lastRun: r?.last ?? null, lastOk: r?.last_ok ?? null, waiting, overdue: !waiting && (!lastOk || now - lastOk > staleMin * 60_000), failing: !!r?.last && r.last !== r.last_ok };
  });
  const ok = jobs.every(j => !j.overdue && !j.failing);
  return c.json({ ok, jobs }, ok ? 200 : 503);
});
// "Try the demo" with no sign-up: a read-only guest session in the presentation company (worker/src/guest.ts).
app.post('/api/try', c => startGuest(c).catch(e => err(c, e)));

// Test-account sign-in link (issued by an owner in Settings → Test accounts). Only works for is_test users.
app.get('/api/auth/test/:token', async c => {
  const { sha256: h } = await import('./auth');
  const row = await c.env.DB.prepare('SELECT l.user_id FROM test_links l JOIN users u ON u.id=l.user_id WHERE l.token_hash=? AND l.expires_at>? AND u.is_test=1').bind(await h(c.req.param('token')), Date.now()).first<any>();
  if (!row) return c.text('This test sign-in link has expired or was removed. Ask the owner for a new one.', 410);
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
  await c.env.DB.prepare('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').bind(await h(token), row.user_id, Date.now() + 7 * 86400_000).run();
  const { setCookie } = await import('hono/cookie');
  setCookie(c, 'sh_session', token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 7 * 86400 });
  return c.redirect('/');
});

// Satellite thumbnails embedded in emails (no cookie in a mail client). Only serves locations that
// appear as stops in a stored report, so it can't be used as a free map proxy.
app.get('/api/sat-public/:ev', async c => {
  const lat = Number(c.req.query('lat')), lon = Number(c.req.query('lon'));
  const ev = c.req.param('ev');
  const hit = await c.env.DB.prepare(`SELECT 1 FROM reports WHERE body LIKE ? LIMIT 1`).bind(`%"evidence":${JSON.stringify(ev)}%`).first();
  if (!hit || !Number.isFinite(lat) || !Number.isFinite(lon)) return c.text('Not found', 404);
  const r = await staticSatellite(c.env, lat, lon);
  return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'image/png', 'cache-control': r.ok ? 'public, max-age=2592000' : 'no-store' } });
});

// Customers approving a field ticket from an emailed link: no sign-in, the unguessable token is the key.
app.route('/api/approve', approveLink);
// Calendar subscriptions (Google / Apple / Outlook poll this with no cookie; the token is the key).
app.route('/api/cal', icsFeed);
// Customers accepting a quote from the emailed link: no sign-in, the token is the key.
app.route('/api/quote', quoteLink);
// Text webhooks: replies and delivery reports from Azure (Event Grid) or the Android phone gateway (no sign-in; each checked).
app.route('/api/sms', smsHooks);
// FieldCap CSV by email: an email relay posts the forwarded message here. The per-company token is the key.
app.post('/api/inbound/fieldcap/:token', async c => { try { const r = await inboundFieldcap(c.env, c.req.param('token'), c.req.raw); return c.json(r.body, r.status as any); } catch (e) { return err(c, e); } });

// The public facility and market tool: works signed out, gates by plan (docs/TIERS-PLAN.md).
app.route('/api/explore', explore);
// Company sign-up with manual approval (worker/src/signup.ts).
app.route('/api/signup', signup);
// Map tiles (Azure Maps), proxied so the key stays on the server.
app.get('/api/tiles/:set/:z/:x/:y', async c => {
  // Signed-out visitors (the public explorer) get map tiles too, capped per network: each tile costs us.
  if (!(await currentUser(c)) && !allow(`tiles:${ipOf(c)}`, 1500, 3600_000)) return c.text('Too many map tiles from this network this hour. Create a free account to keep going.', 429);
  const set = c.req.param('set') as 'road' | 'satellite' | 'hybrid';
  if (!['road', 'satellite', 'hybrid'].includes(set)) return c.text('bad set', 400);
  const r = await tile(c.env, set, +c.req.param('z'), +c.req.param('x'), +c.req.param('y').replace(/\.\w+$/, ''));
  return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'image/png', 'cache-control': r.ok ? 'private, max-age=604800' : 'no-store' } });
});

// ---------- signed in ----------
app.use('/api/*', async (c, next) => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: 'Sign in first.' }, 401);
  // A demo guest is never the platform owner, whatever its stored role says (the owner guest is stored as 'owner').
  if (isGuest(user)) user.role = 'guest';
  c.set('user', user);
  await next();
});
// Guests (the no-sign-up demo) only read, and ask the AI a capped number of times.
app.use('/api/*', guestGuard);

// Customers (and owners previewing as one) can't reach internal data outside the portal: market intel, AI reports, team.
app.use('/api/*', async (c, next) => {
  const p = c.req.path;
  if (/^\/api\/(ops|me|auth|push|notify|tiles|sat|ask|dash)\b/.test(p)) return next();
  const u = c.get('user') as User;
  const mem = (await c.env.DB.prepare('SELECT m.role, co.db_binding FROM memberships m JOIN companies co ON co.id=m.company_id WHERE m.user_id=?').bind(u.id).all<{ role: string; db_binding: string }>()).results;
  c.set('mem', mem);
  const roles = mem.map(r => r.role);
  // Someone who signed up but isn't part of a company yet gets nothing outside /api/ops (which handles their pending state).
  if (!roles.length) return c.json({ error: 'Your account is not part of a company yet.' }, 403);
  const viewingCustomer = roles.includes('owner') && c.req.header('x-view-as') === 'customer';
  if (viewingCustomer || (roles.length > 0 && roles.every(r => r === 'customer'))) return c.json({ error: 'Not available in the customer portal.' }, 403);
  // Field staff: their day, trucks and jobs live under /api/ops; market data and AI reports are for the office.
  const viewingField = roles.includes('owner') && c.req.header('x-view-as') === 'field';
  if (viewingField || (roles.length > 0 && roles.every(r => r === 'field'))) return c.json({ error: 'Not available for field staff.' }, 403);
  return next();
});

// The control-plane database (DB) also holds the main company's legacy tables (tickets, ingest runs). Only that
// company's own staff may read or write them; demo visitors and other companies never see them.
const mainStaff = (c: any, roles: string[]) => ((c.get('mem') ?? []) as { role: string; db_binding: string }[]).some(m => m.db_binding === 'DB' && roles.includes(m.role));

// Team mode mutes the market side, here too.
app.use('/api/*', async (c, next) => /^\/api\/(overview|operators|geo|dispatch|reports)(\/|$)/.test(c.req.path) ? marketGuard(c, next) : next());

app.get('/api/me', c => c.json({ user: (c.get('user') as User), vapidPublicKey: c.env.VAPID_PUBLIC_KEY }));
app.post('/api/auth/signout', async c => { await signOut(c); return c.json({ ok: true }); });
app.post('/api/me', async c => {
  const b = await c.req.json<{ name?: string; company?: string; phone?: string }>();
  const u = (c.get('user') as User);
  await c.env.DB.prepare('UPDATE users SET name=?, company=?, phone=? WHERE id=?').bind((b.name ?? u.name).slice(0, 80), (b.company ?? u.company).slice(0, 80), (b.phone ?? u.phone).slice(0, 30), u.id).run();
  return c.json({ ok: true });
});

app.post('/api/push/subscribe', async c => {
  const sub = await c.req.json<{ endpoint: string }>();
  if (!sub?.endpoint?.startsWith('https://')) return err(c, 'Bad subscription');
  await c.env.DB.prepare('INSERT OR REPLACE INTO push_subscriptions (endpoint,user_id,subscription,created_at) VALUES (?,?,?,?)')
    .bind(sub.endpoint, (c.get('user') as User).id, JSON.stringify(sub), new Date().toISOString()).run();
  const sent = await pushToUser(c.env, (c.get('user') as User).id, { title: 'Service Road Ops is connected', body: 'Dispatch reports and the morning brief will land here.', url: '/' });
  return c.json({ ok: true, sent });
});
app.post('/api/notify/test', async c => {
  const u = (c.get('user') as User);
  const sent = await pushToUser(c.env, u.id, { title: 'Test from Service Road Ops', body: `Sent ${new Date().toLocaleTimeString('en-CA', { timeZone: 'America/Edmonton' })} MT`, url: '/' });
  let emailed = false;
  try { await sendEmail(c.env, [u.email], 'Test from Service Road Ops', shell('Test', `<p>Email delivery works. Sent from Azure Communication Services on mail.example.com.</p>`), 'Email delivery works.'); emailed = true; } catch (e) { return err(c, e, 502); }
  return c.json({ pushed: sent, emailed });
});

app.get('/api/sat', async c => {
  const r = await staticSatellite(c.env, Number(c.req.query('lat')), Number(c.req.query('lon')), Number(c.req.query('z') ?? 16));
  return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'image/png', 'cache-control': r.ok ? 'private, max-age=2592000' : 'no-store' } });
});

// Map data as GeoJSON for the viewport.
function bbox(q: string | undefined) {
  const b = (q ?? '').split(',').map(Number);
  return b.length === 4 && b.every(Number.isFinite) ? b : null;
}
app.get('/api/geo/facilities', async c => {
  const b = bbox(c.req.query('bbox')); if (!b) return err(c, 'bbox required');
  const op = c.req.query('operator');
  const rows = (await c.env.DB.prepare(`SELECT id,name,operator,type,status,lsd,lat,lon FROM facilities WHERE lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? ${op ? 'AND operator LIKE ?' : ''} LIMIT 4000`)
    .bind(b[0], b[2], b[1], b[3], ...(op ? [`%${op.toUpperCase()}%`] : [])).all<any>()).results;
  return c.json({ type: 'FeatureCollection', features: rows.map(r => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: r })) });
});
app.get('/api/geo/activity', async c => {
  const days = Math.min(120, Number(c.req.query('days') ?? 30));
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const lic = (await c.env.DB.prepare('SELECT licence id, well_name name, licensee operator, issued_date date, substance, field, surface_lsd lsd, lat, lon FROM licences WHERE issued_date>=? AND lat IS NOT NULL').bind(since).all<any>()).results;
  const sp = (await c.env.DB.prepare('SELECT uwi id, well_name name, licensee operator, activity_at date, contractor, rig, uwi lsd, lat, lon FROM spuds WHERE activity_at>=? AND lat IS NOT NULL').bind(since).all<any>()).results;
  const f = (rows: any[], kind: string) => rows.map(r => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { ...r, kind } }));
  return c.json({ type: 'FeatureCollection', features: [...f(lic, 'licence'), ...f(sp, 'spud')] });
});

app.get('/api/overview', async c => {
  const db = c.env.DB;
  const d7 = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const d30 = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const [fac, lic7, sp7, rigs, last, top, contractors, reports] = await Promise.all([
    db.prepare('SELECT COUNT(*) n FROM facilities').first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) n FROM licences WHERE issued_date>=?').bind(d7).first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) n FROM spuds WHERE activity_at>=?').bind(d7).first<{ n: number }>(),
    db.prepare("SELECT COUNT(DISTINCT contractor||'#'||rig) n FROM spuds WHERE activity_at>=?").bind(d7).first<{ n: number }>(),
    db.prepare('SELECT source, MAX(ran_at) at, SUM(rows) rows FROM ingest_runs WHERE ok=1 GROUP BY source').all<any>(),
    db.prepare(`SELECT UPPER(licensee) operator, COUNT(*) spuds, COUNT(DISTINCT contractor||'#'||rig) rigs FROM spuds WHERE activity_at>=? GROUP BY 1 ORDER BY spuds DESC LIMIT 12`).bind(d30).all<any>(),
    db.prepare(`SELECT contractor, COUNT(*) n, COUNT(DISTINCT rig) rigs FROM spuds WHERE activity_at>=? AND contractor<>'' GROUP BY 1 ORDER BY n DESC LIMIT 8`).bind(d30).all<any>(),
    db.prepare('SELECT id,title,created_at,cost_usd FROM reports WHERE user_id=? ORDER BY created_at DESC LIMIT 5').bind((c.get('user') as User).id).all<any>(),
  ]);
  const licTop = (await db.prepare(`SELECT UPPER(licensee) operator, COUNT(*) n FROM licences WHERE issued_date>=? GROUP BY 1`).bind(d30).all<any>()).results;
  const licMap = new Map(licTop.map(r => [r.operator, r.n]));
  return c.json({
    facilities: fac?.n ?? 0, licences7: lic7?.n ?? 0, spuds7: sp7?.n ?? 0, rigs7: rigs?.n ?? 0, ingest: last.results,
    operators: top.results.map(r => ({ ...r, licences: licMap.get(r.operator) ?? 0 })), contractors: contractors.results, reports: reports.results,
  });
});

app.get('/api/operators', async c => {
  const days = Math.min(120, Number(c.req.query('days') ?? 30));
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const db = c.env.DB;
  const sp = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) spuds, COUNT(DISTINCT contractor||'#'||rig) rigs, GROUP_CONCAT(DISTINCT field_centre) areas, MAX(activity_at) last FROM spuds WHERE activity_at>=? GROUP BY 1`).bind(since).all<any>()).results;
  const li = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) licences, SUM(CASE WHEN drilling LIKE 'HORIZONTAL%' THEN 1 ELSE 0 END) hz, GROUP_CONCAT(DISTINCT field) fields, GROUP_CONCAT(DISTINCT substance) substances FROM licences WHERE issued_date>=? GROUP BY 1`).bind(since).all<any>()).results;
  const m = new Map<string, any>();
  for (const r of sp) m.set(r.op, { operator: r.op, spuds: r.spuds, rigs: r.rigs, areas: r.areas, last: r.last, licences: 0, hz: 0, fields: '', substances: '' });
  for (const r of li) { const o = m.get(r.op) ?? { operator: r.op, spuds: 0, rigs: 0, areas: '', last: '' }; Object.assign(o, { licences: r.licences, hz: r.hz, fields: r.fields, substances: r.substances }); m.set(r.op, o); }
  const list = [...m.values()].map(o => ({ ...o, score: o.licences + o.spuds * 2 + o.rigs * 3 })).sort((a, b) => b.score - a.score).slice(0, 60);
  return c.json({ days, operators: list });
});

app.get('/api/operators/:name', async c => {
  const name = decodeURIComponent(c.req.param('name')).toUpperCase();
  const db = c.env.DB;
  const key = name.split(' ').slice(0, 2).join(' ');
  const [facilities, licences, spuds, tickets] = await Promise.all([
    db.prepare(`SELECT type, status, COUNT(*) n FROM facilities WHERE UPPER(operator) LIKE ? GROUP BY 1,2 ORDER BY n DESC`).bind(key + '%').all<any>(),
    db.prepare(`SELECT * FROM licences WHERE UPPER(licensee)=? ORDER BY issued_date DESC LIMIT 50`).bind(name).all<any>(),
    db.prepare(`SELECT * FROM spuds WHERE UPPER(licensee)=? ORDER BY activity_at DESC LIMIT 50`).bind(name).all<any>(),
    mainStaff(c, ['owner', 'dispatcher', 'office', 'sales']) ? db.prepare(`SELECT * FROM tickets WHERE UPPER(customer) LIKE ? ORDER BY work_date DESC LIMIT 50`).bind('%' + key + '%').all<any>() : Promise.resolve({ results: [] as any[] }),
  ]);
  return c.json({ operator: name, facilities: facilities.results, licences: licences.results, spuds: spuds.results, tickets: tickets.results });
});

// Dispatch: streams progress lines, then the stored report id. Emails + pushes the requester.
app.post('/api/dispatch', async c => {
  const user = (c.get('user') as User);
  const b = await c.req.json<{ question: string; origin?: { lat: number; lon: number; label: string }; send?: boolean }>();
  const question = String(b.question ?? '').trim().slice(0, 1500);
  if (question.length < 4) return err(c, 'Ask a question first.');
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter(); const te = new TextEncoder();
  const emit = (o: unknown) => w.write(te.encode(JSON.stringify(o) + '\n'));
  c.executionCtx.waitUntil((async () => {
    try {
      await emit({ step: 'reading the question' });
      const { report, evidence } = await runDispatch(c.env, user, question, b.origin ?? null, s => { emit({ step: s }); });
      const id = crypto.randomUUID().slice(0, 13).replace('-', '');
      const url = `${c.env.APP_URL}/r/${id}`;
      await c.env.DB.prepare('INSERT INTO reports (id,user_id,question,title,body,evidence,route,cost_usd,created_at,sent_to) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind(id, user.id, question, report.title, JSON.stringify(report), JSON.stringify(evidence), JSON.stringify(report.route ?? ''), report.models.usd, report.generated_at, b.send === false ? '' : user.email).run();
      if (b.send !== false) {
        await emit({ step: 'sending email and phone notification' });
        const { html, text } = reportEmail(report, evidence, url, c.env.APP_URL);
        await Promise.allSettled([
          sendEmail(c.env, [user.email], `Dispatch: ${report.title}`, html, text),
          pushToUser(c.env, user.id, { title: report.title, body: `${report.stops.length} stops${report.route ? ` · ${report.route.totalKm} km` : ''} · tap to open`, url: `/r/${id}` }),
        ]);
      }
      await emit({ done: true, id, cost: report.models.usd });
    } catch (e) {
      await emit({ error: e instanceof Error ? e.message : String(e) });
    } finally { await w.close(); }
  })());
  return new Response(readable, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
});

app.get('/api/reports', async c => {
  const rows = (await c.env.DB.prepare('SELECT id,title,question,created_at,cost_usd FROM reports WHERE user_id=? OR ?=\'owner\' ORDER BY created_at DESC LIMIT 100').bind((c.get('user') as User).id, (c.get('user') as User).role).all<any>()).results;
  return c.json({ reports: rows });
});
// A report belongs to the person who asked for it (and the platform owner); anyone else gets "not found".
const ownReport = (c: any): Promise<any> => { const u = c.get('user') as User; return (c.env as Env).DB.prepare(`SELECT * FROM reports WHERE id=? AND (user_id=? OR ?='owner')`).bind(c.req.param('id'), u.id, u.role).first<any>(); };
app.get('/api/reports/:id', async c => {
  const r = await ownReport(c);
  if (!r) return err(c, 'Not found', 404);
  return c.json({ id: r.id, report: JSON.parse(r.body), evidence: JSON.parse(r.evidence), created_at: r.created_at });
});
app.post('/api/reports/:id/send', async c => {
  const r = await ownReport(c);
  if (!r) return err(c, 'Not found', 404);
  const { to } = await c.req.json<{ to: string[] }>();
  // Only send to people who have signed up: no emailing strangers from the app.
  const list = (to ?? []).map(s => String(s).trim().toLowerCase()).slice(0, 10);
  const known = list.length ? (await c.env.DB.prepare(`SELECT id,email FROM users WHERE email IN (${list.map(() => '?').join(',')})`).bind(...list).all<any>()).results : [];
  if (!known.length) return err(c, 'Those people need to sign up first, then you can send them reports.');
  const report = JSON.parse(r.body), evidence = JSON.parse(r.evidence);
  const { html, text } = reportEmail(report, evidence, `${c.env.APP_URL}/r/${r.id}`, c.env.APP_URL);
  await sendEmail(c.env, known.map(k => k.email), `Dispatch: ${report.title}`, html, text);
  for (const k of known) await pushToUser(c.env, k.id, { title: report.title, body: `From ${(c.get('user') as User).name || (c.get('user') as User).email}`, url: `/r/${r.id}` });
  return c.json({ sent: known.map(k => k.email) });
});

// FieldCap: CSV import until FieldCap grants API access.
app.post('/api/fieldcap/import', async c => {
  if (!mainStaff(c, ['owner', 'office'])) return err(c, 'Only the office can import tickets here.', 403);
  const user = (c.get('user') as User);
  const csv = await c.req.text();
  const rows = parseCsv(csv);
  if (rows.length < 2) return err(c, 'Upload a CSV export with a header row.');
  const h = rows[0].map(x => x.toLowerCase().trim());
  const pick = (r: string[], ...names: string[]) => { for (const n of names) { const i = h.findIndex(x => x.includes(n)); if (i >= 0) return (r[i] ?? '').trim(); } return ''; };
  const now = new Date().toISOString();
  const stmt = c.env.DB.prepare('INSERT OR REPLACE INTO tickets (id,customer,location,facility_id,crew,work_date,hours,amount,status,description,imported_at,imported_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const batch = rows.slice(1).filter(r => r.some(Boolean)).map((r, i) => stmt.bind(
    pick(r, 'ticket', 'number', 'id') || `row-${i + 1}`, pick(r, 'customer', 'client', 'company'), pick(r, 'location', 'lsd', 'site'),
    pick(r, 'facility'), pick(r, 'crew', 'employee', 'tech'), pick(r, 'date'), Number(pick(r, 'hour')) || 0,
    Number(pick(r, 'amount', 'total', 'value').replace(/[$,]/g, '')) || 0, pick(r, 'status'), pick(r, 'description', 'work', 'notes'), now, user.email));
  for (let i = 0; i < batch.length; i += 80) await c.env.DB.batch(batch.slice(i, i + 80));
  return c.json({ imported: batch.length });
});

app.get('/api/connectors', async c => {
  if (!mainStaff(c, ['owner', 'office'])) return c.json({ runs: [], tickets: { n: 0, at: null }, explorer: null });
  const db = c.env.DB;
  const [runs, tickets, explorer] = await Promise.all([
    db.prepare('SELECT source, file, rows, ran_at, ok, note FROM ingest_runs ORDER BY id DESC LIMIT 14').all<any>(),
    db.prepare('SELECT COUNT(*) n, MAX(imported_at) at FROM tickets').first<any>(),
    c.env.EXPLORER.prepare('SELECT (SELECT COUNT(*) FROM contacts)+(SELECT COUNT(*) FROM site_contacts) contacts, (SELECT COUNT(*) FROM site_map_preferences) marks').first<any>(),
  ]);
  return c.json({ runs: runs.results, tickets, explorer });
});

app.post('/api/admin/ingest', async c => {
  if ((c.get('user') as User).role !== 'owner') return err(c, 'Owners only', 403);
  return c.json({ log: [...await ingestAER(c.env.DB), ...await ingestNews(c.env)] });
});

app.route('/api/dash', dash);
app.route('/api/ops', ops);
registerAsk(app);

app.all('/api/*', c => c.json({ error: 'Not found' }, 404));

// SPA: everything else is the React app.
// app.example.com is the client's app; its /try goes to the public demo's domain.
app.get('/try', async c => isClientHost(c) ? c.redirect(DEMO_TRY_URL, 302) : await c.env.ASSETS.fetch(c.req.raw));
app.get('*', c => c.env.ASSETS.fetch(c.req.raw));

function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

// ---------- scheduled: AER refresh at 05:30 MT, morning brief at 06:15 MT ----------
async function morningBrief(env: Env) {
  const db = env.DB;
  const d1 = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
  const lic = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) n, GROUP_CONCAT(DISTINCT field) fields FROM licences WHERE issued_date>=? GROUP BY 1 ORDER BY n DESC LIMIT 10`).bind(d1).all<any>()).results;
  const sp = (await db.prepare(`SELECT UPPER(licensee) op, COUNT(*) n, GROUP_CONCAT(DISTINCT contractor) contractors, GROUP_CONCAT(DISTINCT field_centre) areas FROM spuds WHERE activity_at>=? GROUP BY 1 ORDER BY n DESC LIMIT 10`).bind(d1).all<any>()).results;
  if (!lic.length && !sp.length) return;
  const meter = newMeter();
  const text = await terra(env, meter, 'You write a 5-bullet morning brief for an Alberta oilfield services sales team. Use only the numbers given. Name operators, fields and drilling contractors. No preamble.', JSON.stringify({ new_licences_last_48h: lic, spuds_last_48h: sp }), 500);
  const users = (await db.prepare('SELECT id,email FROM users').all<any>()).results;
  const html = shell('Morning brief', `<p style="white-space:pre-wrap;margin:0">${esc(text)}</p><p style="margin-top:14px"><a href="${env.APP_URL}">Open Service Road Ops</a></p>
<p style="font-size:12px;color:#9a907b">Source: AER ST1 and ST49 daily files, ingested ${new Date().toISOString().slice(0, 10)}.</p>`);
  for (const u of users) {
    await Promise.allSettled([sendEmail(env, [u.email], 'Morning brief: who is drilling', html, text), pushToUser(env, u.id, { title: 'Morning brief', body: text.split('\n')[0].slice(0, 140), url: '/' })]);
  }
}

async function purgePositions(env: Env) {
  const cos = (await env.DB.prepare('SELECT db_binding FROM companies').all<any>()).results;
  for (const b of new Set(cos.map(c => c.db_binding))) { const db = companyDb(env, b); if (db) await purgeOldPositions(db).catch(e => console.error('purge positions', b, String(e))); }
}

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (event.cron === '30 12 * * *') ctx.waitUntil(ingestAER(env.DB).then(() => ingestNews(env)));
    if (event.cron === '15 13 * * *') ctx.waitUntil(morningBrief(env));
    if (event.cron === '0 14 * * 1') ctx.waitUntil(mondayReports(env)); // Monday 7 AM MST / 8 AM MDT
    if (event.cron === '0 2 * * *') ctx.waitUntil(eveningSheets(env)); // 7 PM MST / 8 PM MDT: tomorrow's crew sheets
    if (event.cron === '*/15 * * * *') { ctx.waitUntil(runDueReports(env).then(r => r.length && console.log('reports', JSON.stringify(r)))); ctx.waitUntil(remindTasks(env)); } // scheduled reports, follow-up reminders
    if (event.cron === '*/5 * * * *') ctx.waitUntil(journeyWatch(env)); // missed journey check-ins
    if (event.cron === '0 8 * * *') ctx.waitUntil(purgePositions(env)); // field signals: drop exact positions past the retention period
    if (event.cron === '0 8 * * *') ctx.waitUntil(rollDemo(env).then(r => r.length && console.log('demo rolled', JSON.stringify(r)))); // 1 AM MST: demo companies move to today
  },
} satisfies ExportedHandler<Env>;
