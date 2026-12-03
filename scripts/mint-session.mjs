// Mint a sign-in session for a TEST user (is_test=1) directly in Postgres. Prints the cookie value.
// Used to drive scripted demo recordings without email. Refuses real (non-test) users.
//   DATABASE_URL=... node scripts/mint-session.mjs <user_id> [hours=6]
import pg from 'pg'; import { createHash, randomBytes } from 'node:crypto';
const url = process.env.DATABASE_URL, id = process.argv[2], hours = Number(process.argv[3] ?? 6);
const db = new pg.Client({ connectionString: url, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : { rejectUnauthorized: true } });
await db.connect();
const u = (await db.query('SELECT id FROM users WHERE id=$1 AND is_test=1', [id])).rows[0];
if (!u) { console.error('Not a test user.'); process.exit(1); }
const token = randomBytes(32).toString('hex');
await db.query('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ($1,$2,$3)', [createHash('sha256').update(token).digest('hex'), id, Date.now() + hours * 3600_000]);
console.log(token); await db.end();
