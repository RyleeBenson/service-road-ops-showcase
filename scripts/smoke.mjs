// API smoke test, run before every deploy (npm run check) and against production after one.
//   BASE=http://localhost:8794 node scripts/smoke.mjs        (any running build; defaults to localhost:8794)
// Checks: health, security headers, the no-sign-up demo (guest can read, can't write, can't see the audit log),
// and that signed-out requests are refused. Read-only apart from starting one guest session.
const BASE = process.env.BASE ?? 'http://localhost:8794';
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`); if (!cond) failed++; };

const h = await fetch(`${BASE}/api/health`); ok('health', h.ok);
// app.example.com is the client's app: its /try goes to the demo, and guest sessions start on the demo's domain.
const CLIENT = /^app\./.test(new URL(BASE).hostname);
const TRY = CLIENT ? 'https://demo.serviceroad.ca' : BASE;
const redir = await fetch(`${BASE}/try`, { redirect: 'manual', headers: CLIENT ? {} : { 'x-forwarded-host': 'app.example.com' } });
ok('client domain sends /try to the demo', redir.status === 302 && redir.headers.get('location') === 'https://demo.serviceroad.ca/try', `got ${redir.status}`);
const clientTry = await fetch(`${BASE}/api/try`, { method: 'POST', headers: { 'content-type': 'application/json', ...(CLIENT ? {} : { 'x-forwarded-host': 'app.example.com' }) }, body: JSON.stringify({ role: 'owner' }) });
ok('client domain starts no guest session', clientTry.status === 404 && !clientTry.headers.get('set-cookie'), `got ${clientTry.status}`);
const page = await fetch(`${BASE}/try`);
ok('page loads', page.ok);
for (const k of ['content-security-policy', 'x-frame-options', 'referrer-policy', 'x-content-type-options']) ok(`header ${k}`, page.headers.has(k));
if (BASE.startsWith('https')) ok('header strict-transport-security', page.headers.has('strict-transport-security'));
ok('signed out is refused', (await fetch(`${BASE}/api/ops/meta`)).status === 401);

const start = await fetch(`${TRY}/api/try`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'owner' }) });
const cookie = (start.headers.get('set-cookie') ?? '').match(/sh_session=([^;]+)/)?.[1];
ok('guest session starts', start.ok && !!cookie, String(start.status));
if (cookie) {
  const H = { cookie: `sh_session=${cookie}`, 'content-type': 'application/json' };
  const meta = await fetch(`${BASE}/api/ops/meta`, { headers: H }); const m = await meta.json().catch(() => ({}));
  ok('guest reads the demo company', meta.ok && m.company?.id && m.role === 'owner', m.company?.name ?? m.error);
  const w = await fetch(`${BASE}/api/ops/jobs`, { method: 'POST', headers: H, body: '{}' });
  ok('guest write refused', w.status === 403);
  ok('guest kept out of the audit log', (await fetch(`${BASE}/api/ops/audit`, { headers: H })).status === 403);
  // Legacy endpoints that once leaked: the list of every user's email, and other people's AI reports.
  const team = await fetch(`${BASE}/api/team`, { headers: H }); const tb = await team.text();
  ok('no list of users for guests', !tb.includes('"users"'), String(team.status));
  const reps = await (await fetch(`${BASE}/api/reports`, { headers: H })).json().catch(() => ({}));
  ok('guest owner sees no one else\'s AI reports', Array.isArray(reps.reports) && reps.reports.length === 0, String(reps.reports?.length));
  ok('guest is not the platform owner', (await (await fetch(`${BASE}/api/me`, { headers: H })).json()).user?.role === 'guest');
  await fetch(`${BASE}/api/auth/signout`, { method: 'POST', headers: H });
}
// Every no-sign-up role: lands in the demo as that role, can't save, and sees only what the role allows.
const EXPECT = {
  owner: { '/api/ops/finance/summary': 200, '/api/ops/sites/route': 200, '/api/ops/portal': 403, '/api/ops/records?q=rate': 200 },
  dispatcher: { '/api/ops/board': 200, '/api/ops/sites/route': 200, '/api/ops/finance/summary': 403 },
  office: { '/api/ops/tickets': 200, '/api/ops/finance/summary': 200, '/api/ops/sites/route': 200 },
  sales: { '/api/ops/sites/route': 200, '/api/ops/crm': 200, '/api/ops/finance/summary': 403, '/api/ops/audit': 403 },
  field: { '/api/ops/field/clock': 200, '/api/ops/sites/route': 403, '/api/ops/finance/summary': 403, '/api/ops/customers': 403 },
  customer: { '/api/ops/portal': 200, '/api/ops/board': 403, '/api/ops/sites/route': 403, '/api/ops/records?q=rate': 403 },
};
for (const [role, paths] of Object.entries(EXPECT)) {
  const r = await fetch(`${TRY}/api/try`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role }) });
  const ck = (r.headers.get('set-cookie') ?? '').match(/sh_session=([^;]+)/)?.[1];
  if (!ck) { ok(`guest ${role} starts`, false, String(r.status)); continue; }
  const H = { cookie: `sh_session=${ck}`, 'content-type': 'application/json' };
  const m = await (await fetch(`${BASE}/api/ops/meta`, { headers: H })).json().catch(() => ({}));
  ok(`guest ${role}: lands as ${role}`, m.role === role, m.role ?? m.error);
  for (const [path, want] of Object.entries(paths)) { const st = (await fetch(BASE + path, { headers: H })).status; ok(`guest ${role}: GET ${path} → ${want}`, st === want, `got ${st}`); }
  ok(`guest ${role}: can't save`, (await fetch(`${BASE}/api/ops/sites/route`, { method: 'POST', headers: H, body: '{"facility_id":"x"}' })).status === 403);
  await fetch(`${BASE}/api/auth/signout`, { method: 'POST', headers: H });
}
const jobs = await fetch(`${BASE}/api/health/jobs`); ok('jobs health answers', jobs.status === 200 || jobs.status === 503, `status ${jobs.status}`);

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll smoke checks passed.');
process.exit(failed ? 1 : 0);
