// Signs in as every role (owner + the five test accounts) and tries every function, then compares what
// happened with what each role is supposed to be able to do. Writes docs/ACCESS.md.
//   BASE=http://localhost:8792 OWNER_SESSION=<cookie> node scripts/role-matrix.mjs
import fs from 'node:fs';
const BASE = process.env.BASE ?? 'http://localhost:8792';
const OWNER = process.env.OWNER_SESSION; if (!OWNER) throw new Error('OWNER_SESSION');
// The market rows assume market mode (Team mode refuses them on purpose; scripts/tier-matrix.mjs checks that).
await fetch(BASE + '/api/explore/mode', { method: 'POST', headers: { cookie: `sh_session=${OWNER}`, 'content-type': 'application/json' }, body: '{"mode":"market"}' });
const call = async (cookie, method, path, body) => { const r = await fetch(BASE + path, { method, redirect: 'manual', headers: { cookie: `sh_session=${cookie}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return r.status; };
const j = async (cookie, method, path, body) => (await fetch(BASE + path, { method, headers: { cookie: `sh_session=${cookie}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();

await j(OWNER, 'POST', '/api/ops/test-accounts', {});
const { accounts } = await j(OWNER, 'GET', '/api/ops/test-accounts');
const sessions = { owner: OWNER };
for (const a of accounts) {
  const { url } = await j(OWNER, 'POST', `/api/ops/test-accounts/${a.id}/link`);
  const r = await fetch(url.replace(/^https?:\/\/[^/]+/, BASE), { redirect: 'manual' });
  const ck = (r.headers.get('set-cookie') ?? '').match(/sh_session=([^;]+)/)?.[1];
  if (!ck) throw new Error(`sign-in link failed for ${a.role} (${r.status})`);
  sessions[a.role] = ck;
}
const ROLES = ['owner', 'dispatcher', 'office', 'field', 'sales', 'customer'];
const ALL_STAFF = ['owner', 'dispatcher', 'office', 'field', 'sales'];
const OFFICE = ['owner', 'dispatcher', 'office', 'sales'];
// [label, method, path, body, roles that should be allowed, skip for owner (destructive)]
const CHECKS = [
  ['Owner home + brief', 'GET', '/api/ops/home', null, ['owner', 'dispatcher', 'office']],
  ['Audit log', 'GET', '/api/ops/audit', null, ['owner']],
  ['Search company records', 'GET', '/api/ops/records?q=rate', null, ALL_STAFF],
  ['Facility map (in view)', 'GET', '/api/ops/sites?bbox=-115.2,53.1,-114.8,53.4', null, ['owner', 'dispatcher', 'office', 'sales']],
  ['Facility page', 'GET', '/api/ops/sites?q=battery', null, ['owner', 'dispatcher', 'office', 'sales']],
  ['My site-visit route', 'GET', '/api/ops/sites/route', null, ['owner', 'dispatcher', 'office', 'sales']],
  ['Team view: every truck and person', 'GET', '/api/ops/team-view', null, ['owner', 'dispatcher', 'office', 'field', 'sales']],
  ['Text message log', 'GET', '/api/ops/sms', null, ['owner', 'dispatcher', 'office']],
  ['Load list: what can be added', 'GET', '/api/ops/loadout/options', null, ['owner', 'dispatcher']],
  ['Load list: my upcoming jobs', 'GET', '/api/ops/loadout/mine', null, ALL_STAFF],
  ['Crew notes on a facility', 'GET', '/api/ops/comments/facility/ABBT0076177', null, ALL_STAFF],
  ['Audit log export', 'GET', '/api/ops/audit/csv', null, ['owner']],
  ['Dispatch board', 'GET', '/api/ops/board', null, ALL_STAFF],
  ['Fleet availability week', 'GET', '/api/ops/availability', null, ALL_STAFF],
  ['Fleet list', 'GET', '/api/ops/units', null, ALL_STAFF],
  ['Truck page', 'GET', '/api/ops/units/u-v-101', null, ALL_STAFF],
  ['People list', 'GET', '/api/ops/people', null, OFFICE],
  ['Person page', 'GET', '/api/ops/people/p-dale-kowalchuk', null, ALL_STAFF],
  ['Customers list', 'GET', '/api/ops/customers', null, OFFICE],
  ['Customer page', 'GET', '/api/ops/customers/cu-whitecap-resources', null, OFFICE],
  ['Jobs list', 'GET', '/api/ops/jobs', null, OFFICE],
  ['Crew sheets (field: own only)', 'GET', '/api/ops/sheets', null, ALL_STAFF],
  ['Sales pipeline', 'GET', '/api/ops/crm', null, ['owner', 'office', 'sales']],
  ['Who to call (AER prospects)', 'GET', '/api/ops/crm/prospects', null, ['owner', 'office', 'sales']],
  ['Connections', 'GET', '/api/ops/connect', null, ['owner', 'office']],
  ['Inbox (company email)', 'GET', '/api/ops/connect/inbox', null, ['owner', 'office', 'dispatcher']],
  ['Spend (fuel & cards)', 'GET', '/api/ops/connect/spend', null, ['owner', 'office']],
  ['Team list (emails)', 'GET', '/api/ops/members', null, ['owner', 'dispatcher', 'office']],
  ['Test accounts', 'GET', '/api/ops/test-accounts', null, ['owner']],
  ['Customer portal', 'GET', '/api/ops/portal', null, ['customer']],
  ['Market activity (AER)', 'GET', '/api/overview', null, OFFICE],
  ['Operators ranking', 'GET', '/api/operators', null, OFFICE],
  ['AI dispatch reports', 'GET', '/api/reports', null, OFFICE],
  ['Peek: person', 'GET', '/api/ops/peek/person/p-dale-kowalchuk', null, OFFICE],
  ['Peek: truck', 'GET', '/api/ops/peek/unit/u-v-101', null, ALL_STAFF],
  ['Peek: customer', 'GET', '/api/ops/peek/customer/cu-whitecap-resources', null, OFFICE],
  ['Book a truck', 'POST', '/api/ops/bookings', {}, ['owner', 'dispatcher']],
  ['Add a truck', 'POST', '/api/ops/units', {}, ['owner', 'dispatcher']],
  ['Add a person', 'POST', '/api/ops/people', {}, ['owner', 'dispatcher', 'office']],
  ['Create a job', 'POST', '/api/ops/jobs', {}, ['owner', 'dispatcher', 'office']],
  ['Add a sales deal', 'POST', '/api/ops/crm/opportunities', {}, ['owner', 'office', 'sales']],
  ['Customer work request', 'POST', '/api/ops/portal/request', {}, ['customer']],
  ['Pre-trip inspection', 'POST', '/api/ops/units/u-v-101/inspection', {}, ['owner', 'dispatcher', 'field']],
  ['Safety forms (field: own only)', 'GET', '/api/ops/safety', null, ALL_STAFF],
  ['Safety overview', 'GET', '/api/ops/safety/facts', null, ['owner', 'dispatcher', 'office']],
  ['Journeys board', 'GET', '/api/ops/journeys', null, ['owner', 'dispatcher', 'office']],
  ['Report a near miss / FLHA', 'POST', '/api/ops/safety', {}, ALL_STAFF],
  ['Safety on the customer’s sites', 'GET', '/api/ops/portal/safety', null, ['customer']],
  ['Timesheets (field/sales: own only)', 'GET', '/api/ops/timesheets/period', null, ALL_STAFF],
  ['Pay rates', 'GET', '/api/ops/timesheets/rates', null, ['owner', 'office']],
  ['Payroll export', 'GET', '/api/ops/timesheets/export.csv', null, ['owner', 'office']],
  ['Approve timesheets', 'POST', '/api/ops/timesheets/approve', {}, ['owner', 'dispatcher', 'office']],
  ['Labour cost per job', 'GET', '/api/ops/timesheets/job-costs', null, ['owner', 'office']],
  ['Finance summary (revenue, AR, DSO)', 'GET', '/api/ops/finance/summary', null, ['owner', 'office']],
  ['Profit by truck/job/customer', 'GET', '/api/ops/finance/profit?by=job', null, ['owner', 'office']],
  ['Profit drill-down', 'GET', '/api/ops/finance/profit/unit/u-v-101', null, ['owner', 'office']],
  ['Forecast', 'GET', '/api/ops/finance/forecast', null, ['owner', 'office']],
  ['Truck daily costs (read)', 'GET', '/api/ops/finance/daily-costs', null, ['owner', 'office']],
  ['Set truck daily cost', 'PUT', '/api/ops/finance/daily-costs/x', {}, ['owner']],
  ['FieldCap imports', 'GET', '/api/ops/fieldcap', null, ['owner', 'dispatcher', 'office']],
  ['FieldCap CSV import', 'POST', '/api/ops/fieldcap/import', {}, ['owner', 'dispatcher', 'office']],
  ['FieldCap email address (create)', 'POST', '/api/ops/fieldcap/inbound', null, ['owner'], true],
  ['Scheduled reports', 'GET', '/api/ops/reports', null, ['owner', 'dispatcher', 'office']],
  ['Schedule a report', 'POST', '/api/ops/reports/schedules', {}, ['owner', 'dispatcher', 'office']],
  ['Approve a customer report', 'POST', '/api/ops/reports/runs/x/approve', {}, ['owner']],
  ['Run due reports now', 'POST', '/api/ops/reports/run-due', null, ['owner'], true],
  ['Account health (all)', 'GET', '/api/ops/accounts/health', null, ['owner', 'office', 'sales']],
  ['Account health (one) + activity', 'GET', '/api/ops/accounts/health/x', null, ['owner', 'office', 'sales']],
  ['Contacts list', 'GET', '/api/ops/accounts/contacts', null, ['owner', 'office', 'sales']],
  ['Add a contact', 'POST', '/api/ops/accounts/contacts', {}, ['owner', 'dispatcher', 'office', 'sales']],
  ['Follow-ups (own)', 'GET', '/api/ops/accounts/tasks', null, ['owner', 'dispatcher', 'office', 'sales']],
  ['Add a follow-up', 'POST', '/api/ops/accounts/tasks', {}, ['owner', 'dispatcher', 'office', 'sales']],
  ['File inbox emails to accounts', 'POST', '/api/ops/accounts/inbox-log', null, ['owner', 'office', 'sales']],
  ['Phone clock (read)', 'GET', '/api/ops/field/clock', null, ALL_STAFF],
  ['Phone clock tap', 'POST', '/api/ops/field/clock', {}, ALL_STAFF],
  ['Add a job photo', 'POST', '/api/ops/field/photos', {}, ['owner', 'dispatcher', 'office', 'field']],
  ['Photo file', 'GET', '/api/ops/field/files/x', null, ALL_STAFF],
  ['Job story', 'GET', '/api/ops/field/jobs/x/story', null, ALL_STAFF],
  ['AI job summary', 'POST', '/api/ops/field/jobs/x/summary', null, ALL_STAFF],
  ['Draft a day report', 'POST', '/api/ops/field/jobs/x/report', {}, ['owner', 'dispatcher', 'office', 'field']],
  ['Check (approve) a day report', 'POST', '/api/ops/field/reports/x/approve', null, ['owner', 'dispatcher', 'office', 'field']],
  ['Share a day report with the customer', 'POST', '/api/ops/field/reports/x/share', null, ['owner', 'dispatcher', 'office']],
  ['Portal: shared day reports', 'GET', '/api/ops/portal/reports', null, ['customer']],
  ['Field signals today', 'GET', '/api/ops/field/facts', null, ['owner', 'dispatcher', 'office']],
  ['Equipment list', 'GET', '/api/ops/field/assets', null, ALL_STAFF],
  ['Add equipment', 'POST', '/api/ops/field/assets', {}, ['owner', 'dispatcher']],
  ['Scan a tag', 'GET', '/api/ops/field/t/x', null, ALL_STAFF],
  ['Take / return tagged equipment', 'POST', '/api/ops/field/t/x', {}, ['owner', 'dispatcher', 'office', 'field']],
  ['Stock list', 'GET', '/api/ops/field/items', null, ALL_STAFF],
  ['Add a stock item', 'POST', '/api/ops/field/items', {}, ['owner', 'dispatcher', 'office']],
  ['Move or use stock', 'POST', '/api/ops/field/items/x/move', {}, ['owner', 'dispatcher', 'office', 'field']],
  ['Quotes list', 'GET', '/api/ops/quotes', null, ['owner', 'office', 'sales']],
  ['Start a quote', 'POST', '/api/ops/quotes', {}, ['owner', 'office', 'sales']],
  ['Make the job from a quote', 'POST', '/api/ops/quotes/x/job', {}, ['owner', 'dispatcher', 'office']],
  ['Portal: own quotes', 'GET', '/api/ops/portal/quotes', null, ['customer']],
  ['Ask the AI', 'POST', '/api/ask', {}, [...ALL_STAFF, 'customer']],
  ['Load / remove sample data', 'POST', '/api/ops/admin/sample', null, ['owner'], true],
  ['Change roles', 'PATCH', '/api/ops/members/x', {}, ['owner'], true],
  ['Add someone by email', 'POST', '/api/ops/members/invite', { email: 'role-matrix@qa.invalid', role: 'sales' }, ['owner'], true],
  ['Remove someone added by email', 'DELETE', '/api/ops/members/invite/role-matrix%40qa.invalid', null, ['owner'], true],
  ['Approve a company sign-up (Service Road only)', 'POST', '/api/explore/admin/approve/none', null, [], true],
];
const rows = []; let bad = 0;
for (const [label, method, path, body, allowed, skipOwner] of CHECKS) {
  const cells = [];
  for (const role of ROLES) {
    if (skipOwner && role === 'owner') { cells.push({ role, ok: true, note: 'owner (not run: changes data)' }); continue; }
    const s = await call(sessions[role], method, path, body);
    const got = s !== 401 && s !== 403; const want = allowed.includes(role);
    if (got !== want) bad++;
    cells.push({ role, ok: got === want, got, s });
  }
  rows.push({ label, method, path, cells, allowed });
}
const mark = c => c.note ? '✓·' : c.ok ? (c.got ? '✓' : '—') : `**✗ ${c.got ? 'allowed' : 'blocked'} (${c.s})**`;
let md = `# Who can do what\n\nGenerated by \`scripts/role-matrix.mjs\` on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by signing in as each role (owner plus the five test accounts) and trying every function against the server.\n\n✓ = allowed, — = blocked, as intended. Any **✗** is a mismatch.\n\n| Function | ${ROLES.map(r => r[0].toUpperCase() + r.slice(1)).join(' | ')} |\n|---|${ROLES.map(() => ':-:').join('|')}|\n`;
for (const r of rows) md += `| ${r.label} | ${r.cells.map(mark).join(' | ')} |\n`;
md += `\n${bad ? `**${bad} mismatches.**` : 'All checks match the intended access.'}\n\nNotes: field staff see only their own crew sheet and jobs they're on; customers see only their own company's jobs, sites and tickets; "view as" previews run through the same server checks.\n`;
fs.writeFileSync(new URL('../docs/ACCESS.md', import.meta.url), md);
console.log(md);
process.exit(bad ? 1 : 0);
