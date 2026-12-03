// Control plane: which company a request is for, the caller's role there, and that company's database.
import type { Context, Next } from 'hono';
import type { Env, User } from '../env';
import { companyDb } from '../db/companies';
import { latestRequest } from '../signup';

export type Role = 'owner' | 'dispatcher' | 'office' | 'field' | 'sales' | 'customer';
export const ROLES: Role[] = ['owner', 'dispatcher', 'office', 'field', 'sales', 'customer'];
export interface CompanySettings {
  dayStart: number;          // board opens at this hour
  dayEnd: number;
  warnHours: number;         // warn when a person's booked hours in a day pass this
  maxHours: number;          // block above this (Alberta: 13 h driving / 14 h on duty)
  expiryWarnDays: number;    // tickets expiring within this many days warn
  autoSheets: boolean;       // push crew sheets automatically the evening before
  weeklySales: boolean;      // email + push the AI weekly sales report Monday morning
  presentation?: boolean;    // public demo company: fictional data, no sample labels
  teamLock?: boolean;        // everyone stays in Team mode: market screens are refused on the server (docs/TIERS-PLAN.md)
}
export const DEFAULT_SETTINGS: CompanySettings = { dayStart: 5, dayEnd: 21, warnHours: 12, maxHours: 14, expiryWarnDays: 30, autoSheets: false, weeklySales: false };

export interface Tenant {
  company: { id: string; name: string; timezone: string };
  role: Role;
  personId: string | null;
  customerId: string | null;   // set for the customer role: everything is filtered to this customer
  viewing: Role | null;        // an owner previewing another role ("view as"); null when acting as themselves
  db: D1Database;
  settings: CompanySettings;
  actor: string;             // display name for the timeline
}

// What each role may do. Owner: everything. Dispatcher: operations. Office: customers, jobs, people admin.
// Field: read the board, their own sheet. Sales: read-only operations plus customers.
// Customer: only the customer portal (their own jobs, sites, tickets, requests).
const CAN: Record<string, Role[]> = {
  'portal': ['customer'],
  'crm': ['owner', 'sales', 'office'],
  'sites': ['owner', 'dispatcher', 'office', 'sales'],
  'home': ['owner', 'office', 'dispatcher'],
  'connect': ['owner', 'office'],
  'inbox': ['owner', 'office', 'dispatcher'],
  'spend': ['owner', 'office'],
  'ask': ['owner', 'dispatcher', 'office', 'field', 'sales', 'customer'],
  'ops.read': ['owner', 'dispatcher', 'office', 'field', 'sales'],
  'book': ['owner', 'dispatcher'],
  'fleet.write': ['owner', 'dispatcher'],
  'people.write': ['owner', 'dispatcher', 'office'],
  'customers.write': ['owner', 'dispatcher', 'office', 'sales'],
  'jobs.write': ['owner', 'dispatcher', 'office'],
  'import': ['owner', 'dispatcher', 'office'],
  'tickets.write': ['owner', 'dispatcher', 'office', 'field'],
  'tickets.approve': ['owner', 'dispatcher', 'office'],
  'billing': ['owner', 'office'],
  'safety.write': ['owner', 'dispatcher', 'office', 'field', 'sales'],
  'safety.review': ['owner', 'dispatcher', 'office'],
  'time.write': ['owner', 'dispatcher', 'office', 'field', 'sales'],
  'time.approve': ['owner', 'dispatcher', 'office'],
  'payroll': ['owner', 'office'],
  'finance': ['owner', 'office'],
  'reports': ['owner', 'office', 'dispatcher'],
  'reports.customer': ['owner', 'office'],
  'reports.approve': ['owner'],
  'tasks': ['owner', 'dispatcher', 'office', 'sales'],
  'tasks.all': ['owner', 'office'],
  'quotes': ['owner', 'office', 'sales'],
  'sms': ['owner', 'dispatcher', 'office'],
  'admin': ['owner'],
};
export const can = (role: Role, action: keyof typeof CAN | string) => (CAN[action] ?? []).includes(role);
export const permissions = (role: Role) => Object.keys(CAN).filter(k => can(role, k));

export async function tenantMiddleware(c: Context<{ Bindings: Env; Variables: any }>, next: Next) {
  const user = c.get('user') as User;
  const want = c.req.header('x-company') ?? '';
  const rows = (await c.env.DB.prepare(
    `SELECT m.role, m.person_id, m.customer_id, co.id, co.name, co.timezone, co.db_binding, co.settings FROM memberships m JOIN companies co ON co.id=m.company_id WHERE m.user_id=? ORDER BY m.created_at`,
  ).bind(user.id).all<any>()).results;
  let m = rows.find(r => r.id === want) ?? rows[0];
  if (!m && user.kind === 'public') return c.json({ error: 'Free and Individual accounts use the facility explorer, not a company workspace.', public: true }, 403);
  if (!m) {
    // An owner added this email to their company: join it with the role they picked.
    const inv = await c.env.DB.prepare(`SELECT i.role AS invited_role, co.* FROM company_invites i JOIN companies co ON co.id=i.company_id WHERE i.email=? ORDER BY i.created_at LIMIT 1`).bind(user.email.toLowerCase()).first<any>();
    if (inv) {
      const role = inv.invited_role as Role;
      await c.env.DB.batch([
        c.env.DB.prepare('INSERT INTO memberships (user_id,company_id,role,created_at) VALUES (?,?,?,?)').bind(user.id, inv.id, role, new Date().toISOString()),
        c.env.DB.prepare('DELETE FROM company_invites WHERE company_id=? AND email=?').bind(inv.id, user.email.toLowerCase()),
      ]);
      m = { ...inv, role, person_id: null, customer_id: null };
    } else if (user.role === 'owner') {
      // Service Road's own account (users.role='owner') joins the first company as owner, as before.
      const co = await c.env.DB.prepare('SELECT * FROM companies ORDER BY created_at LIMIT 1').first<any>();
      if (!co) return c.json({ error: 'No company is set up yet.' }, 403);
      await c.env.DB.prepare('INSERT INTO memberships (user_id,company_id,role,created_at) VALUES (?,?,?,?)').bind(user.id, co.id, 'owner', new Date().toISOString()).run();
      m = { ...co, role: 'owner', person_id: null, customer_id: null };
    } else {
      // Not part of any company: the app shows "Set up your company" (worker/src/signup.ts) with their request, if any.
      const request = await latestRequest(c.env, user.id);
      return c.json({ error: 'You are signed in, but not part of a company yet.', noCompany: true, request, email: user.email, name: user.name, company: user.company }, 403);
    }
  }
  const db = companyDb(c.env, m.db_binding);
  if (!db) return c.json({ error: `Company database ${m.db_binding} is not bound to this Worker.` }, 500);
  let settings = DEFAULT_SETTINGS;
  try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(m.settings || '{}') }; } catch { /* keep defaults */ }
  let role: Role = m.role, personId: string | null = m.person_id, customerId: string | null = m.customer_id ?? null, viewing: Role | null = null;
  // "View as": only a real owner may preview another role, optionally as a specific person or customer.
  const as = c.req.header('x-view-as') as Role | undefined;
  if (as && m.role === 'owner' && ROLES.includes(as) && as !== 'owner') {
    role = as; viewing = as;
    personId = as === 'field' ? (c.req.header('x-view-person') || null) : null;
    customerId = as === 'customer' ? (c.req.header('x-view-customer') || null) : null;
  }
  if (role === 'customer' && !customerId) return c.json({ error: viewing ? 'Pick which customer to view as.' : 'Your sign-in is waiting for access. Pilot Field Co will set it up shortly.', pending: !viewing }, 403);
  const t: Tenant = { company: { id: m.id, name: m.name, timezone: m.timezone }, role, personId, customerId, viewing, db, settings, actor: user.name || user.email };
  c.set('tenant', t);
  await next();
}

export function need(c: Context<any>, action: string) {
  const t = c.get('tenant') as Tenant;
  if (!can(t.role, action)) throw Object.assign(new Error(`Your role (${t.role}) can't do that. Ask an owner.`), { status: 403 });
  return t;
}
