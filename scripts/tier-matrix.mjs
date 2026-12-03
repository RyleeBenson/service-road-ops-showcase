// Checks the access tiers and Team mode on the server (docs/TIERS-PLAN.md): what each plan gets back from the
// explorer and market APIs, field by field, and that Team mode refuses the market side. Read-only apart from
// switching Team mode back and forth, one plan request, and toggling the demo company's lock (restored at the end).
//   BASE=http://localhost:8796 FREE=<cookie> INDIVIDUAL=<cookie> SALES=<cookie> FIELD=<cookie> OWNER=<cookie> node scripts/tier-matrix.mjs
const BASE = process.env.BASE ?? 'http://localhost:8792';
const S = { anon: null, free: process.env.FREE, individual: process.env.INDIVIDUAL, sales: process.env.SALES, field: process.env.FIELD, owner: process.env.OWNER };
let failed = 0;
const ok = (name, pass, note = '') => { if (!pass) failed++; console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${note ? ` · ${note}` : ''}`); };
async function call(who, path, opts = {}) {
  const headers = { 'content-type': 'application/json', ...(S[who] ? { cookie: `sh_session=${S[who]}` } : {}), ...(opts.headers ?? {}) };
  const r = await fetch(BASE + path, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const BBOX = '-115.6,53.2,-114.9,53.6';   // Drayton Valley area

// A facility and its operator to test with.
const any = await call('individual', `/api/explore/facilities?bbox=${BBOX}`);
const fac = any.json?.facilities?.find(f => f.operator && f.lsd) ?? any.json?.facilities?.[0];
ok('setup: individual sees facilities with operators', !!fac?.operator, fac?.id);
const opWord = String(fac?.operator ?? 'X').split(' ')[0];

// Anonymous
{
  const me = await call('anon', '/api/explore/me'); ok('anonymous: plan is anonymous', me.json?.plan === 'anonymous');
  const f = await call('anon', `/api/explore/facilities?bbox=${BBOX}`);
  ok('anonymous: map is counts by area', Array.isArray(f.json?.clusters) && f.json.clusters.length > 0 && !f.json.facilities);
  ok('anonymous: no names, LSDs or ids in the counts', !/"(name|lsd|id|operator)"/.test(f.text));
  ok('anonymous: search refused', (await call('anon', '/api/explore/facilities?q=GAS')).status === 401);
  ok('anonymous: facility page refused', (await call('anon', `/api/explore/facility/${fac.id}`)).status === 401);
  const m = await call('anon', '/api/explore/market'); ok('anonymous: market totals only', m.status === 200 && m.json?.totals && !m.json.operators);
  ok('anonymous: news refused', (await call('anon', '/api/explore/news')).status === 401);
  ok('anonymous: AI refused', (await call('anon', `/api/explore/facility/${fac.id}/summary`, { method: 'POST' })).status === 401);
  ok('anonymous: plan request needs an account', (await call('anon', '/api/explore/request', { method: 'POST', body: { plan: 'individual' } })).status === 401);
  ok('anonymous: Ops data refused', (await call('anon', '/api/ops/meta')).status === 401);
  ok('anonymous: map tiles load', (await fetch(`${BASE}/api/tiles/road/8/47/83`)).status === 200);
}
// Free
{
  const me = await call('free', '/api/explore/me'); ok('free: plan is free', me.json?.plan === 'free', me.json?.plan);
  const f = await call('free', `/api/explore/facilities?bbox=${BBOX}`);
  const keys = [...new Set((f.json?.facilities ?? []).flatMap(x => Object.keys(x)))].sort().join(',');
  ok('free: pins carry only id, name, LSD and location', keys === 'id,lat,lon,lsd,name', keys);
  const byOp = await call('free', `/api/explore/facilities?q=${encodeURIComponent(opWord)}`);
  ok('free: searching by operator gives nothing away', !(byOp.json?.facilities ?? []).some(x => 'operator' in x));
  const one = await call('free', `/api/explore/facility/${fac.id}`);
  ok('free: facility page is name, LSD and location only', one.status === 200 && Object.keys(one.json.facility).sort().join(',') === 'id,lat,lon,lsd,name' && !one.json.drilling, Object.keys(one.json?.facility ?? {}).join(','));
  ok('free: page lists what is locked and the upgrade', Array.isArray(one.json?.locked) && one.json?.upgrade?.plan === 'individual');
  const m = await call('free', '/api/explore/market'); ok('free: market totals only', m.json?.totals && !m.json.operators);
  ok('free: AI summary refused', (await call('free', `/api/explore/facility/${fac.id}/summary`, { method: 'POST' })).status === 403);
  ok('free: news refused', (await call('free', '/api/explore/news')).status === 403);
  ok('free: dashboards refused', (await call('free', '/api/dash')).status === 403);
  ok('free: no company workspace', (await call('free', '/api/ops/meta')).json?.public === true);
  ok('free: legacy market API refused', (await call('free', '/api/overview')).status === 403);
  ok('free: Team mode not available', (await call('free', '/api/explore/mode', { method: 'POST', body: { mode: 'team' } })).status === 400);
  ok('free: cannot grant plans', (await call('free', '/api/explore/admin')).status === 403);
  const r = await call('free', '/api/explore/request', { method: 'POST', body: { plan: 'individual', message: 'QA test request' } });
  ok('free: can ask for Individual (no charge)', r.status === 200 && /No card/.test(r.json?.message ?? ''), r.json?.message);
}
// Individual
{
  const me = await call('individual', '/api/explore/me'); ok('individual: plan is individual', me.json?.plan === 'individual');
  const one = await call('individual', `/api/explore/facility/${fac.id}`);
  ok('individual: full facility page', one.status === 200 && !!one.json.facility.operator && Array.isArray(one.json.drilling?.licences) && Array.isArray(one.json.nearby));
  ok('individual: no company data on the page', !one.json?.ours);
  const m = await call('individual', '/api/explore/market?days=30'); ok('individual: operator ranking', Array.isArray(m.json?.operators));
  ok('individual: news', (await call('individual', '/api/explore/news')).status === 200);
  ok('individual: stocks are Team only', (await call('individual', '/api/explore/stocks')).status === 403);
  ok('individual: market dashboard allowed', (await call('individual', '/api/dash')).status === 200);
  const team = await call('individual', '/api/dash', { method: 'POST', body: { mode: 'team', name: 'x', widgets: [] } });
  ok('individual: no Team dashboards', team.status === 403);
}
// Team member (sales) in market mode, then Team mode
{
  await call('sales', '/api/explore/mode', { method: 'POST', body: { mode: 'market' } });
  const me = await call('sales', '/api/explore/me'); ok('team sales: plan is team, market mode', me.json?.plan === 'team' && me.json?.mode === 'market', `${me.json?.plan}/${me.json?.mode}`);
  ok('team sales: full facility page', (await call('sales', `/api/explore/facility/${fac.id}`)).json?.facility?.operator != null);
  ok('team sales: stocks allowed', (await call('sales', '/api/explore/stocks')).status === 200);
  ok('team sales: Ops facility browser', (await call('sales', `/api/ops/sites?bbox=${BBOX}`)).status === 200);
  const sw = await call('sales', '/api/explore/mode', { method: 'POST', body: { mode: 'team' } }); ok('team sales: switch to Team mode', sw.json?.mode === 'team');
  ok('Team mode: explorer refused', (await call('sales', `/api/explore/facilities?bbox=${BBOX}`)).status === 403);
  ok('Team mode: facility page refused', (await call('sales', `/api/explore/facility/${fac.id}`)).status === 403);
  ok('Team mode: news refused', (await call('sales', '/api/explore/news')).status === 403);
  ok('Team mode: Ops facility browser refused', (await call('sales', `/api/ops/sites?bbox=${BBOX}`)).status === 403);
  ok('Team mode: AER prospects refused', (await call('sales', '/api/ops/crm/prospects')).status === 403);
  ok('Team mode: legacy market API refused', (await call('sales', '/api/overview')).status === 403);
  ok('Team mode: market dashboard refused', (await call('sales', '/api/dash', { method: 'POST', body: { mode: 'market', name: 'x', widgets: [] } })).status === 403);
  ok('Team mode: own company still works', (await call('sales', '/api/ops/customers')).status === 200);
  ok('Team mode: Team dashboards', (await call('sales', '/api/dash')).status === 200);
  await call('sales', '/api/explore/mode', { method: 'POST', body: { mode: 'market' } });
  ok('team sales: back to market mode', (await call('sales', `/api/explore/facility/${fac.id}`)).status === 200);
}
// Locked company
{
  const was = (await call('owner', '/api/ops/meta')).json?.settings?.teamLock === true;
  const lock = await call('owner', '/api/ops/settings', { method: 'PATCH', body: { teamLock: true } }); ok('owner: lock company in Team mode', lock.json?.settings?.teamLock === true);
  ok('locked: sales is in Team mode', (await call('sales', '/api/explore/me')).json?.mode === 'team');
  ok('locked: sales cannot switch to market', (await call('sales', '/api/explore/mode', { method: 'POST', body: { mode: 'market' } })).status === 403);
  ok('locked: facility page refused', (await call('sales', `/api/explore/facility/${fac.id}`)).status === 403);
  ok('locked: owner market screens refused too', (await call('owner', '/api/overview')).status === 403);
  ok('sales cannot change the lock', (await call('sales', '/api/ops/settings', { method: 'PATCH', body: { teamLock: false } })).status === 403);
  await call('owner', '/api/ops/settings', { method: 'PATCH', body: { teamLock: was } });
  ok('owner: lock restored', ((await call('owner', '/api/ops/meta')).json?.settings?.teamLock === true) === was);
}
// Field staff: Team mode only
{
  const me = await call('field', '/api/explore/me'); ok('field: always Team mode', me.json?.mode === 'team', me.json?.mode);
  ok('field: cannot switch to market', (await call('field', '/api/explore/mode', { method: 'POST', body: { mode: 'market' } })).status === 403);
  ok('field: explorer refused', (await call('field', `/api/explore/facilities?bbox=${BBOX}`)).status === 403);
}
// No-sign-up demo guest (owner view): Team mode comes from the browser and isn't stored
{
  const r = await fetch(`${BASE}/api/try`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"role":"owner"}' });
  S.guest = (r.headers.get('set-cookie') ?? '').match(/sh_session=([^;]+)/)?.[1];
  ok('guest: market mode by default', (await call('guest', `/api/explore/facility/${fac.id}`)).status === 200);
  ok('guest: Team mode refuses the market', (await call('guest', `/api/explore/facility/${fac.id}`, { headers: { 'x-mode': 'team' } })).status === 403);
  ok('guest: switching is allowed but not saved', (await call('guest', '/api/explore/mode', { method: 'POST', body: { mode: 'team' } })).status === 200 && (await call('guest', '/api/explore/me')).json?.mode === 'market');
  ok('guest: no AI summaries', (await call('guest', `/api/explore/facility/${fac.id}/summary`, { method: 'POST' })).status === 403);
  ok('guest: no plan requests', (await call('guest', '/api/explore/request', { method: 'POST', body: { plan: 'individual' } })).status === 403);
  ok('guest: cannot save dashboards', (await call('guest', '/api/dash', { method: 'POST', body: { mode: 'team', name: 'x', widgets: [] } })).status === 403);
}
console.log(failed ? `\n${failed} tier checks failed.` : '\nAll tier checks match the plan.');
process.exit(failed ? 1 : 0);
