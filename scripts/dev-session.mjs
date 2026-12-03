// Local development only: mint a sign-in session for a user in the LOCAL D1 so the app can be used
// under `wrangler dev` without emailing a code. Prints the cookie value. Never touches the remote DB.
//   node scripts/dev-session.mjs [email]   (default: the first owner)
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
const email = process.argv[2];
const W = new URL('../node_modules/.bin/wrangler', import.meta.url).pathname;
const q = sql => JSON.parse(execFileSync(W, ['d1', 'execute', 'service-road-ops', '--local', '--json', '--command', sql], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' }))[0].results;
const where = email ? `email='${email.replace(/'/g, "''")}'` : `role='owner'`;
const u = q(`SELECT id,email FROM users WHERE ${where} ORDER BY created_at LIMIT 1`)[0];
if (!u) { console.error('No such local user.'); process.exit(1); }
const token = randomBytes(32).toString('hex');
const hash = createHash('sha256').update(token).digest('hex');
q(`INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ('${hash}','${u.id}',${Date.now() + 30 * 86400_000})`);
console.log(token);
console.error(`Session for ${u.email}. In the browser console on the local app: document.cookie = "sh_session=${token}; path=/"`);
