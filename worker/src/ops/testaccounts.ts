// Test accounts: one real sign-in per role (dispatcher, office, field, sales, customer), created by an owner,
// so every perspective can be tried end to end with the server's real role checks (not just "view as").
// They use reserved .invalid addresses (never emailed) and sign in with an owner-issued link.
import { Hono } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { sha256 } from '../auth';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const tests = new Hono<Ctx>();

const SET = [
  { key: 'dispatcher', name: 'Dana (test dispatcher)', role: 'dispatcher' },
  { key: 'office', name: 'Olivia (test office)', role: 'office' },
  { key: 'field', name: 'Field test login', role: 'field' },
  { key: 'sales', name: 'Sam (test sales)', role: 'sales' },
  { key: 'customer', name: 'Customer test login', role: 'customer' },
];
const emailFor = (company: string, key: string) => `test-${key}@${company}.serviceroad.invalid`;

tests.get('/', async c => {
  const t = need(c, 'admin');
  const rows = (await c.env.DB.prepare(`SELECT u.id, u.name, u.email, m.role, m.person_id, m.customer_id FROM users u JOIN memberships m ON m.user_id=u.id AND m.company_id=? WHERE u.is_test=1 ORDER BY u.created_at`).bind(t.company.id).all<any>()).results;
  const names = new Map<string, string>();
  for (const r of rows) {
    if (r.person_id) names.set(r.id, (await t.db.prepare('SELECT name FROM people WHERE id=?').bind(r.person_id).first<any>())?.name ?? '');
    if (r.customer_id) names.set(r.id, (await t.db.prepare('SELECT name FROM customers WHERE id=?').bind(r.customer_id).first<any>())?.name ?? '');
  }
  return c.json({ accounts: rows.map(r => ({ ...r, linked: names.get(r.id) ?? null })) });
});

tests.post('/', async c => {
  const t = need(c, 'admin');
  const b = await c.req.json<{ person_id?: string; customer_id?: string }>().catch(() => ({} as any));
  const person = b.person_id || (await t.db.prepare(`SELECT p.id FROM people p JOIN crew cr ON cr.person_id=p.id GROUP BY p.id ORDER BY COUNT(*) DESC LIMIT 1`).first<any>())?.id || (await t.db.prepare(`SELECT id FROM people WHERE status='active' ORDER BY name LIMIT 1`).first<any>())?.id || null;
  const customer = b.customer_id || (await t.db.prepare(`SELECT customer_id id FROM jobs GROUP BY customer_id ORDER BY COUNT(*) DESC LIMIT 1`).first<any>())?.id || null;
  const now = new Date().toISOString();
  for (const s of SET) {
    const email = emailFor(t.company.id, s.key);
    let u = await c.env.DB.prepare('SELECT id FROM users WHERE email=?').bind(email).first<any>();
    if (!u) { u = { id: `test-${t.company.id}-${s.key}` }; await c.env.DB.prepare('INSERT INTO users (id,email,name,company,phone,role,created_at,is_test) VALUES (?,?,?,?,?,?,?,1)').bind(u.id, email, s.name, t.company.name, '', 'sales', now).run(); }
    await c.env.DB.prepare('INSERT OR REPLACE INTO memberships (user_id,company_id,role,person_id,customer_id,created_at) VALUES (?,?,?,?,?,?)')
      .bind(u.id, t.company.id, s.role, s.role === 'field' ? person : null, s.role === 'customer' ? customer : null, now).run();
    // Field and customer logins take the name of who they stand in for, so activity reads naturally.
    const linkedName = s.role === 'field' && person ? (await t.db.prepare('SELECT name FROM people WHERE id=?').bind(person).first<any>())?.name
      : s.role === 'customer' && customer ? (await t.db.prepare('SELECT ct.name FROM contacts ct WHERE ct.customer_id=? LIMIT 1').bind(customer).first<any>())?.name : null;
    if (linkedName) await c.env.DB.prepare('UPDATE users SET name=? WHERE id=?').bind(linkedName, u.id).run();
  }
  return c.json({ ok: true });
});

tests.post('/:userId/link', async c => {
  const t = need(c, 'admin');
  const u = await c.env.DB.prepare('SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id AND m.company_id=? WHERE u.id=? AND u.is_test=1').bind(t.company.id, c.req.param('userId')).first<any>();
  if (!u) throw new Error('Not a test account.');
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
  await c.env.DB.prepare('INSERT INTO test_links (token_hash,user_id,expires_at,created_by) VALUES (?,?,?,?)').bind(await sha256(token), u.id, Date.now() + 7 * 86400_000, t.actor).run();
  const origin = new URL(c.req.url).origin;
  return c.json({ url: `${origin}/api/auth/test/${token}`, expires: new Date(Date.now() + 7 * 86400_000).toISOString() });
});

tests.delete('/', async c => {
  const t = need(c, 'admin');
  const ids = (await c.env.DB.prepare('SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id AND m.company_id=? WHERE u.is_test=1').bind(t.company.id).all<any>()).results.map(r => r.id);
  for (const id of ids) await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id), c.env.DB.prepare('DELETE FROM test_links WHERE user_id=?').bind(id),
    c.env.DB.prepare('DELETE FROM memberships WHERE user_id=?').bind(id), c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(id),
    c.env.DB.prepare('DELETE FROM users WHERE id=? AND is_test=1').bind(id),
  ]);
  return c.json({ removed: ids.length });
});
