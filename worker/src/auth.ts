// Passwordless sign-in: email a 6-digit code, then a 30-day httpOnly session cookie.
import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Env, User } from './env';
import { sendEmail, shell, esc } from './email';

const enc = new TextEncoder();
export async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;

export async function requestCode(env: Env, rawEmail: string, ip = 'unknown') {
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new Error('Enter a valid email address.');
  const hourAgo = Date.now() - 3600_000;
  const n = (await env.DB.prepare('SELECT COUNT(*) n FROM code_requests WHERE ip=? AND at>?').bind(ip, hourAgo).first<{ n: number }>())!.n;
  if (n >= 8) throw new Error('Too many sign-in requests from this network. Try again in an hour.');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO code_requests (ip, at) VALUES (?, ?)').bind(ip, Date.now()),
    env.DB.prepare('DELETE FROM code_requests WHERE at < ?').bind(hourAgo),
  ]);
  const recent = await env.DB.prepare('SELECT expires_at FROM login_codes WHERE email=?').bind(email).first<{ expires_at: number }>();
  if (recent && recent.expires_at - 9 * 60_000 > Date.now()) throw new Error('A code was just sent. Wait a minute before asking again.');
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
  await env.DB.prepare('INSERT OR REPLACE INTO login_codes (email, code_hash, expires_at, attempts) VALUES (?,?,?,0)')
    .bind(email, await sha256(`${email}:${code}`), Date.now() + 10 * 60_000).run();
  await sendEmail(env, [email], `${code} is your Service Road Ops code`,
    shell('Sign in', `<p style="margin:0 0 12px">Your sign-in code:</p>
<p style="font-size:34px;letter-spacing:.3em;font-weight:700;margin:0 0 16px;font-family:ui-monospace,Menlo,monospace">${code}</p>
<p style="color:#7a705c;margin:0">It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>`),
    `Your Service Road Ops sign-in code is ${code}. It expires in 10 minutes.`);
}

export const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,23}$/;
export async function usernameProblem(env: Env, raw: string, self?: string) {
  const u = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(u)) return 'Pick a username of 3 to 24 letters, numbers, dots, dashes or underscores.';
  const taken = await env.DB.prepare('SELECT id FROM users WHERE username=?').bind(u).first<{ id: string }>();
  if (taken && taken.id !== self) return 'That username is taken. Try another.';
  return null;
}

export async function verifyCode(c: Context<{ Bindings: Env; Variables: any }>, rawEmail: string, code: string, profile: { name?: string; company?: string; phone?: string; username?: string; kind?: string }) {
  const env = c.env;
  const email = rawEmail.trim().toLowerCase();
  const row = await env.DB.prepare('SELECT * FROM login_codes WHERE email=?').bind(email).first<{ code_hash: string; expires_at: number; attempts: number }>();
  if (!row || row.expires_at < Date.now()) throw new Error('That code has expired. Ask for a new one.');
  if (row.attempts >= 5) throw new Error('Too many tries. Ask for a new code.');
  if (row.code_hash !== await sha256(`${email}:${code.trim()}`)) {
    await env.DB.prepare('UPDATE login_codes SET attempts=attempts+1 WHERE email=?').bind(email).run();
    throw new Error('That code is not right.');
  }
  let user = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first<User>();
  // A free account from /explore: a username, no company. Checked before the code is spent so the person can fix it.
  const pub = !user && profile.kind === 'public';
  if (pub) { const p = await usernameProblem(env, profile.username ?? ''); if (p) throw new Error(p); }
  await env.DB.prepare('DELETE FROM login_codes WHERE email=?').bind(email).run();
  if (!user) {
    const count = (await env.DB.prepare('SELECT COUNT(*) n FROM users').first<{ n: number }>())!.n;
    user = { id: crypto.randomUUID(), email, name: (profile.name ?? '').slice(0, 80), company: (profile.company ?? '').slice(0, 80), phone: (profile.phone ?? '').slice(0, 30), role: count === 0 ? 'owner' : 'sales' };
    await env.DB.prepare('INSERT INTO users (id,email,name,company,phone,role,created_at,kind,username) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(user.id, user.email, user.name, user.company, user.phone, user.role, new Date().toISOString(), pub ? 'public' : 'ops', pub ? profile.username!.trim().toLowerCase() : null).run();
    user.kind = pub ? 'public' : 'ops';
  }
  const token = randomToken();
  await env.DB.prepare('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').bind(await sha256(token), user.id, Date.now() + 30 * 86400_000).run();
  setCookie(c, 'sh_session', token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 30 * 86400 });
  return user;
}

export async function currentUser(c: Context<{ Bindings: Env; Variables: any }>): Promise<User | null> {
  const token = getCookie(c, 'sh_session');
  if (!token) return null;
  return c.env.DB.prepare('SELECT u.id,u.email,u.name,u.company,u.phone,u.role,u.is_test,u.kind,u.username,u.profile FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?')
    .bind(await sha256(token), Date.now()).first<User>();
}

export async function signOut(c: Context<{ Bindings: Env; Variables: any }>) {
  const token = getCookie(c, 'sh_session');
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256(token)).run();
  deleteCookie(c, 'sh_session', { path: '/' });
}

export { esc };
