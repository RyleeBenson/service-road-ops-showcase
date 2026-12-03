// Company sign-up with manual approval.
// 1. Someone signs in with an email code. If no owner added them to a company, Ops shows "Set up your company".
// 2. They ask for a company workspace (plan_requests, plan='team'). Service Road gets an email.
// 3. Service Road approves on the admin screen: the company is created in its own Postgres schema, with every
//    company table, and the requester becomes its owner. They get an email that it is ready.
//    Declining tells them by email and closes the request.
import { Hono, type Context } from 'hono';
import type { Env, User } from './env';
import { currentUser } from './auth';
import { allow, isGuest } from './guest';
import { sendEmail, shell, esc } from './email';

type Ctx = Context<{ Bindings: Env; Variables: any }>;

/** Time zones a company can pick (Canada). */
export const TIMEZONES: [string, string][] = [
  ['America/Edmonton', 'Mountain (Alberta)'], ['America/Vancouver', 'Pacific (BC)'], ['America/Regina', 'Saskatchewan'],
  ['America/Winnipeg', 'Central (Manitoba)'], ['America/Toronto', 'Eastern (Ontario, Quebec)'], ['America/Halifax', 'Atlantic'],
  ['America/St_Johns', 'Newfoundland'], ['America/Whitehorse', 'Yukon'], ['America/Yellowknife', 'Northwest Territories'],
];

const nowIso = () => new Date().toISOString();
/** Only the live app sends mail: local test runs must never email anyone. */
const live = (env: Env) => String(env.APP_URL ?? '').startsWith('https://');
const fail = (status: number, error: string) => Object.assign(new Error(error), { status });

export async function latestRequest(env: Env, userId: string) {
  return env.DB.prepare(`SELECT id, company, timezone, status, created_at, answered_at FROM plan_requests WHERE user_id=? AND plan='team' ORDER BY created_at DESC LIMIT 1`).bind(userId).first<any>();
}

export const signup = new Hono<{ Bindings: Env; Variables: any }>();
signup.onError((e: any, c) => c.json({ error: e.message ?? 'Something went wrong.' }, (e.status ?? 400) as any));

async function signedIn(c: Ctx): Promise<User> {
  const u = await currentUser(c);
  if (!u) throw fail(401, 'Sign in first.');
  if (isGuest(u)) throw fail(403, 'The demo is read-only. Book a walkthrough at serviceroad.ca.');
  return u;
}

/** Ask Service Road for a company workspace: { company, timezone, phone?, message? }. One open request per person. */
signup.post('/request', async c => {
  const u = await signedIn(c);
  const member = await c.env.DB.prepare('SELECT 1 AS ok FROM memberships WHERE user_id=? LIMIT 1').bind(u.id).first<any>();
  if (member) throw fail(400, 'You are already part of a company. Open Ops to get to it.');
  const b = await c.req.json<any>().catch(() => ({}));
  const s = (v: any, n: number) => String(v ?? '').trim().slice(0, n);
  const company = s(b.company, 80), phone = s(b.phone, 30), message = s(b.message, 1000);
  const timezone = TIMEZONES.some(([z]) => z === b.timezone) ? String(b.timezone) : 'America/Edmonton';
  if (company.length < 2) throw fail(400, 'Enter your company name.');
  const open = await latestRequest(c.env, u.id);
  if (open?.status === 'open') {
    await c.env.DB.prepare('UPDATE plan_requests SET company=?, timezone=?, phone=?, message=? WHERE id=?').bind(company, timezone, phone, message, open.id).run();
    return c.json({ ok: true, request: { ...open, company, timezone } });
  }
  if (!allow(`signup:${u.id}`, 3, 86400_000)) throw fail(429, 'We have your request. Service Road will be in touch.');
  const id = crypto.randomUUID(), at = nowIso();
  await c.env.DB.prepare('INSERT INTO plan_requests (id,user_id,plan,name,company,phone,message,timezone,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, u.id, 'team', s(u.name, 80), company, phone, message, timezone, at).run();
  const to = String(c.env.ADMIN_CONTACT ?? '').replace(/^mailto:/, '');
  if (to && live(c.env)) {
    await sendEmail(c.env, [to], `Company sign-up: ${company}`,
      shell('Company sign-up', `<p><b>${esc(u.name || u.email)}</b> (${esc(u.email)}) asked for a company workspace for <b>${esc(company)}</b>.</p>${message ? `<p>${esc(message)}</p>` : ''}<p><a href="${esc(c.env.APP_URL)}/explore/admin">Approve or decline it on the admin screen</a>.</p>`),
      `${u.name || u.email} (${u.email}) asked for a company workspace for ${company}. Approve or decline it at ${c.env.APP_URL}/explore/admin`).catch(e => console.error('signup email', e));
  }
  return c.json({ ok: true, request: { id, company, timezone, status: 'open', created_at: at } });
});

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'company';
const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');

/** Create the company, its tables and the owner's sign-in. Called from the platform owner's admin screen. */
export async function approveCompanyRequest(env: Env, requestId: string, by: string) {
  const r = await env.DB.prepare(`SELECT * FROM plan_requests WHERE id=? AND plan='team'`).bind(requestId).first<any>();
  if (!r) throw fail(404, 'No company request with that id.');
  if (r.status !== 'open') throw fail(400, `That request was already ${r.status}.`);
  const u = await env.DB.prepare('SELECT id, email, name FROM users WHERE id=?').bind(r.user_id).first<any>();
  if (!u) throw fail(404, 'The person who asked no longer has an account.');
  if (await env.DB.prepare('SELECT 1 AS ok FROM memberships WHERE user_id=? LIMIT 1').bind(u.id).first<any>()) throw fail(400, `${u.email} is already part of a company.`);
  if (!env.provisionSchema) throw fail(500, 'Creating companies needs the Azure server (Postgres).');
  const id = `${slug(r.company)}-${hex(2)}`, schema = `co_${hex(6)}`, at = nowIso();
  await env.provisionSchema(schema);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO companies (id,name,db_binding,timezone,settings,created_at) VALUES (?,?,?,?,?,?)').bind(id, r.company, `schema:${schema}`, r.timezone || 'America/Edmonton', '{}', at),
    env.DB.prepare('INSERT INTO memberships (user_id,company_id,role,created_at) VALUES (?,?,?,?)').bind(u.id, id, 'owner', at),
    env.DB.prepare(`UPDATE plan_requests SET status='granted', answered_at=?, answered_by=?, company_id=? WHERE id=?`).bind(at, by, id, requestId),
  ]);
  if (live(env)) {
    await sendEmail(env, [u.email], `${r.company} is ready on Service Road Ops`,
      shell('Your company is ready', `<p>Your company workspace for <b>${esc(r.company)}</b> is set up, and you are its owner.</p><p><a href="${esc(env.APP_URL)}">Open Service Road Ops</a> and sign in with ${esc(u.email)}. From there you can add your trucks, crews and customers, add your team by email, and see the app as each role.</p>`),
      `Your company workspace for ${r.company} is set up, and you are its owner. Open ${env.APP_URL} and sign in with ${u.email}.`).catch(e => console.error('approve email', e));
  }
  return { company: { id, name: r.company } };
}

/** Close a company request and tell the person. */
export async function declineCompanyRequest(env: Env, requestId: string, by: string) {
  const r = await env.DB.prepare(`SELECT r.*, u.email FROM plan_requests r LEFT JOIN users u ON u.id=r.user_id WHERE r.id=?`).bind(requestId).first<any>();
  if (!r) throw fail(404, 'No request with that id.');
  if (r.status !== 'open') throw fail(400, `That request was already ${r.status}.`);
  await env.DB.prepare(`UPDATE plan_requests SET status='declined', answered_at=?, answered_by=? WHERE id=?`).bind(nowIso(), by, requestId).run();
  if (r.plan === 'team' && r.email && live(env)) {
    await sendEmail(env, [r.email], `About your Service Road Ops request`,
      shell('Your request', `<p>Thanks for asking about a company workspace for <b>${esc(r.company)}</b>. We are not setting it up right now.</p><p>If your company already uses Service Road Ops, ask your owner to add ${esc(r.email)} to the team. Questions: call or text 000-000-0000.</p>`),
      `Thanks for asking about a company workspace for ${r.company}. We are not setting it up right now. If your company already uses Service Road Ops, ask your owner to add ${r.email}. Questions: 000-000-0000.`).catch(e => console.error('decline email', e));
  }
}
