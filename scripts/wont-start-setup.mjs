// Sets the local Northbound company up for a take of the "Won't start" story, and puts it back between takes.
// Local databases only: it refuses any database that is not on this computer.
//   node scripts/wont-start-setup.mjs            reset the last take, move the demo dates to today, print who signs in where
//   node scripts/wont-start-setup.mjs --links    the same, and print a one-time sign-in link for each role
// What a take needs, and what this checks: the test crew login has a job booked today on a truck that is in service,
// and at least one free truck of the same type sits in the same yard.
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';

const BASE = process.env.BASE ?? 'http://localhost:8793';
const MAIN = process.env.DATABASE_URL ?? 'postgres://srops@127.0.0.1:54330/pilot';
const DEMO = process.env.DEMO_DATABASE_URL ?? 'postgres://srops@127.0.0.1:54330/demo_local';
const COMPANY = 'demo', DRIVER = 'test-demo-field';
const STATE = path.join(os.homedir(), 'Library/Application Support/ServiceRoadOps/wont-start.json');
for (const u of [MAIN, DEMO, BASE]) if (!/\/\/([^@/]*@)?(127\.0\.0\.1|localhost)[:/]/.test(u)) { console.error(`Refusing ${new URL(u).host}: this script only touches local databases.`); process.exit(1); }

const main = new pg.Client({ connectionString: MAIN, ssl: false }), demo = new pg.Client({ connectionString: DEMO, ssl: false });
await main.connect(); await demo.connect();
const one = async (db, sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (db, sql, args = []) => (await db.query(sql, args)).rows;

// A short owner session for the two API calls below (test users only, same rule as scripts/mint-session.mjs).
const token = randomBytes(32).toString('hex');
await main.query('INSERT INTO sessions (token_hash,user_id,expires_at) SELECT $1, id, $2 FROM users WHERE id=$3 AND is_test=1', [createHash('sha256').update(token).digest('hex'), Date.now() + 15 * 60_000, 'demo-owner']);
const api = async (p, init = {}) => {
  const r = await fetch(BASE + p, { ...init, headers: { cookie: `sh_session=${token}`, 'x-company': COMPANY, 'content-type': 'application/json' } });
  if (!r.ok) throw new Error(`${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

// 1. Put the last take back: the truck in service, the job on it with its crew, the job not started, its pre-trips gone.
if (fs.existsSync(STATE)) {
  const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  if (await one(demo, 'SELECT 1 FROM bookings WHERE id=$1', [s.booking_id])) {
    await demo.query('BEGIN');
    await demo.query(`UPDATE units SET status='active', status_note='' WHERE id=$1`, [s.unit_id]);
    await demo.query('UPDATE bookings SET unit_id=$1 WHERE id=$2', [s.unit_id, s.booking_id]);
    await demo.query('DELETE FROM crew WHERE booking_id=$1', [s.booking_id]);
    for (const c of s.crew) await demo.query('INSERT INTO crew (booking_id,person_id,role) VALUES ($1,$2,$3)', [s.booking_id, c.person_id, c.role]);
    await demo.query(`UPDATE jobs SET status='scheduled' WHERE id=$1 AND status IN ('dispatched','on_site')`, [s.job_id]);
    await demo.query('DELETE FROM inspections WHERE unit_id=$1 AND at >= $2', [s.unit_id, s.taken_at]);
    await demo.query('COMMIT');
    console.log(`Put back: ${s.number} on ${s.unit_no}, ${s.unit_no} in service.`);
  }
}

// 2. Dates to today (locally the nightly job is off).
await api('/api/ops/admin/roll-demo', { method: 'POST' }).catch(e => console.log(`Dates not moved (${e.message}).`));
const { today } = await api('/api/ops/meta');

// 3. Today's scene.
const m = await one(main, 'SELECT m.person_id, u.name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.user_id=$1 AND m.company_id=$2', [DRIVER, COMPANY]);
if (!m?.person_id) { console.error('The crew test login is not linked to an employee. As the owner: POST /api/ops/test-accounts.'); process.exit(1); }
const bk = await one(demo, `SELECT b.id, b.unit_id, b.job_id, b.start_at, b.end_at, u.unit_no, u.type, u.yard_id, u.status, y.name yard, j.number, c.name customer
  FROM crew cr JOIN bookings b ON b.id=cr.booking_id JOIN units u ON u.id=b.unit_id LEFT JOIN yards y ON y.id=u.yard_id JOIN jobs j ON j.id=b.job_id JOIN customers c ON c.id=j.customer_id
  WHERE cr.person_id=$1 AND cr.role='operator' AND b.kind='job' AND b.start_at LIKE $2 ORDER BY b.start_at LIMIT 1`, [m.person_id, today + '%']);
if (!bk) { console.error(`${m.name} has no job booked today (${today}). Reload the sample company, or book one on the board.`); process.exit(1); }
if (bk.status !== 'active') await demo.query(`UPDATE units SET status='active', status_note='' WHERE id=$1`, [bk.unit_id]);
const crew = await all(demo, 'SELECT person_id, role FROM crew WHERE booking_id=$1', [bk.id]);
// Free and bookable, as the board sees it (in service, nothing overdue, not booked in the job's window).
const freeNow = async () => { const b = await api(`/api/ops/board?date=${today}`); return b.units.filter(u => u.type === bk.type && u.yard_id === bk.yard_id && u.id !== bk.unit_id && !b.bookings.some(x => x.unit_id === u.id && x.start_at < bk.end_at && x.end_at > bk.start_at)); };
let same = await freeNow(), free = same.filter(u => !u.blocks.length);
if (!free.length) {
  // The sample leaves some trucks overdue for service. Mark one serviced (the Fleet page's own button) so the scene has a same-yard truck.
  const due = same.find(u => u.status === 'active' && u.blocks.length && u.blocks.every(x => x.startsWith('Service:')));
  if (due) { await api(`/api/ops/units/${due.id}/serviced`, { method: 'POST', body: '{}' }); console.log(`Marked ${due.unit_no} serviced so a truck in the same yard is free.`); same = await freeNow(); free = same.filter(u => !u.blocks.length); }
}
fs.mkdirSync(path.dirname(STATE), { recursive: true });
fs.writeFileSync(STATE, JSON.stringify({ booking_id: bk.id, unit_id: bk.unit_id, unit_no: bk.unit_no, job_id: bk.job_id, number: bk.number, crew, taken_at: new Date().toISOString() }, null, 1));

console.log(`\nReady for a take on ${today} at ${BASE}`);
console.log(`  Driver      ${m.name} (${DRIVER}) is on ${bk.unit_no}, ${bk.number} for ${bk.customer}, ${bk.start_at.slice(11)}-${bk.end_at.slice(11)}, ${bk.yard}`);
console.log(`  Free trucks ${free.length ? free.map(f => f.unit_no).join(', ') + ` (same type, ${bk.yard})` : 'NONE in the same yard: free one up on the board before recording'}`);
console.log('  Dispatcher  test-demo-dispatcher    Owner  demo-owner');

if (process.argv.includes('--links')) {
  console.log('\nSign-in links (each works for 7 days; open one per browser profile or device):');
  for (const id of ['test-demo-field', 'test-demo-dispatcher', 'demo-owner']) console.log(`  ${id.padEnd(22)} ${(await api(`/api/ops/test-accounts/${id}/link`, { method: 'POST' })).url}`);
}
await main.query('DELETE FROM sessions WHERE token_hash=$1', [createHash('sha256').update(token).digest('hex')]);
await main.end(); await demo.end();
