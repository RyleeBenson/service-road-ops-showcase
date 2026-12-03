// Accounts: the people at each customer or prospect, follow-up tasks with reminders, email filed against the
// account automatically, account health from the records, and a cited "next step" the AI suggests (a person
// decides whether it becomes a task).
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, can, DEFAULT_SETTINGS, type Tenant } from './tenant';
import { localToday } from './sample';
import { logEvent } from './timeline';
import { addDays, daysBetween } from './finance';
import { claude, newMeter } from '../ai';
import { pushToUser } from '../push';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const accounts = new Hono<Ctx>();
const nowIso = () => new Date().toISOString();
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const str = (v: unknown, n = 200) => String(v ?? '').trim().slice(0, n);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const r0 = (n: number) => Math.round(n);
const T = (c: Context<Ctx>) => c.get('tenant');

// ---------------- contacts ----------------
accounts.get('/contacts', async c => {
  const t = need(c, 'crm');
  const rows = (await t.db.prepare(`SELECT k.*, c.name customer, o.name opportunity FROM contacts k LEFT JOIN customers c ON c.id=k.customer_id LEFT JOIN opportunities o ON o.id=k.opportunity_id ORDER BY COALESCE(c.name, o.name), k.name`).all<any>()).results;
  return c.json({ contacts: rows.map(r => ({ ...r, site_ids: JSON.parse(r.site_ids || '[]') })) });
});
accounts.post('/contacts', async c => {
  const t = need(c, 'customers.write');
  const b = await c.req.json<any>();
  if (!str(b.name)) throw new Error('A name is required.');
  if (!b.customer_id && !b.opportunity_id) throw new Error('Pick the customer or prospect.');
  if (b.customer_id && !(await t.db.prepare('SELECT 1 FROM customers WHERE id=?').bind(b.customer_id).first())) throw new Error('Unknown customer.');
  if (b.opportunity_id && !(await t.db.prepare('SELECT 1 FROM opportunities WHERE id=?').bind(b.opportunity_id).first())) throw new Error('Unknown prospect.');
  const id = nid('ct');
  await t.db.prepare('INSERT INTO contacts (id,customer_id,name,role,phone,email,opportunity_id,site_ids,notes,last_touch,created_at,sample) VALUES (?,?,?,?,?,?,?,?,?,?,?,0)')
    .bind(id, b.customer_id ?? '', str(b.name, 80), str(b.role, 80), str(b.phone, 30), str(b.email, 120).toLowerCase(), b.opportunity_id ?? null, JSON.stringify(Array.isArray(b.site_ids) ? b.site_ids.map((x: unknown) => str(x, 60)) : []), str(b.notes, 1000), '', nowIso()).run();
  if (b.customer_id) await logEvent(t.db, { kind: 'edit', actor: t.actor, title: `Contact added: ${str(b.name, 80)}${b.role ? ` (${str(b.role, 80)})` : ''}`, links: [['customer', b.customer_id]] });
  return c.json({ id });
});
accounts.patch('/contacts/:id', async c => {
  const t = need(c, 'customers.write');
  const cur = await t.db.prepare('SELECT * FROM contacts WHERE id=?').bind(c.req.param('id')).first<any>(); if (!cur) throw new Error('Contact not found');
  const b = await c.req.json<any>();
  const v = { name: 'name' in b ? str(b.name, 80) : cur.name, role: 'role' in b ? str(b.role, 80) : cur.role, phone: 'phone' in b ? str(b.phone, 30) : cur.phone, email: 'email' in b ? str(b.email, 120).toLowerCase() : cur.email, notes: 'notes' in b ? str(b.notes, 1000) : cur.notes, site_ids: Array.isArray(b.site_ids) ? JSON.stringify(b.site_ids.map((x: unknown) => str(x, 60))) : cur.site_ids };
  if (!v.name) throw new Error('A name is required.');
  await t.db.prepare('UPDATE contacts SET name=?, role=?, phone=?, email=?, notes=?, site_ids=? WHERE id=?').bind(v.name, v.role, v.phone, v.email, v.notes, v.site_ids, cur.id).run();
  return c.json({ ok: true });
});
accounts.delete('/contacts/:id', async c => {
  const t = need(c, 'customers.write');
  await t.db.prepare('DELETE FROM contacts WHERE id=?').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});

// ---------------- tasks ----------------
const TASK_SELECT = `SELECT k.*, c.name customer, o.name opportunity, ct.name contact, j.number job FROM tasks k LEFT JOIN customers c ON c.id=k.customer_id LEFT JOIN opportunities o ON o.id=k.opportunity_id LEFT JOIN contacts ct ON ct.id=k.contact_id LEFT JOIN jobs j ON j.id=k.job_id`;
export async function taskList(t: Tenant, userId: string, opts: { scope?: string; customer?: string; done?: boolean } = {}) {
  const where: string[] = [], args: unknown[] = [];
  if (!opts.done) where.push(`k.done_at=''`); else where.push(`k.done_at<>''`);
  if (opts.customer) { where.push('k.customer_id=?'); args.push(opts.customer); }
  if (opts.scope === 'mine') { where.push('(k.owner_user_id=? OR k.owner_user_id IS NULL)'); args.push(userId); }
  return (await t.db.prepare(`${TASK_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${opts.done ? 'k.done_at DESC' : 'k.due_date, k.created_at'} LIMIT 300`).bind(...args).all<any>()).results;
}
accounts.get('/tasks', async c => {
  const t = need(c, 'tasks'); const user = c.get('user') as User; const today = localToday(t.company.timezone);
  const scope = c.req.query('scope') === 'all' && can(t.role, 'tasks.all') ? 'all' : 'mine';
  const rows = await taskList(t, user.id, { scope, customer: c.req.query('customer') || undefined, done: c.req.query('done') === '1' });
  const users = (await c.env.DB.prepare(`SELECT u.id, u.name, m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=? AND m.role IN ('owner','office','sales','dispatcher')`).bind(t.company.id).all<any>()).results;
  const name = new Map(users.map((u: any) => [u.id, u.name]));
  return c.json({ today, scope, tasks: rows.map(r => ({ ...r, owner: r.owner_user_id ? name.get(r.owner_user_id) ?? '' : '', overdue: !r.done_at && r.due_date < today })), people: users, can_all: can(t.role, 'tasks.all') });
});
accounts.post('/tasks', async c => {
  const t = need(c, 'tasks'); const user = c.get('user') as User;
  const b = await c.req.json<any>();
  if (!str(b.title)) throw new Error('What needs doing?');
  const due = DAY.test(b.due_date ?? '') ? b.due_date : localToday(t.company.timezone);
  const id = nid('tk');
  await t.db.prepare(`INSERT INTO tasks (id,title,notes,due_date,owner_user_id,customer_id,opportunity_id,contact_id,job_id,message_id,source,done_at,done_by,reminded_at,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'','','',?,0,?)`)
    .bind(id, str(b.title, 200), str(b.notes, 2000), due, b.owner_user_id === null ? null : str(b.owner_user_id || user.id, 80), b.customer_id || null, b.opportunity_id || null, b.contact_id || null, b.job_id || null, b.message_id || null, ['manual', 'email', 'suggestion', 'service'].includes(b.source) ? b.source : 'manual', t.actor, nowIso()).run();
  if (b.customer_id) await logEvent(t.db, { kind: 'note', actor: t.actor, title: `Follow-up for ${due}: ${str(b.title, 200)}`, links: [['customer', b.customer_id]] });
  return c.json({ id });
});
accounts.patch('/tasks/:id', async c => {
  const t = need(c, 'tasks');
  const cur = await t.db.prepare('SELECT * FROM tasks WHERE id=?').bind(c.req.param('id')).first<any>(); if (!cur) throw new Error('Task not found');
  const b = await c.req.json<any>();
  const done = typeof b.done === 'boolean' ? (b.done ? (cur.done_at || nowIso()) : '') : cur.done_at;
  const due = DAY.test(b.due_date ?? '') ? b.due_date : cur.due_date;
  await t.db.prepare('UPDATE tasks SET title=?, notes=?, due_date=?, owner_user_id=?, done_at=?, done_by=?, reminded_at=? WHERE id=?')
    .bind('title' in b ? str(b.title, 200) || cur.title : cur.title, 'notes' in b ? str(b.notes, 2000) : cur.notes, due, 'owner_user_id' in b ? (b.owner_user_id || null) : cur.owner_user_id, done, done ? (cur.done_by || t.actor) : '', due !== cur.due_date ? '' : cur.reminded_at, cur.id).run();
  if (done && !cur.done_at && cur.customer_id) await logEvent(t.db, { kind: 'note', actor: t.actor, title: `Done: ${cur.title}`, links: [['customer', cur.customer_id]] });
  return c.json({ ok: true });
});
accounts.delete('/tasks/:id', async c => { const t = need(c, 'tasks'); await t.db.prepare('DELETE FROM tasks WHERE id=?').bind(c.req.param('id')).run(); return c.json({ ok: true }); });

/** Morning push for tasks due today (or overdue and never reminded). Runs from the 15-minute cron; once per task per due date. */
export async function remindTasks(env: Env) {
  const cos = (await env.DB.prepare('SELECT * FROM companies').all<any>()).results; let sent = 0;
  for (const co of cos) {
    const db = companyDb(env, co.db_binding); if (!db) continue;
    const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: co.timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    if (hour < 7 || hour > 19) continue;
    const today = localToday(co.timezone);
    const due = (await db.prepare(`SELECT k.*, c.name customer FROM tasks k LEFT JOIN customers c ON c.id=k.customer_id WHERE k.done_at='' AND k.due_date <= ? AND k.reminded_at=''`).bind(today).all<any>().catch(() => ({ results: [] as any[] }))).results;
    if (!due.length) continue;
    const members = (await env.DB.prepare(`SELECT user_id, role FROM memberships WHERE company_id=? AND role IN ('owner','office','sales')`).bind(co.id).all<any>()).results;
    const byUser = new Map<string, any[]>();
    for (const k of due) for (const u of k.owner_user_id ? [k.owner_user_id] : members.filter(m => m.role === 'sales' || m.role === 'office').map(m => m.user_id)) byUser.set(u, [...(byUser.get(u) ?? []), k]);
    for (const [uid, list] of byUser) { await pushToUser(env, uid, { title: list.length === 1 ? `Follow up: ${list[0].title}` : `${list.length} follow-ups due today`, body: list.slice(0, 3).map(k => `${k.customer ? k.customer + ': ' : ''}${k.title}`).join(' · ').slice(0, 160), url: '/tasks' }).catch(() => 0); sent++; }
    await db.batch(due.map(k => db.prepare('UPDATE tasks SET reminded_at=? WHERE id=?').bind(nowIso(), k.id)));
  }
  return sent;
}

// ---------------- email filed against the account ----------------
/** Every sorted email matched to a customer becomes an activity on that account (once), linked to the contact who
 *  sent it when their address is on file. Emails that need a reply also get a follow-up due today. */
export async function logInboxActivities(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  const msgs = (await db.prepare(`SELECT m.* FROM messages m WHERE m.customer_id IS NOT NULL AND m.sorted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales_activities a WHERE a.message_id=m.id) ORDER BY m.received_at LIMIT 300`).all<any>().catch(() => ({ results: [] as any[] }))).results;
  if (!msgs.length) return { logged: 0, tasks: 0 };
  const contacts = (await db.prepare(`SELECT id, customer_id, email, name FROM contacts WHERE email<>''`).all<any>()).results;
  const st: D1PreparedStatement[] = []; let tasks = 0;
  for (const m of msgs) {
    const k = contacts.find((x: any) => x.email.toLowerCase() === String(m.from_addr ?? '').toLowerCase());
    st.push(db.prepare(`INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by",sample,contact_id,message_id,auto) VALUES (?,NULL,?,'email',?,?,?,?,?,?,?,1)`)
      .bind(nid('sa'), m.customer_id, m.received_at.length === 16 ? m.received_at + ':00.000Z' : m.received_at, `${m.from_name || m.from_addr}: ${m.subject}${m.summary ? ` (${m.summary})` : ''}`.slice(0, 500), m.action ?? '', 'Inbox (filed automatically)', m.sample ?? 0, k?.id ?? null, m.id));
    if (k) st.push(db.prepare(`UPDATE contacts SET last_touch=? WHERE id=? AND last_touch < ?`).bind(m.received_at, k.id, m.received_at));
    if (m.needs_reply && m.state !== 'done' && ['request', 'quote', 'complaint', 'schedule'].includes(m.category)) {
      st.push(db.prepare(`INSERT INTO tasks (id,title,notes,due_date,owner_user_id,customer_id,opportunity_id,contact_id,job_id,message_id,source,done_at,done_by,reminded_at,created_by,sample,created_at) VALUES (?,?,?,?,NULL,?,NULL,?,?,?,'email','','','',?,?,?)`)
        .bind(nid('tk'), `Reply to ${m.from_name || m.from_addr}: ${m.subject}`.slice(0, 200), m.action ?? '', today, m.customer_id, k?.id ?? null, m.job_id ?? null, m.id, 'Inbox', m.sample ?? 0, nowIso()));
      tasks++;
    }
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return { logged: msgs.length, tasks };
}
accounts.post('/inbox-log', async c => { const t = need(c, 'crm'); return c.json(await logInboxActivities(t)); });

// ---------------- account health ----------------
export interface Health { customer_id: string; name: string; status: 'healthy' | 'watch' | 'at_risk' | 'new'; reasons: string[]; revenue90: number; revenuePrev90: number; trend: number | null; lastJob: string | null; nextJob: string | null; jobsNext30: number; disputes90: number; overdue: number; overdueOldestDays: number; avgDaysLate: number | null; safety90: number; lastTouch: string | null; openTasks: number; openDeals: number; serviceDue: { site_id: string; site: string; lsd: string; every: number; since: number }[] }

export async function healthAll(t: Tenant, only?: string): Promise<Health[]> {
  const db = t.db; const today = localToday(t.company.timezone); const d90 = addDays(today, -90), d180 = addDays(today, -180);
  const w = only ? ' AND customer_id=?' : '', a = only ? [only] : [];
  const [custs, rev, fc, jobs, disputes, open, paid, safety, touches, tasks, deals, siteJobs] = await Promise.all([
    db.prepare(`SELECT id, name, created_at FROM customers${only ? ' WHERE id=?' : ''} ORDER BY name`).bind(...a).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, SUM(CASE WHEN work_date > ? THEN subtotal ELSE 0 END) r90, SUM(CASE WHEN work_date <= ? THEN subtotal ELSE 0 END) p90 FROM field_tickets WHERE status<>'void' AND work_date > ? AND work_date <= ?${w} GROUP BY customer_id`).bind(d90, d90, d180, today, ...a).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, SUM(CASE WHEN work_date > ? THEN amount ELSE 0 END) r90, SUM(CASE WHEN work_date <= ? THEN amount ELSE 0 END) p90 FROM tickets WHERE dup_of IS NULL AND customer_id IS NOT NULL AND work_date > ? AND work_date <= ?${w} GROUP BY customer_id`).bind(d90, d90, d180, today, ...a).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT customer_id, MAX(CASE WHEN req_date <= ? THEN req_date END) last_job, MIN(CASE WHEN req_date > ? THEN req_date END) next_job, SUM(CASE WHEN req_date > ? AND req_date <= ? THEN 1 ELSE 0 END) next30 FROM jobs WHERE status<>'cancelled'${w} GROUP BY customer_id`).bind(today, today, today, addDays(today, 30), ...a).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, COUNT(*) n FROM field_tickets WHERE status='disputed' AND work_date > ?${w} GROUP BY customer_id`).bind(d90, ...a).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, due_date, total FROM invoices WHERE status='sent' AND due_date < ?${w}`).bind(today, ...a).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, due_date, paid_at FROM invoices WHERE status='paid' AND paid_at<>'' AND paid_at > ?${w}`).bind(addDays(today, -365), ...a).all<any>().then(r => r.results),
    db.prepare(`SELECT j.customer_id, COUNT(*) n FROM safety_forms f JOIN jobs j ON j.id=f.job_id WHERE f.kind IN ('near_miss','incident') AND f.form_date > ?${only ? ' AND j.customer_id=?' : ''} GROUP BY j.customer_id`).bind(d90, ...a).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT customer_id, MAX(at) last FROM sales_activities WHERE customer_id IS NOT NULL${w} GROUP BY customer_id`).bind(...a).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, COUNT(*) n FROM tasks WHERE done_at='' AND customer_id IS NOT NULL${w} GROUP BY customer_id`).bind(...a).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT customer_id, COUNT(*) n FROM opportunities WHERE stage NOT IN ('won','lost') AND customer_id IS NOT NULL${w} GROUP BY customer_id`).bind(...a).all<any>().then(r => r.results),
    db.prepare(`SELECT j.customer_id, j.site_id, s.name site, s.lsd, j.req_date FROM jobs j JOIN sites s ON s.id=j.site_id WHERE j.status<>'cancelled' AND j.req_date <= ? AND j.req_date > ?${only ? ' AND j.customer_id=?' : ''} ORDER BY j.req_date`).bind(addDays(today, 90), addDays(today, -365), ...a).all<any>().then(r => r.results),
  ]);
  const by = <T extends { customer_id: string }>(rows: T[]) => new Map(rows.map(r => [r.customer_id, r]));
  const R = by(rev), F = by(fc), J = by(jobs), D = by(disputes), S = by(safety), Tt = by(touches), K = by(tasks), O = by(deals);
  return custs.map((cu: any) => {
    const r90 = (Number(R.get(cu.id)?.r90) || 0) + (Number((F.get(cu.id) as any)?.r90) || 0), p90 = (Number(R.get(cu.id)?.p90) || 0) + (Number((F.get(cu.id) as any)?.p90) || 0);
    const j: any = J.get(cu.id) ?? {};
    const ov = open.filter((i: any) => i.customer_id === cu.id); const overdue = ov.reduce((n: number, i: any) => n + i.total, 0);
    const oldest = ov.reduce((m: number, i: any) => Math.max(m, daysBetween(i.due_date, today)), 0);
    const pd = paid.filter((p: any) => p.customer_id === cu.id); const avgLate = pd.length ? Math.round(pd.reduce((n: number, p: any) => n + Math.max(0, daysBetween(p.due_date, p.paid_at.slice(0, 10))), 0) / pd.length) : null;
    const lastTouch = (Tt.get(cu.id) as any)?.last ?? null;
    // Sites this customer has us back to on a rhythm: 3+ visits in a year, and it's past the usual gap.
    const bySite = new Map<string, any[]>(); for (const x of siteJobs.filter((x: any) => x.customer_id === cu.id)) bySite.set(x.site_id, [...(bySite.get(x.site_id) ?? []), x]);
    const serviceDue: Health['serviceDue'] = [];
    for (const [sid, list] of bySite) {
      if (list.some(x => x.req_date > today)) continue;   // already booked at that site
      const days = [...new Set(list.map(x => x.req_date))].sort(); if (days.length < 3) continue;
      const gaps = days.slice(1).map((d, i) => daysBetween(days[i], d)).filter(g => g > 3).sort((a, b) => a - b); if (gaps.length < 2) continue;
      const every = gaps[Math.floor(gaps.length / 2)], since = daysBetween(days[days.length - 1], today);
      // Only real rhythms: visits at least three weeks apart, now at least a week past the usual gap.
      if (every >= 21 && since >= every + 7 && since < every * 4) serviceDue.push({ site_id: sid, site: list[0].site, lsd: list[0].lsd, every, since });
    }
    serviceDue.sort((a, b) => b.since / b.every - a.since / a.every);
    const trend = p90 > 0 ? Math.round((r90 - p90) / p90 * 100) : null;
    const reasons: string[] = []; let risk = 0;
    if (trend != null && trend <= -30) { risk += 2; reasons.push(`Revenue down ${-trend}% on the 90 days before`); } else if (trend != null && trend <= -15) { risk++; reasons.push(`Revenue down ${-trend}%`); }
    const disp = Number(D.get(cu.id)?.n) || 0; if (disp >= 2) { risk += 2; reasons.push(`${disp} disputed tickets in 90 days`); } else if (disp === 1) { risk++; reasons.push('1 disputed ticket in 90 days'); }
    if (oldest > 60) { risk += 2; reasons.push(`$${r0(overdue).toLocaleString('en-CA')} overdue, oldest ${oldest} days late`); } else if (oldest > 30) { risk++; reasons.push(`$${r0(overdue).toLocaleString('en-CA')} overdue, oldest ${oldest} days late`); }
    const sinceTouch = lastTouch ? daysBetween(lastTouch.slice(0, 10), today) : null;
    if (r90 > 0 && (sinceTouch == null || sinceTouch > 30)) { risk++; reasons.push(sinceTouch == null ? 'No sales contact on record' : `No sales contact in ${sinceTouch} days`); }
    if (j.last_job && daysBetween(j.last_job, today) > 45 && !j.next_job) { risk++; reasons.push(`No work since ${j.last_job} and nothing booked`); }
    const saf = Number(S.get(cu.id)?.n) || 0; if (saf) reasons.push(`${saf} near miss${saf > 1 ? 'es or incidents' : ' or incident'} on their work in 90 days`);
    if (serviceDue.length) reasons.push(`${serviceDue.length} site${serviceDue.length > 1 ? 's' : ''} past their usual service interval`);
    if (trend != null && trend >= 15) reasons.unshift(`Revenue up ${trend}%`);
    const status: Health['status'] = !r90 && !p90 && !j.last_job ? 'new' : risk >= 3 ? 'at_risk' : risk >= 1 ? 'watch' : 'healthy';
    return { customer_id: cu.id, name: cu.name, status, reasons, revenue90: r0(r90), revenuePrev90: r0(p90), trend, lastJob: j.last_job ?? null, nextJob: j.next_job ?? null, jobsNext30: Number(j.next30) || 0, disputes90: disp, overdue: r0(overdue), overdueOldestDays: oldest, avgDaysLate: avgLate, safety90: saf, lastTouch, openTasks: Number((K.get(cu.id) as any)?.n) || 0, openDeals: Number(O.get(cu.id)?.n) || 0, serviceDue: serviceDue.slice(0, 5) };
  });
}
accounts.get('/health', async c => {
  const t = need(c, 'crm');
  const all = await healthAll(t);
  const rank = { at_risk: 0, watch: 1, healthy: 2, new: 3 };
  return c.json({ accounts: all.sort((a, b) => rank[a.status] - rank[b.status] || b.revenue90 - a.revenue90), method: 'Revenue: field tickets (and FieldCap imports) before GST, last 90 days against the 90 before. At risk: two or more of revenue down 30%, disputes, invoices over 60 days late, no sales contact in 30 days, no work booked since a recent job.' });
});
accounts.get('/health/:id', async c => {
  const t = need(c, 'crm');
  const [h] = await healthAll(t, c.req.param('id')); if (!h) throw Object.assign(new Error('Customer not found'), { status: 404 });
  const acts = (await t.db.prepare(`SELECT a.id, a.kind, a.at, a.summary, a.outcome, a."by", a.auto, a.message_id, ct.name contact FROM sales_activities a LEFT JOIN contacts ct ON ct.id=a.contact_id WHERE a.customer_id=? ORDER BY a.at DESC LIMIT 30`).bind(h.customer_id).all<any>()).results;
  return c.json({ health: h, activities: acts });
});

/** A cited next step for one account. Facts come from the records; the AI suggests; the person decides. */
accounts.post('/health/:id/next', async c => {
  const t = need(c, 'crm'); const db = t.db; const today = localToday(t.company.timezone);
  const [h] = await healthAll(t, c.req.param('id')); if (!h) throw new Error('Customer not found');
  const cu = await db.prepare('SELECT id, name, operator_key FROM customers WHERE id=?').bind(h.customer_id).first<any>();
  const [acts, contacts, market, tasks] = await Promise.all([
    db.prepare(`SELECT a.kind, a.at, a.summary FROM sales_activities a WHERE a.customer_id=? ORDER BY a.at DESC LIMIT 8`).bind(cu.id).all<any>().then(r => r.results),
    db.prepare(`SELECT id, name, role, last_touch FROM contacts WHERE customer_id=?`).bind(cu.id).all<any>().then(r => r.results),
    cu.operator_key ? db.prepare(`SELECT well_name, activity_at, contractor, rig FROM spuds WHERE UPPER(licensee)=? AND activity_at >= ? ORDER BY activity_at DESC LIMIT 6`).bind(cu.operator_key.toUpperCase(), addDays(today, -45)).all<any>().then(r => r.results).catch(() => [] as any[]) : Promise.resolve([] as any[]),
    db.prepare(`SELECT title, due_date FROM tasks WHERE customer_id=? AND done_at='' ORDER BY due_date LIMIT 5`).bind(cu.id).all<any>().then(r => r.results).catch(() => [] as any[]),
  ]);
  const sources: { ref: string; label: string; url: string }[] = [];
  const ref = (label: string, url: string) => { const r = `S${sources.length + 1}`; sources.push({ ref: r, label, url }); return r; };
  const facts = {
    today, customer: cu.name,
    health: { status: h.status, reasons: h.reasons, revenue_90_days_before_gst: h.revenue90, previous_90_days: h.revenuePrev90, last_job: h.lastJob, next_job: h.nextJob, overdue_incl_gst: h.overdue, ref: ref('Account health', `/customers/${cu.id}`) },
    sites_past_usual_service: h.serviceDue.map(s => ({ site: s.site, lsd: s.lsd, usually_every_days: s.every, days_since_last: s.since, ref: ref(`${s.site} job history`, `/customers/${cu.id}`) })),
    recent_activity: acts.map((a: any) => ({ kind: a.kind, at: a.at.slice(0, 10), summary: a.summary.slice(0, 200) })), activity_ref: ref('Sales activity', `/customers/${cu.id}`),
    contacts: contacts.map((k: any) => ({ id: k.id, name: k.name, role: k.role, last_touch: k.last_touch?.slice(0, 10) || null })),
    open_follow_ups: tasks,
    drilling_last_45_days: market.map((m: any) => ({ well: m.well_name, spudded: m.activity_at.slice(0, 10), rig: `${m.contractor ?? ''} ${m.rig ?? ''}`.trim() })), drilling_ref: market.length ? ref('AER spuds (ST49)', cu.operator_key ? `/operators/${encodeURIComponent(cu.operator_key)}` : '/sales') : null,
  };
  let out: any = null;
  try {
    const r = await claude(c.env, newMeter(), 'sr-haiku', {
      max_tokens: 800, thinking: { type: 'disabled' },
      system: `You suggest the single best next sales step for an account of ${t.company.name}, an Alberta oilfield services company (vac trucks, hydrovacs). Use ONLY the JSON facts. Return ONLY JSON: {"action": "<one imperative sentence, at most 25 words, naming the contact if one fits>", "why": "<one or two sentences with the facts behind it, each fact followed by its [S#] ref>", "contact_id": "<id from contacts or null>", "due_in_days": <0-14>}. Never invent people, numbers or wells. Never guess pronouns from names.`,
      messages: [{ role: 'user', content: JSON.stringify(facts) }],
    });
    const text = r.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('');
    out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch { /* fall through to the facts-only suggestion */ }
  if (!out?.action) {
    const s = h.serviceDue[0];
    out = s ? { action: `Offer to book the next service at ${s.site}.`, why: `${s.site} is usually serviced every ${s.every} days and it has been ${s.since} [${facts.sites_past_usual_service[0].ref}].`, contact_id: null, due_in_days: 1 }
      : { action: `Check in with ${cu.name}.`, why: `${h.reasons[0] ?? 'Keep the account warm'} [${facts.health.ref}].`, contact_id: null, due_in_days: 2 };
    out.ai = false;
  } else out.ai = true;
  const valid = new Set(sources.map(s => s.ref));
  out.why = String(out.why ?? '').replace(/\[(S\d+)\]/g, (m: string, k: string) => valid.has(k) ? m : '');
  if (out.contact_id && !contacts.some((k: any) => k.id === out.contact_id)) out.contact_id = null;
  return c.json({ ...out, due_date: addDays(today, Math.min(14, Math.max(0, Number.isFinite(Number(out.due_in_days)) ? Number(out.due_in_days) : 1))), sources });
});

// ---------------- demo ----------------
export async function seedSampleAccounts(t: Tenant, env: Env) {
  const db = t.db;
  if (((await db.prepare('SELECT COUNT(*) n FROM tasks WHERE sample=1').first<{ n: number }>().catch(() => null))?.n ?? 0) > 0) return;
  const today = localToday(t.company.timezone); const now = nowIso();
  const custs = (await db.prepare(`SELECT id, name FROM customers WHERE sample=1 ORDER BY name`).all<any>()).results;
  if (!custs.length) return;
  const sites = (await db.prepare('SELECT id, customer_id, name FROM sites').all<any>()).results;
  // More people per account, with the sites they look after.
  const PEOPLE: [string, string][] = [['Completions coordinator', 'completions'], ['Procurement lead', 'procurement'], ['Area superintendent', 'superintendent']];
  const NAMES = ['Priya Natarajan', 'Glen Sorensen', 'Amara Okonkwo', 'Luc Gagnon', 'Hannah Ostrowski', 'Rafael Mendes', 'Joanne Whitehorse', 'Owen MacLeod', 'Sunita Rao', 'Brett Kowalski', 'Mei Lin Zhou', 'Darnell Price', 'Ingrid Halvorsen', 'Tomas Novak', 'Cheryl Lafleur', 'Arjun Mehta'];
  const st: D1PreparedStatement[] = [];
  let n = 0;
  for (const cu of custs) {
    const dom = `${cu.name.split(' ')[0].toLowerCase()}.example`;
    for (const [role] of PEOPLE.slice(0, 2)) {
      const nm = NAMES[n % NAMES.length]; n++;
      const mySites = sites.filter((s: any) => s.customer_id === cu.id).slice(0, 2).map((s: any) => s.id);
      st.push(db.prepare('INSERT INTO contacts (id,customer_id,name,role,phone,email,opportunity_id,site_ids,notes,last_touch,created_at,sample) VALUES (?,?,?,?,?,?,NULL,?,?,?,?,1)')
        .bind(`ct-s${n}`, cu.id, nm, role, `780-555-${String(3100 + n * 17).padStart(4, '0')}`, `${nm.toLowerCase().replace(/[^a-z]+/g, '.')}@${dom}`, role.startsWith('Area') ? JSON.stringify(mySites) : '[]', '', '', now));
    }
  }
  await db.batch(st);
  await db.prepare(`UPDATE contacts SET created_at=? WHERE created_at=''`).bind(now).run();
  // Sales touches over the last months (so "last contact" means something), skipping one account to show the gap.
  const reps = (await env.DB.prepare(`SELECT u.id, u.name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=? AND m.role IN ('sales','owner') ORDER BY m.role DESC`).bind(t.company.id).all<any>()).results;
  const rep = reps[0], owner = reps.find((r: any) => r.id !== rep?.id) ?? rep;
  const acts: D1PreparedStatement[] = [];
  custs.forEach((cu: any, i: number) => {
    if (cu.name.startsWith('Magpie')) return;   // Magpie Lake: nobody has called in months
    for (let k = 0; k < 3; k++) {
      const d = addDays(today, -(4 + i * 3 + k * 19));
      acts.push(db.prepare(`INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by",sample,contact_id,message_id,auto) VALUES (?,NULL,?,?,?,?,?,?,1,?,NULL,0)`)
        .bind(`sa-s${i}-${k}`, cu.id, ['call', 'visit', 'meeting'][k % 3], d + 'T17:30:00.000Z', [`Called about next month's cleanouts at ${cu.name}`, `Site visit with the production foreman; walked the battery`, `Quarterly review: rates, safety record and upcoming work`][k % 3], ['Asked for a hydrovac quote', 'Happy with the crews', 'Wants weekly reports'][k % 3], rep?.name ?? 'Sales', `ct-s${i * 2 + 1}`));
    }
  });
  await db.batch(acts);
  // Follow-ups: one overdue, some today, some this week, for the rep and the owner.
  const tk = (title: string, due: string, cu: any, owner_id: string | null, src = 'manual', contact: string | null = null) => db.prepare(`INSERT INTO tasks (id,title,notes,due_date,owner_user_id,customer_id,opportunity_id,contact_id,job_id,message_id,source,done_at,done_by,reminded_at,created_by,sample,created_at) VALUES (?,?,?,?,?,?,NULL,?,NULL,NULL,?,'','','',?,1,?)`)
    .bind(nid('tk'), title, '', due, owner_id, cu?.id ?? null, contact, src, 'Sample data', now);
  const c = (i: number) => custs[i % custs.length];
  await db.batch([
    tk(`Send the hydrovac crossing quote`, addDays(today, -2), c(0), rep?.id ?? null, 'manual', 'ct-s1'),
    tk(`Call about the overdue invoices`, today, c(2), owner?.id ?? null),
    tk(`Confirm next month's cleanout schedule`, today, c(4), rep?.id ?? null, 'manual', 'ct-s9'),
    tk(`Drop off safety stats for the quarterly review`, addDays(today, 2), c(1), rep?.id ?? null),
    tk(`Ask about the new pad near their 10-09 battery`, addDays(today, 4), c(5), rep?.id ?? null),
    tk(`Introduce the pressure truck crew`, addDays(today, 6), c(6), null),
  ]);
  // A battery on a regular cleanout rhythm that is now past due (the "suggest booking?" story).
  const mag = custs.find((x: any) => x.name.startsWith('Magpie')) ?? custs[0];
  const svcSite = 's-svc-battery';
  const svc: D1PreparedStatement[] = [db.prepare(`INSERT INTO sites (id,customer_id,name,lsd,facility_id,lat,lon,access_notes) VALUES (?,?,?,?,'',53.98,-114.98,?)`).bind(svcSite, mag.id, 'Battery 06-11', '06-11-046-07W5', 'Gate code with the foreman')];
  for (let k = 0; k < 6; k++) {
    const d = addDays(today, -(52 + k * 45));
    svc.push(db.prepare(`INSERT INTO jobs (id,number,customer_id,site_id,title,scope,status,priority,req_date,req_start,hours,needs,crew_size,contact_id,po,notes,sample,created_by,created_at,updated_at) VALUES (?,?,?,?,?,'','invoiced','normal',?,'07:00',8,'[{"type":"vac","qty":1}]',1,NULL,'','',1,'Office',?,?)`)
      .bind(`j-svc-${k}`, `J-1990${k}`, mag.id, svcSite, 'Tank and sump cleanout, Battery 06-11', d, d + 'T14:00:00.000Z', d + 'T14:00:00.000Z'));
  }
  await db.batch(svc);
  await logInboxActivities(t);
}
export async function clearSampleAccounts(db: D1Database) {
  await db.batch([db.prepare(`DELETE FROM jobs WHERE id LIKE 'j-svc-%'`), db.prepare(`DELETE FROM sites WHERE id='s-svc-battery'`), db.prepare('DELETE FROM tasks WHERE sample=1'), db.prepare('DELETE FROM contacts WHERE sample=1'), db.prepare(`DELETE FROM sales_activities WHERE sample=1 AND (auto=1 OR id LIKE 'sa-s%')`)]);
}
void T; void DEFAULT_SETTINGS;
