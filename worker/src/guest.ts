// "Try the demo" with no sign-up: a visitor picks a role and gets a short, read-only guest session in the
// presentation company (Northbound Field Services). Guests can open every screen their role allows and ask the AI
// a capped number of questions; anything that would save, send or change data is refused on the server.
import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import type { Env, User } from './env';
import { sha256 } from './auth';
import { companyDb } from './db/companies';

type Ctx = Context<{ Bindings: Env; Variables: any }>;
export const GUEST_ROLES = ['owner', 'dispatcher', 'office', 'sales', 'field', 'customer'] as const;
export type GuestRole = typeof GUEST_ROLES[number];
const NAMES: Record<GuestRole, string> = { owner: 'Guest (owner)', dispatcher: 'Guest (dispatcher)', office: 'Guest (office)', sales: 'Guest (sales)', field: 'Guest (crew)', customer: 'Guest (customer)' };
const HOURS = 4;
export const READ_ONLY = 'This is a read-only demo of a made-up company, so nothing is saved. Book a 20-minute walkthrough to try it on your own trucks: serviceroad.ca';

export const isGuest = (u?: User | null) => !!u && u.id.startsWith('guest-');

// Requests a guest may make that aren't plain reads: signing out, and the AI features that only read. The Home brief
// only writes the day's cached brief (never company records), and a guest can't rewrite one that exists (home.ts).
const POST_OK = [/^\/api\/auth\/signout$/, /^\/api\/ask$/, /^\/api\/ops\/suggest$/, /^\/api\/ops\/home\/brief$/];
const AI = [/^\/api\/ask$/, /^\/api\/ops\/suggest$/, /^\/api\/ops\/home\/brief$/];

// One app replica, so an in-memory window is enough. Keyed by network address.
const hits = new Map<string, number[]>();
export function allow(key: string, max: number, windowMs: number) {
  const now = Date.now(), list = (hits.get(key) ?? []).filter(t => now - t < windowMs);
  if (list.length >= max) { hits.set(key, list); return false; }
  list.push(now); hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
  return true;
}
/** The demo lives at demo.serviceroad.ca. The client's own domain (app.example.com) sends /try there instead of starting a guest session under its name. */
export const DEMO_TRY_URL = 'https://demo.serviceroad.ca/try';
export const isClientHost = (c: Ctx) => [c.req.header('host'), c.req.header('x-forwarded-host')].some(h => /^app\./.test((h || '').split(',')[0].trim()));
export const ipOf = (c: Ctx) => c.req.header('x-forwarded-for')?.split(',')[0].trim() || c.req.header('cf-connecting-ip') || 'local';

/** Middleware, after the user is known: guests read, and ask the AI up to 20 times an hour per network. */
export async function guestGuard(c: Ctx, next: () => Promise<void>) {
  const u = c.get('user') as User | undefined;
  if (!isGuest(u)) return next();
  const path = c.req.path, method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD' && !POST_OK.some(re => re.test(path))) return c.json({ error: READ_ONLY, readOnly: true }, 403);
  // Other visitors' activity (the audit log) and test-account links aren't for guests, even as owner.
  if (/^\/api\/ops\/(audit|test-accounts|members)/.test(path)) return c.json({ error: READ_ONLY, readOnly: true }, 403);
  if (AI.some(re => re.test(path)) && !allow(`ai:${ipOf(c)}`, 20, 3600_000))
    return c.json({ error: 'The demo has answered a lot of questions from your network this hour. Try again later, or book a walkthrough and ask us directly.' }, 429);
  return next();
}

/** POST /api/try { role }: start a guest session in the presentation company. */
export async function startGuest(c: Ctx) {
  const { role } = await c.req.json<{ role: string }>().catch(() => ({ role: '' }));
  if (!GUEST_ROLES.includes(role as GuestRole)) return c.json({ error: 'Pick a role to look around as.' }, 400);
  if (isClientHost(c)) return c.json({ error: `The demo is at ${DEMO_TRY_URL}` }, 404);
  // Per network, so a room sharing one office or trade-show connection can all try it; the AI has its own, lower limit.
  if (!allow(`try:${ipOf(c)}`, 120, 3600_000)) return c.json({ error: 'Too many demo sessions from this network. Try again in an hour.' }, 429);
  const env = c.env;
  const companies = (await env.DB.prepare('SELECT id, db_binding, settings FROM companies').all<any>()).results;
  const co = companies.find(r => { try { return JSON.parse(r.settings || '{}').presentation === true; } catch { return false; } });
  const db = co ? companyDb(env, co.db_binding) : undefined;
  if (!co || !db) return c.json({ error: 'The demo isn’t available here.' }, 404);

  // Field and customer views need a person or customer to stand in for: reuse the ones the owner's test accounts use.
  let personId: string | null = null, customerId: string | null = null;
  if (role === 'field') personId = (await env.DB.prepare(`SELECT person_id FROM memberships WHERE company_id=? AND role='field' AND person_id IS NOT NULL ORDER BY created_at LIMIT 1`).bind(co.id).first<any>())?.person_id
    ?? (await db.prepare('SELECT person_id AS id FROM crew GROUP BY person_id ORDER BY COUNT(*) DESC LIMIT 1').first<any>())?.id ?? null;
  if (role === 'customer') customerId = (await env.DB.prepare(`SELECT customer_id FROM memberships WHERE company_id=? AND role='customer' AND customer_id IS NOT NULL ORDER BY created_at LIMIT 1`).bind(co.id).first<any>())?.customer_id
    ?? (await db.prepare('SELECT id FROM customers ORDER BY name LIMIT 1').first<any>())?.id ?? null;
  if ((role === 'field' && !personId) || (role === 'customer' && !customerId)) return c.json({ error: 'That view isn’t set up in the demo yet. Try the owner view.' }, 409);

  const id = `guest-${role}`, now = new Date().toISOString();
  await env.DB.prepare('INSERT OR IGNORE INTO users (id,email,name,company,phone,role,created_at,is_test) VALUES (?,?,?,?,?,?,?,0)')
    .bind(id, `${id}@demo.serviceroad.invalid`, NAMES[role as GuestRole], 'Demo visitor', '', 'sales', now).run();
  await env.DB.prepare(`UPDATE users SET role='sales' WHERE id=?`).bind(id).run();   // older guest rows were stored as 'owner'
  await env.DB.prepare('DELETE FROM memberships WHERE user_id=?').bind(id).run();
  await env.DB.prepare('INSERT INTO memberships (user_id,company_id,role,person_id,customer_id,created_at) VALUES (?,?,?,?,?,?)')
    .bind(id, co.id, role, personId, customerId, now).run();
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
  await env.DB.prepare('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').bind(await sha256(token), id, Date.now() + HOURS * 3600_000).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id LIKE ? AND expires_at < ?').bind('guest-%', Date.now()).run();
  setCookie(c, 'sh_session', token, { httpOnly: true, secure: (env as any).APP_URL?.startsWith('https') ?? true, sameSite: 'Lax', path: '/', maxAge: HOURS * 3600 });
  return c.json({ ok: true });
}
