// The owner's home screen: the business on one page (work, trucks, money, risk, compliance, sales)
// and a short AI morning brief written only from those numbers.
import { Hono } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { localToday } from './sample';
import { addDays, serviceState, hoursOnDay } from './rules';
import { claude, newMeter } from '../ai';
import { billingFacts } from './tickets';
import { safetyFacts } from './safety';
import { timeFacts } from './timesheets';
import { financeFacts } from './finance';
import { isGuest } from '../guest';
import { quoteFacts } from './quotes';
import { can } from './tenant';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const home = new Hono<Ctx>();

const WORKDAY = 10; // hours a truck can realistically bill in a day, for utilization

export async function homeNumbers(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  const wkEnd = addDays(today, 7), wkAgo = addDays(today, -7), d30 = addDays(today, -30), warn = addDays(today, t.settings.expiryWarnDays);
  const [units, types, bookings, jobs, certs, people, off, opps, tickets, events] = await Promise.all([
    db.prepare(`SELECT * FROM units WHERE status<>'retired'`).all<any>().then(r => r.results),
    db.prepare('SELECT code,label,powered FROM unit_types').all<any>().then(r => r.results),
    db.prepare(`SELECT b.*, j.customer_id, c.name customer FROM bookings b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.kind='job' AND b.start_at < ? AND b.end_at > ?`).bind(wkEnd + 'T00:00', wkAgo + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT j.*, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.req_date>=? AND j.req_date<? AND j.status<>'cancelled'`).bind(wkAgo, wkEnd).all<any>().then(r => r.results),
    db.prepare(`SELECT cr.name, cr.expires, p.name person, p.id person_id FROM certifications cr JOIN people p ON p.id=cr.person_id WHERE p.status='active' AND cr.expires IS NOT NULL AND cr.expires <= ?`).bind(warn).all<any>().then(r => r.results),
    db.prepare(`SELECT COUNT(*) n FROM people WHERE status='active'`).first<{ n: number }>(),
    db.prepare('SELECT t.*, p.name FROM time_off t JOIN people p ON p.id=t.person_id WHERE t.start_date<=? AND t.end_date>=?').bind(today, today).all<any>().then(r => r.results),
    db.prepare(`SELECT stage, value, next_date, closed_at FROM opportunities`).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT COALESCE(SUM(amount),0) total, COUNT(*) n FROM tickets WHERE work_date>=? AND dup_of IS NULL`).bind(d30).first<any>().catch(() => ({ total: 0, n: 0 })),
    db.prepare(`SELECT id, at, kind, title, actor FROM events ORDER BY id DESC LIMIT 12`).all<any>().then(r => r.results),
  ]);
  const [mail, spend] = await Promise.all([
    db.prepare(`SELECT id, subject, from_name, category, urgency, needs_reply, summary, action FROM messages WHERE state<>'done' ORDER BY received_at DESC LIMIT 100`).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT x.amount, x.flags, x.merchant, x.posted_at, p.name person FROM card_transactions x LEFT JOIN people p ON p.id=x.person_id WHERE x.posted_at >= ? AND x.review='open'`).bind(addDays(today, -30) + 'T00:00').all<any>().then(r => r.results).catch(() => [] as any[]),
  ]);
  const powered = new Set(types.filter(x => x.powered).map(x => x.code));
  const pUnits = units.filter(u => powered.has(u.type));
  const rate = new Map(units.map(u => [u.id, u.day_rate ?? 0]));

  // Trucks today
  const todayB = bookings.filter(b => b.start_at < addDays(today, 1) + 'T00:00' && b.end_at > today + 'T00:00');
  const down = pUnits.filter(u => u.status !== 'active' || serviceState(u, today).blocked);
  const busy = pUnits.filter(u => !down.includes(u) && todayB.some(b => b.unit_id === u.id));
  const idle = pUnits.filter(u => !down.includes(u) && !busy.includes(u));

  // Utilization and estimated revenue (day rate × booked hours / workday), past 7 days and next 7
  const span = (from: string, days: number) => Array.from({ length: days }, (_, i) => addDays(from, i));
  const sumHours = (days: string[], filter: (b: any) => boolean = () => true) => bookings.filter(filter).reduce((n, b) => n + days.reduce((m, d) => m + Math.min(WORKDAY + 4, hoursOnDay(b.start_at, b.end_at, d)), 0), 0);
  const est = (days: string[], filter: (b: any) => boolean = () => true) => Math.round(bookings.filter(filter).reduce((n, b) => n + days.reduce((m, d) => m + Math.min(1.2, hoursOnDay(b.start_at, b.end_at, d) / WORKDAY) * (rate.get(b.unit_id) ?? 0), 0), 0));
  const past = span(wkAgo, 7), next = span(today, 7);
  const cap = (days: number) => Math.max(1, pUnits.length * days * WORKDAY);
  const pBook = (b: any) => powered.has(units.find(u => u.id === b.unit_id)?.type);
  const byCustomer = new Map<string, { name: string; value: number; id: string }>();
  for (const b of bookings) {
    if (!b.customer_id) continue;
    const v = next.reduce((m, d) => m + Math.min(1.2, hoursOnDay(b.start_at, b.end_at, d) / WORKDAY) * (rate.get(b.unit_id) ?? 0), 0);
    if (!v) continue;
    const c = byCustomer.get(b.customer_id) ?? { name: b.customer, value: 0, id: b.customer_id }; c.value += v; byCustomer.set(b.customer_id, c);
  }
  const perUnit = pUnits.map(u => ({ id: u.id, unit_no: u.unit_no, hours: Math.round(sumHours(past, b => b.unit_id === u.id)) })).sort((a, b) => a.hours - b.hours);

  // Jobs at risk: today/tomorrow without all their units or an operator; customer requests not yet scheduled
  const tomorrow = addDays(today, 1);
  const unitType = new Map(units.map(u => [u.id, u.type]));
  const atRisk = jobs.filter(j => j.req_date >= today && j.req_date <= tomorrow && !['complete', 'ticketed', 'invoiced'].includes(j.status)).map(j => {
    const needs: { type: string; qty: number }[] = JSON.parse(j.needs || '[]');
    const mine = bookings.filter(b => b.job_id === j.id);
    const open = needs.reduce((n, x) => n + Math.max(0, x.qty - mine.filter(b => unitType.get(b.unit_id) === x.type).length), 0);
    return { id: j.id, number: j.number, customer: j.customer, title: j.title, req_date: j.req_date, req_start: j.req_start, priority: j.priority, open, requested_by_customer_online: /customer portal/i.test(j.notes ?? "") };
  }).filter(j => j.open > 0).sort((a, b) => (b.priority === 'urgent' ? 1 : 0) - (a.priority === 'urgent' ? 1 : 0) || a.req_date.localeCompare(b.req_date) || a.req_start.localeCompare(b.req_start));

  // Compliance
  const expired = certs.filter(c => c.expires < today), expiring = certs.filter(c => c.expires >= today);
  const cvip = units.filter(u => u.cvip_expiry && u.cvip_expiry <= warn).map(u => ({ id: u.id, unit_no: u.unit_no, date: u.cvip_expiry, expired: u.cvip_expiry < today }));
  const service = pUnits.map(u => ({ u, s: serviceState(u, addDays(today, 7)) })).filter(x => x.s.blocked || x.s.warn).map(x => ({ id: x.u.id, unit_no: x.u.unit_no, why: x.s.blocked ?? x.s.warn, now: !!serviceState(x.u, today).blocked }));

  const open = opps.filter(o => !['won', 'lost'].includes(o.stage));
  const month = today.slice(0, 8) + '01';
  return {
    today, company: t.company.name,
    trucks: { total: pUnits.length, busy: busy.length, idle: idle.map(u => ({ id: u.id, unit_no: u.unit_no })), down: down.map(u => ({ id: u.id, unit_no: u.unit_no, why: u.status !== 'active' ? (u.status_note || u.status.replace(/_/g, ' ')) : serviceState(u, today).blocked,
      // Jobs still booked on it today or tomorrow: each needs a replacement truck.
      needs: u.status === 'active' ? [] : bookings.filter(b => b.unit_id === u.id && b.end_at > today + 'T00:00' && b.start_at < addDays(today, 2) + 'T00:00').map(b => ({ job: jobs.find(j => j.id === b.job_id), date: b.start_at.slice(0, 10) })).filter(x => x.job && !['complete', 'ticketed', 'invoiced'].includes(x.job.status)).map(x => ({ number: x.job.number as string, date: x.date })) })) },
    utilization: { past7: Math.round(sumHours(past, pBook) / cap(7) * 100), next7: Math.round(sumHours(next, pBook) / cap(7) * 100), quietest: perUnit.slice(0, 3), busiest: perUnit.slice(-3).reverse() },
    revenue: { past7: est(past), next7: est(next), fieldcap30: tickets?.total ?? 0, fieldcapTickets: tickets?.n ?? 0, topCustomers: [...byCustomer.values()].sort((a, b) => b.value - a.value).slice(0, 5).map(c => ({ ...c, value: Math.round(c.value) })) },
    jobs: { thisWeek: jobs.filter(j => j.req_date >= today).length, done7: jobs.filter(j => j.req_date < today && ['complete', 'ticketed', 'invoiced'].includes(j.status)).length, notTicketed: jobs.filter(j => j.req_date < today && j.status === 'complete').length, today: jobs.filter(j => j.req_date === today).length },
    atRisk: atRisk.slice(0, 8),
    compliance: { expired: expired.map(c => ({ person: c.person, person_id: c.person_id, name: c.name, date: c.expires })), expiring: expiring.sort((a, b) => a.expires.localeCompare(b.expires)).slice(0, 6).map(c => ({ person: c.person, person_id: c.person_id, name: c.name, date: c.expires })), cvip, service },
    people: { active: people?.n ?? 0, off: off.map(o => ({ name: o.name, reason: o.reason })) },
    sales: { openValue: open.reduce((n, o) => n + (o.value ?? 0), 0), open: open.length, wonMonth: opps.filter(o => o.stage === 'won' && (o.closed_at ?? '') >= month).reduce((n, o) => n + (o.value ?? 0), 0), overdue: open.filter(o => o.next_date && o.next_date < today).length },
    recent: events,
    inbox: { open: mail.length, urgent: mail.filter(m => m.urgency === 'urgent').map(m => ({ id: m.id, subject: m.subject, from: m.from_name, action: m.action })), needsReply: mail.filter(m => m.needs_reply).length, requests: mail.filter(m => ['request', 'quote'].includes(m.category)).length },
    billing: await billingFacts(db, today).catch(() => null),
    safety: await safetyFacts(t).catch(() => null),
    time: await timeFacts(t).catch(() => null),
    finance: can(t.role, 'finance') ? await financeFacts(t).catch(() => null) : null,
    quotes: can(t.role, 'quotes') || can(t.role, 'jobs.write') ? await quoteFacts(t).catch(() => null) : null,
    reportsAwaiting: can(t.role, 'reports.approve') ? await db.prepare(`SELECT r.id, r.title, c.name customer FROM report_runs r LEFT JOIN customers c ON c.id=r.customer_id WHERE r.status='awaiting_approval' ORDER BY r.created_at DESC LIMIT 5`).all<any>().then(r => r.results).catch(() => []) : [],
    spend: { total30: Math.round(spend.reduce((n, x) => n + x.amount, 0)), flagged: spend.filter(x => x.flags && x.flags !== '[]').map(x => ({ person: x.person, merchant: x.merchant, amount: x.amount, when: x.posted_at, why: JSON.parse(x.flags).join('; ') })).slice(0, 6) },
  };
}

home.get('/', async c => {
  const t = need(c, 'home');
  const n = await homeNumbers(t);
  const brief = await t.db.prepare('SELECT text, created_at FROM briefs WHERE company_id=? AND day=? AND role=?').bind(t.company.id, n.today, t.role).first<any>().catch(() => null);
  return c.json({ ...n, brief });
});

/** He/she words the brief must not guess from a name. */
export const GENDERED = /\b(he|him|his|himself|she|her|hers|herself)\b/i;

home.post('/brief', async c => {
  const t = need(c, 'home');
  const n = await homeNumbers(t);
  // Demo guests get the day's brief written once; Refresh doesn't spend another AI call on it.
  if (isGuest(c.get('user'))) {
    const cached = await t.db.prepare('SELECT text, created_at FROM briefs WHERE company_id=? AND day=? AND role=?').bind(t.company.id, n.today, t.role).first<any>().catch(() => null);
    if (cached) return c.json(cached);
  }
  const meter = newMeter();
  const { recent, ...facts } = n;
  // The server runs in UTC; morning/afternoon and "today" are the company's local time.
  const tz = t.company.timezone || 'America/Edmonton';
  const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  const dateLine = new Intl.DateTimeFormat('en-CA', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date());
  let text = '';
  try {
    const system = `Today is ${dateLine}. You write the ${hour < 12 ? 'morning' : 'afternoon'} brief for the owner of ${t.company.name}, an Alberta oilfield services company (vac trucks, hydrovacs). Use ONLY the JSON facts; never invent names, numbers or events. Exactly 5 bullets of at most 35 words each, most important first: what needs a decision today (anyone overdue on a journey check-in comes first, then crews working with no hazard assessment, open incidents, jobs at risk, trucks down, expired tickets, finished work nobody ticketed, disputed field tickets), customer reports waiting for the owner's review, then money (revenue last 30 days, money owed and anything over 60 days late, trucks losing money, the next-30-day outlook with its range) and utilization, then sales. Name the specific trucks, people, jobs and customers. Dollar figures are estimates from day rates; say "about". No greeting, no preamble. Refer to people by name; never guess he/she from a name (use their name or "they"). Say "the last 30 days", never "last month".`;
    const ask = (messages: any[]) => claude(c.env, meter, 'sr-haiku', { max_tokens: 4000, thinking: { type: 'disabled' }, system, messages });
    const first: any[] = [{ role: 'user', content: JSON.stringify(facts) }];
    const r = await ask(first);
    text = r.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('').trim();
    if (!text) throw new Error(`empty reply (${r.stop_reason}; ${r.content.map((x: any) => x.type).join(',')})`);
    // The model sometimes still writes "his crew" about someone it only knows by name. One rewrite, then keep whichever has none.
    if (GENDERED.test(text)) {
      const r2 = await ask([...first, { role: 'assistant', content: text }, { role: 'user', content: 'Rewrite the same 5 bullets with no he, him, his, she, her or hers. Use the person\'s name or "they". Change nothing else.' }]).catch(() => null);
      const t2 = r2?.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('').trim();
      if (t2 && !GENDERED.test(t2)) text = t2;
    }
  } catch (e) { throw new Error(`The AI is busy right now (${(e as Error).message.slice(0, 60)}). The numbers on the page are complete.`); }
  const now = new Date().toISOString();
  await t.db.prepare('INSERT OR REPLACE INTO briefs (company_id,day,role,text,numbers,created_at) VALUES (?,?,?,?,?,?)').bind(t.company.id, n.today, t.role, text, JSON.stringify(facts).slice(0, 20000), now).run();
  return c.json({ text, created_at: now, cost: meter.usd });
});
