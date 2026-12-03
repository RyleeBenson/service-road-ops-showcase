// Access tiers for the public facility and market tool, and Team mode (docs/TIERS-PLAN.md).
// Like CAN in ops/tenant.ts for roles, this is the one list of what each plan may do. Every route asks entitled();
// anything not allowed is refused or left out of the JSON, never only hidden in the browser.
import type { Env, User } from './env';
import { isGuest } from './guest';

export type Plan = 'anonymous' | 'free' | 'individual' | 'team';
export type Mode = 'market' | 'team';
export const PRICES = { individual: { cad: 129, per: 'month' } } as const;

const MARKET = ['explore.counts', 'explore.pins', 'facility.detail', 'market.totals', 'market.full', 'routes.own', 'ai.summary', 'dashboard.market', 'news', 'writeups', 'stocks', 'lsd.lookup'];
const BASE: Record<Plan, string[]> = {
  anonymous: ['explore.counts', 'market.totals', 'lsd.lookup'],
  free: ['explore.counts', 'explore.pins', 'market.totals', 'lsd.lookup'],
  individual: ['explore.counts', 'explore.pins', 'market.totals', 'lsd.lookup', 'facility.detail', 'market.full', 'routes.own', 'ai.summary', 'dashboard.market', 'news', 'writeups'],
  team: ['explore.counts', 'explore.pins', 'market.totals', 'lsd.lookup', 'facility.detail', 'market.full', 'routes.own', 'ai.summary', 'dashboard.market', 'news', 'writeups', 'stocks', 'dashboard.team', 'dashboard.share', 'team.mode'],
};
/** AI questions a month (facility summaries + write-ups) for people paying for themselves. Teams use the company's AI policy. */
export const AI_CAP: Record<Plan, number> = { anonymous: 0, free: 0, individual: 50, team: 200 };
const TEAM_ROLES = ['owner', 'dispatcher', 'office', 'sales'];

export interface Access {
  plan: Plan;
  user: User | null;
  platformOwner: boolean;      // Service Road: grants plans, reads requests
  companyId: string | null;    // the Team this request is for (x-company or first)
  companyName: string | null;
  role: string | null;         // role in that company
  mode: Mode;
  locked: boolean;             // company keeps everyone in Team mode
  entitlements: string[];
}

const today = () => new Date().toISOString().slice(0, 10);

/** Who is asking and what they may do. `mode` is the stored choice; guests share one user row, so theirs comes from x-mode. */
export async function access(env: Env, user: User | null, headers: { company?: string; mode?: string } = {}): Promise<Access> {
  if (!user) return { plan: 'anonymous', user: null, platformOwner: false, companyId: null, companyName: null, role: null, mode: 'market', locked: false, entitlements: BASE.anonymous };
  const guest = isGuest(user);
  const mems = (await env.DB.prepare(`SELECT m.role, m.mode, co.id, co.name, co.settings FROM memberships m JOIN companies co ON co.id=m.company_id WHERE m.user_id=? ORDER BY m.created_at`).bind(user.id).all<any>()).results;
  const m = mems.find(r => r.id === headers.company) ?? mems[0] ?? null;
  let settings: any = {}; try { settings = JSON.parse(m?.settings || '{}'); } catch { /* none */ }
  const locked = !!m && settings.teamLock === true;

  let plan: Plan = 'free';
  if (m && TEAM_ROLES.includes(m.role)) {
    // Every company in Ops is a Team (they're set up by Service Road). An ended company subscription turns that off.
    const sub = await env.DB.prepare(`SELECT status, period_end FROM subscriptions WHERE company_id=? AND plan='team' ORDER BY created_at DESC LIMIT 1`).bind(m.id).first<any>();
    if (!sub || (sub.status === 'active' && (!sub.period_end || sub.period_end >= today()))) plan = 'team';
  }
  if (plan !== 'team' && !guest) {
    const sub = await env.DB.prepare(`SELECT 1 AS ok FROM subscriptions WHERE user_id=? AND plan='individual' AND status='active' AND (period_end IS NULL OR period_end >= ?) LIMIT 1`).bind(user.id, today()).first<any>();
    if (sub) plan = 'individual';
  }
  // Mode only means something inside a company. Locked companies and field/customer roles (no market screens) stay in Team mode.
  let mode: Mode = 'market';
  if (m) {
    const want = guest ? headers.mode : m.mode;
    mode = locked || !TEAM_ROLES.includes(m.role) ? 'team' : want === 'team' ? 'team' : 'market';
  }
  let ent = [...BASE[plan]];
  if (m && !TEAM_ROLES.includes(m.role)) ent = ent.filter(e => !MARKET.includes(e) || BASE.free.includes(e));
  if (mode === 'team') ent = ent.filter(e => !MARKET.includes(e));   // Team mode mutes the market side completely
  return {
    // Service Road's own account. Test accounts only count on a local copy (so QA can reach the admin screen there).
    plan, user, platformOwner: user.role === 'owner' && !guest && user.kind !== 'public' && (!user.is_test || String(env.APP_URL ?? '').startsWith('http://localhost')),
    companyId: m?.id ?? null, companyName: m?.name ?? null, role: m?.role ?? null, mode, locked, entitlements: ent,
  };
}

export const entitled = (a: Access, key: string) => a.entitlements.includes(key);
export const isMarketKey = (key: string) => MARKET.includes(key);

/** What the next plan up adds, for the upgrade panel next to a locked item. */
export function upgradeFor(a: Access): { plan: Plan; label: string } | null {
  if (a.mode === 'team') return null;
  if (a.plan === 'anonymous') return { plan: 'free', label: 'Create a free account to see facility names and LSDs.' };
  if (a.plan === 'free') return { plan: 'individual', label: `Operator, status, licence, drilling nearby and AI summaries come with Individual ($${PRICES.individual.cad} a month).` };
  return null;
}

/** The error a route returns when the plan or mode doesn't allow it. */
export function refusal(a: Access, what: string) {
  if (a.mode === 'team' && isMarketKey(what)) return { status: 403, body: { error: a.locked ? 'Your company keeps everyone in Team mode, so market screens are off.' : 'You are in Team mode. Switch to market mode to see this.', mode: 'team', locked: a.locked } };
  if (a.plan === 'anonymous') return { status: 401, body: { error: 'Create a free account to see this.', upgrade: 'free' } };
  const up = upgradeFor(a);
  return { status: 403, body: { error: up?.label ?? 'Your plan does not include this.', upgrade: up?.plan ?? null } };
}
