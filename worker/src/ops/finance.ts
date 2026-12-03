// The owner's numbers. Everything here is computed from records already in the app, and every figure can be
// opened down to the records under it:
//   revenue   = field tickets (pre-GST subtotal, not void) by work date + FieldCap tickets that the app doesn't already have
//   AR        = invoices sent and not paid, aged by days past due; DSO from open AR against the last 90 days of revenue
//   profit    = revenue − labour (timesheet hours × pay rate, plus the overtime premium; ticket crew hours where no timesheet)
//               − fuel (card fuel by truck, shared across that truck's tickets that day) − supplier costs (ex GST)
//               − ownership (each truck's daily cost, every calendar day)
//   forecast  = booked work at price-book rates, the recent run rate and last year's season, with a range and the drivers
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { localToday } from './sample';
import { paySettings, payCalc, periodOf } from './timesheets';
import { logEvent } from './timeline';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const finance = new Hono<Ctx>();

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400_000);
const r0 = (n: number) => Math.round(n);
const r2 = (n: number) => Math.round(n * 100) / 100;
const hrs = (a: string, b: string) => a && b ? Math.max(0, (Date.parse(b + ':00Z') - Date.parse(a + ':00Z')) / 3600_000) : 0;
const monthOf = (d: string) => d.slice(0, 7);
const WORKDAY = 10;
// Alberta spring breakup: road bans on most secondary roads, roughly mid-March to the end of May.
const BREAKUP = (d: string) => { const md = d.slice(5); return md >= '03-15' && md <= '05-31'; };

export function range(t: Tenant, q: { from?: string; to?: string; preset?: string }) {
  const today = localToday(t.company.timezone);
  const p = q.preset ?? '';
  if (p === 'month') return { from: today.slice(0, 8) + '01', to: today, label: 'This month' };
  if (p === 'last_month') { const end = addDays(today.slice(0, 8) + '01', -1); return { from: end.slice(0, 8) + '01', to: end, label: 'Last month' }; }
  if (p === 'ytd') return { from: today.slice(0, 5) + '01-01', to: today, label: 'Year to date' };
  if (p === '12m') return { from: addDays(today, -364), to: today, label: 'Last 12 months' };
  if (p === '90d') return { from: addDays(today, -89), to: today, label: 'Last 90 days' };
  if (DAY.test(q.from ?? '') && DAY.test(q.to ?? '') && q.from! <= q.to!) return { from: q.from!, to: q.to!, label: `${q.from} to ${q.to}` };
  return { from: addDays(today, -29), to: today, label: 'Last 30 days' };
}

// ---------------- revenue lines: one row per ticket, app and FieldCap ----------------
export interface RevLine { src: 'app' | 'fieldcap'; id: string; number: string; date: string; customer_id: string | null; customer: string; unit_id: string | null; unit_no: string; service: string; job_id: string | null; job: string; amount: number; status: string; hours: number; crew: any[]; start_at: string; end_at: string }
export async function revenueLines(db: D1Database, from: string, to: string): Promise<RevLine[]> {
  const [app, fc] = await Promise.all([
    db.prepare(`SELECT t.id, t.number, t.work_date, t.customer_id, c.name customer, t.unit_id, u.unit_no, COALESCE(ut.label, u.type, '') service, t.job_id, j.number job, t.subtotal, t.status, t.crew, t.start_at, t.end_at
      FROM field_tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN units u ON u.id=t.unit_id LEFT JOIN unit_types ut ON ut.code=u.type LEFT JOIN jobs j ON j.id=t.job_id
      WHERE t.status<>'void' AND t.work_date >= ? AND t.work_date <= ?`).bind(from, to).all<any>().then(r => r.results),
    db.prepare(`SELECT f.id, f.ticket_no, f.work_date, f.customer_id, COALESCE(c.name, f.customer) customer, f.unit_id, COALESCE(u.unit_no, f.unit_no) unit_no, COALESCE(ut.label, NULLIF(f.service,''), u.type, 'Other') service, f.amount, f.status, f.hours
      FROM tickets f LEFT JOIN customers c ON c.id=f.customer_id LEFT JOIN units u ON u.id=f.unit_id LEFT JOIN unit_types ut ON ut.code=u.type
      WHERE f.dup_of IS NULL AND f.work_date >= ? AND f.work_date <= ?`).bind(from, to).all<any>().then(r => r.results).catch(() => [] as any[]),
  ]);
  return [
    ...app.map((x: any): RevLine => { let crew: any[] = []; try { crew = JSON.parse(x.crew || '[]'); } catch { /* */ } return { src: 'app', id: x.id, number: x.number, date: x.work_date, customer_id: x.customer_id, customer: x.customer ?? 'Unknown customer', unit_id: x.unit_id, unit_no: x.unit_no ?? '', service: x.service || 'Other', job_id: x.job_id, job: x.job ?? '', amount: Number(x.subtotal) || 0, status: x.status, hours: hrs(x.start_at, x.end_at), crew, start_at: x.start_at, end_at: x.end_at }; }),
    ...fc.map((x: any): RevLine => ({ src: 'fieldcap', id: x.id, number: x.ticket_no || x.id, date: x.work_date, customer_id: x.customer_id, customer: x.customer || 'Unknown customer', unit_id: x.unit_id, unit_no: x.unit_no ?? '', service: x.service || 'Other', job_id: null, job: '', amount: Number(x.amount) || 0, status: x.status || 'FieldCap', hours: Number(x.hours) || 0, crew: [], start_at: '', end_at: '' })),
  ];
}

function group<T>(rows: T[], key: (r: T) => string, label: (r: T) => string, val: (r: T) => number) {
  const m = new Map<string, { key: string; label: string; amount: number; tickets: number }>();
  for (const r of rows) { const k = key(r) || '—'; const g = m.get(k) ?? { key: k, label: label(r) || '—', amount: 0, tickets: 0 }; g.amount += val(r); g.tickets++; m.set(k, g); }
  return [...m.values()].map(g => ({ ...g, amount: r0(g.amount) })).sort((a, b) => b.amount - a.amount);
}

// ---------------- summary: revenue, AR aging, DSO ----------------
export async function financeSummary(t: Tenant, q: { from?: string; to?: string; preset?: string }) {
  const db = t.db; const today = localToday(t.company.timezone); const R = range(t, q);
  const m12 = addDays(today.slice(0, 8) + '01', -1).slice(0, 8) + '01';   // first day, 11 months back
  const start12 = (() => { const [y, m] = today.split('-').map(Number); const d = new Date(Date.UTC(y, m - 12, 1)); return d.toISOString().slice(0, 10); })();
  const histFrom = start12 < R.from ? start12 : R.from;
  const lines = await revenueLines(db, addDays(histFrom, -90) < histFrom ? histFrom : histFrom, today > R.to ? today : R.to);
  void m12;
  const inR = lines.filter(l => l.date >= R.from && l.date <= R.to);
  const months: { month: string; app: number; fieldcap: number; total: number; tickets: number }[] = [];
  for (let i = 0; i < 12; i++) { const [y, m] = start12.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7); months.push({ month: d, app: 0, fieldcap: 0, total: 0, tickets: 0 }); }
  for (const l of lines) { const mo = months.find(x => x.month === monthOf(l.date)); if (!mo) continue; mo[l.src === 'app' ? 'app' : 'fieldcap'] += l.amount; mo.total += l.amount; mo.tickets++; }
  months.forEach(m => { m.app = r0(m.app); m.fieldcap = r0(m.fieldcap); m.total = r0(m.total); });

  // AR: sent and unpaid invoices, by days past due.
  const [open, paid, ready] = await Promise.all([
    db.prepare(`SELECT i.id, i.number, i.customer_id, c.name customer, i.issue_date, i.due_date, i.total FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='sent' ORDER BY i.due_date`).all<any>().then(r => r.results),
    db.prepare(`SELECT i.customer_id, c.name customer, i.issue_date, i.due_date, i.paid_at, i.total FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='paid' AND i.paid_at<>'' AND i.paid_at >= ?`).bind(addDays(today, -365)).all<any>().then(r => r.results),
    db.prepare(`SELECT t.id, t.number, t.customer_id, c.name customer, t.work_date, t.status, t.total FROM field_tickets t JOIN customers c ON c.id=t.customer_id WHERE t.status IN ('signed','approved') ORDER BY t.work_date`).all<any>().then(r => r.results),
  ]);
  const BUCKETS = [['current', 'Not yet due'], ['d30', '1–30 days late'], ['d60', '31–60 days late'], ['d90', '61–90 days late'], ['d90p', 'Over 90 days late']] as const;
  const bucketOf = (due: string) => { const late = daysBetween(due, today); return late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : late <= 90 ? 'd90' : 'd90p'; };
  const aging = BUCKETS.map(([k, label]) => { const inv = open.filter(i => bucketOf(i.due_date) === k); return { key: k, label, amount: r0(inv.reduce((n, i) => n + i.total, 0)), invoices: inv.length }; });
  const arTotal = open.reduce((n, i) => n + i.total, 0);
  const rev90 = lines.filter(l => l.date > addDays(today, -90) && l.date <= today).reduce((n, l) => n + l.amount, 0);
  // Invoice totals include GST; revenue is pre-GST. DSO compares like with like by taking GST back out of AR.
  const dso = rev90 > 0 ? Math.round((arTotal / 1.05) / (rev90 / 90)) : null;
  const pays = new Map<string, { customer: string; n: number; days: number; late: number }>();
  for (const p of paid) { const g = pays.get(p.customer_id) ?? { customer: p.customer, n: 0, days: 0, late: 0 }; g.n++; g.days += daysBetween(p.issue_date, p.paid_at.slice(0, 10)); g.late += daysBetween(p.due_date, p.paid_at.slice(0, 10)); pays.set(p.customer_id, g); }
  const byCustAr = new Map<string, any>();
  for (const i of open) { const g = byCustAr.get(i.customer_id) ?? { customer_id: i.customer_id, customer: i.customer, amount: 0, invoices: 0, oldest_due: i.due_date, ...Object.fromEntries(BUCKETS.map(([k]) => [k, 0])) }; g.amount += i.total; g.invoices++; g[bucketOf(i.due_date)] += i.total; if (i.due_date < g.oldest_due) g.oldest_due = i.due_date; byCustAr.set(i.customer_id, g); }
  const arCustomers = [...byCustAr.values()].map(g => { const p = pays.get(g.customer_id); return { ...Object.fromEntries(Object.entries(g).map(([k, v]) => [k, typeof v === 'number' && k !== 'invoices' ? r0(v as number) : v])), avg_days_to_pay: p ? Math.round(p.days / p.n) : null, avg_days_late: p ? Math.round(p.late / p.n) : null }; }).sort((a: any, b: any) => b.amount - a.amount);
  const overdue = open.filter(i => i.due_date < today).sort((a, b) => b.total - a.total).slice(0, 8).map(i => ({ id: i.id, number: i.number, customer: i.customer, customer_id: i.customer_id, total: r2(i.total), due_date: i.due_date, days_late: daysBetween(i.due_date, today) }));

  const total = inR.reduce((n, l) => n + l.amount, 0);
  const unapproved = inR.filter(l => l.src === 'app' && ['draft', 'submitted', 'disputed'].includes(l.status));
  const prevFrom = addDays(R.from, -(daysBetween(R.from, R.to) + 1)), prevTo = addDays(R.from, -1);
  const prevLines = await revenueLines(db, prevFrom, prevTo);
  return {
    today, range: R,
    method: 'Revenue is field tickets before GST by work date (void tickets left out), plus FieldCap tickets the app does not already have. AR is sent, unpaid invoices including GST, aged by days past the due date.',
    revenue: {
      total: r0(total), tickets: inR.length, previous: r0(prevLines.reduce((n, l) => n + l.amount, 0)), previous_range: { from: prevFrom, to: prevTo },
      from_fieldcap: r0(inR.filter(l => l.src === 'fieldcap').reduce((n, l) => n + l.amount, 0)),
      not_customer_approved: { tickets: unapproved.length, amount: r0(unapproved.reduce((n, l) => n + l.amount, 0)) },
      months,
      by_customer: group(inR, l => l.customer_id ?? l.customer, l => l.customer, l => l.amount),
      by_service: group(inR, l => l.service, l => l.service, l => l.amount),
      by_unit: group(inR.filter(l => l.unit_no), l => l.unit_id ?? l.unit_no, l => l.unit_no, l => l.amount),
    },
    ar: {
      total: r0(arTotal), invoices: open.length, aging, customers: arCustomers, overdue, dso,
      dso_note: 'Days of revenue sitting in unpaid invoices: open AR (GST taken out) ÷ average daily revenue over the last 90 days.',
      not_invoiced: { tickets: ready.length, amount: r0(ready.reduce((n, x) => n + x.total, 0)), approved: ready.filter(x => x.status === 'approved').length },
      paid_last_365: paid.length,
    },
  };
}

// ---------------- profit ----------------
interface Cost { labour: number; fuel: number; supplier: number; ownership: number }
const zero = (): Cost => ({ labour: 0, fuel: 0, supplier: 0, ownership: 0 });

export async function profitData(t: Tenant, from: string, to: string) {
  const db = t.db; const p = paySettings(t);
  const lines = await revenueLines(db, from, to);
  const app = lines.filter(l => l.src === 'app');
  const per0 = periodOf(p, from).start;
  const [units, sheets, tlines, rates, fuel, costs, jobs] = await Promise.all([
    db.prepare(`SELECT u.id, u.unit_no, u.type, u.daily_cost, u.status, COALESCE(ut.label,u.type) label, COALESCE(ut.powered,1) powered FROM units u LEFT JOIN unit_types ut ON ut.code=u.type WHERE u.status<>'retired'`).all<any>().then(r => r.results),
    db.prepare(`SELECT id, person_id, work_date, hours FROM timesheets WHERE work_date >= ? AND work_date <= ?`).bind(per0, to).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT l.id, l.timesheet_id, l.job_id, l.unit_id, l.hours, l.kind, s.person_id, s.work_date FROM timesheet_lines l JOIN timesheets s ON s.id=l.timesheet_id WHERE s.work_date >= ? AND s.work_date <= ?`).bind(from, to).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare('SELECT person_id, rate FROM pay_rates').all<any>().then(r => new Map(r.results.map((x: any) => [x.person_id, Number(x.rate) || 0]))).catch(() => new Map<string, number>()),
    db.prepare(`SELECT id, posted_at, unit_id, job_id, amount, litres, merchant FROM card_transactions WHERE category='fuel' AND posted_at >= ? AND posted_at < ?`).bind(from + 'T00:00', addDays(to, 1) + 'T00:00').all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT id, vendor, ref, cost_date, category, subtotal, unit_id, job_id, description FROM costs WHERE cost_date >= ? AND cost_date <= ?`).bind(from, to).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT j.id, j.number, j.title, j.customer_id, c.name customer FROM jobs j LEFT JOIN customers c ON c.id=j.customer_id WHERE j.id IN (SELECT job_id FROM field_tickets WHERE work_date >= ? AND work_date <= ?) OR j.id IN (SELECT job_id FROM costs WHERE cost_date >= ? AND cost_date <= ?)`).bind(from, to, from, to).all<any>().then(r => r.results),
  ]);
  const unit = new Map(units.map((u: any) => [u.id, u]));
  const jobMap = new Map(jobs.map((j: any) => [j.id, j]));

  // Overtime premium per hour, per person per week (Alberta: greater of daily or weekly overtime).
  const calcByWeek = new Map<string, number>();   // `${person}|${weekIndex}` → premium per paid hour
  {
    const byPW = new Map<string, any[]>();
    for (const s of sheets) { const w = Math.floor(daysBetween(per0, s.work_date) / 7); const k = `${s.person_id}|${w}`; byPW.set(k, [...(byPW.get(k) ?? []), s]); }
    for (const [k, list] of byPW) {
      const pid = k.split('|')[0]; const rate = rates.get(pid) ?? 0;
      const weekStart = addDays(per0, Number(k.split('|')[1]) * 7);
      const c = payCalc(p, list, weekStart).get(pid);
      const total = list.reduce((n, s) => n + (Number(s.hours) || 0), 0);
      if (c && total > 0) calcByWeek.set(k, ((c.ot + c.holiday) * rate * (p.otRate - 1)) / total);
    }
  }

  // Each cost lands on a ticket (for job and customer views) and on a truck (for the truck view).
  const tCost = new Map<string, Cost>(); const uCost = new Map<string, Cost>();
  const add = (m: Map<string, Cost>, k: string | null | undefined, kind: keyof Cost, v: number) => { if (!k || !v) return; const c = m.get(k) ?? zero(); c[kind] += v; m.set(k, c); };
  const unpriced = { hours: 0, people: new Set<string>() };
  const labourSrc = { timesheet: 0, ticket: 0 };
  const ticketsOn = (pred: (l: RevLine) => boolean) => app.filter(pred);

  // Labour from timesheets: a line with a job goes to that job's ticket(s) that day (by truck when known).
  const covered = new Set<string>();   // `${job}|${date}` with timesheet labour
  for (const l of tlines) {
    if (!['work', 'travel', 'standby'].includes(l.kind)) continue;
    const rate = rates.get(l.person_id);
    if (!rate) { unpriced.hours += Number(l.hours) || 0; unpriced.people.add(l.person_id); continue; }
    const w = Math.floor(daysBetween(per0, l.work_date) / 7);
    const cost = (Number(l.hours) || 0) * (rate + (calcByWeek.get(`${l.person_id}|${w}`) ?? 0));
    labourSrc.timesheet += cost;
    const tks = ticketsOn(x => x.job_id === l.job_id && x.date === l.work_date && (!l.unit_id || !x.unit_id || x.unit_id === l.unit_id));
    if (l.job_id) covered.add(`${l.job_id}|${l.work_date}`);
    const tot = tks.reduce((n, x) => n + x.amount, 0);
    for (const x of tks) add(tCost, x.id, 'labour', tot > 0 ? cost * x.amount / tot : cost / tks.length);
    add(uCost, l.unit_id ?? tks[0]?.unit_id, 'labour', cost);
  }
  // No timesheet for that job and day (older work, FieldCap era): the crew on the ticket × ticket hours × rate.
  for (const x of app) {
    if (x.job_id && covered.has(`${x.job_id}|${x.date}`)) continue;
    const h = x.hours || 0; if (!h || !x.crew.length) continue;
    let cost = 0;
    for (const c of x.crew) { const rate = rates.get(c.person_id); if (rate) cost += h * rate; else { unpriced.hours += h; if (c.person_id) unpriced.people.add(c.person_id); } }
    if (!cost) continue;
    labourSrc.ticket += cost;
    add(tCost, x.id, 'labour', cost); add(uCost, x.unit_id, 'labour', cost);
  }

  // Fuel on the card, by truck: a charge with a job goes to that job's ticket; otherwise shared across that truck's tickets that day.
  let fuelUnassigned = 0;
  for (const f of fuel) {
    const d = f.posted_at.slice(0, 10); const amt = (Number(f.amount) || 0) / 1.05;   // pre-GST, like revenue
    if (!f.unit_id) { fuelUnassigned += amt; continue; }
    add(uCost, f.unit_id, 'fuel', amt);
    const tks = ticketsOn(x => x.unit_id === f.unit_id && x.date === d && (!f.job_id || x.job_id === f.job_id));
    const tot = tks.reduce((n, x) => n + x.amount, 0);
    for (const x of tks) add(tCost, x.id, 'fuel', tot > 0 ? amt * x.amount / tot : amt / tks.length);
  }
  // Supplier costs (ex GST). A fuel bill that matches a card fuel charge (same truck, same day, within 3%) is the same purchase: counted once.
  const dupFuel: string[] = [];
  const jobOnly = new Map<string, Cost>();
  for (const c of costs) {
    const amt = Number(c.subtotal) || 0;
    if (c.category === 'fuel' && c.unit_id && fuel.some((f: any) => f.unit_id === c.unit_id && f.posted_at.slice(0, 10) === c.cost_date && Math.abs(f.amount - (amt * 1.05)) <= 0.03 * f.amount)) { dupFuel.push(c.id); continue; }
    const kind: keyof Cost = c.category === 'fuel' ? 'fuel' : 'supplier';
    add(uCost, c.unit_id, kind, amt);
    if (c.job_id) {
      const tks = ticketsOn(x => x.job_id === c.job_id);
      const tot = tks.reduce((n, x) => n + x.amount, 0);
      if (tks.length) for (const x of tks) add(tCost, x.id, kind, tot > 0 ? amt * x.amount / tot : amt / tks.length);
      else add(jobOnly, c.job_id, kind, amt);
    }
  }
  // Ownership: each truck's daily cost on every calendar day; for jobs, the truck's day is shared across its tickets that day.
  const days = daysBetween(from, to) + 1;
  const noDailyCost: string[] = [];
  for (const u of units) {
    if (!u.powered) continue;
    if (u.daily_cost == null) { noDailyCost.push(u.unit_no); continue; }
    add(uCost, u.id, 'ownership', u.daily_cost * days);
  }
  const byUnitDay = new Map<string, RevLine[]>();
  for (const x of app) if (x.unit_id) { const k = `${x.unit_id}|${x.date}`; byUnitDay.set(k, [...(byUnitDay.get(k) ?? []), x]); }
  for (const [k, tks] of byUnitDay) { const u: any = unit.get(k.split('|')[0]); if (!u?.daily_cost) continue; for (const x of tks) add(tCost, x.id, 'ownership', u.daily_cost / tks.length); }

  return { lines, app, units, unit, jobMap, tCost, uCost, jobOnly, fuelUnassigned, dupFuel, noDailyCost, unpriced, labourSrc, days, costs, fuel, tlines, rates };
}

const finish = (row: { revenue: number } & Cost & Record<string, any>) => {
  const cost = row.labour + row.fuel + row.supplier + row.ownership;
  const profit = row.revenue - cost;
  return { ...row, revenue: r0(row.revenue), labour: r0(row.labour), fuel: r0(row.fuel), supplier: r0(row.supplier), ownership: r0(row.ownership), cost: r0(cost), profit: r0(profit), margin: row.revenue > 0 ? Math.round(profit / row.revenue * 100) : null };
};

export async function profit(t: Tenant, by: 'job' | 'unit' | 'customer', from: string, to: string) {
  const d = await profitData(t, from, to);
  let rows: any[] = [];
  if (by === 'unit') {
    rows = d.units.filter((u: any) => u.powered).map((u: any) => {
      const tks = d.app.filter(x => x.unit_id === u.id), c = d.uCost.get(u.id) ?? zero();
      const fc = d.lines.filter(x => x.src === 'fieldcap' && x.unit_id === u.id);
      const worked = new Set(tks.map(x => x.date)).size;
      const notes: string[] = [];
      if (u.daily_cost == null) notes.push('No daily ownership cost set');
      if (worked < d.days * 0.3 && d.days >= 14) notes.push(`Worked ${worked} of ${d.days} days`);
      const rep = d.costs.filter((x: any) => x.unit_id === u.id && ['repairs', 'parts', 'tires'].includes(x.category)).reduce((n: number, x: any) => n + x.subtotal, 0);
      if (rep > 2000) notes.push(`$${r0(rep).toLocaleString('en-CA')} in repairs and parts`);
      return finish({ key: u.id, label: u.unit_no, sub: u.label, revenue: tks.reduce((n, x) => n + x.amount, 0) + fc.reduce((n, x) => n + x.amount, 0), ...c, tickets: tks.length + fc.length, days_worked: worked, hours: Math.round(tks.reduce((n, x) => n + x.hours, 0)), daily_cost: u.daily_cost, notes });
    });
  } else if (by === 'job') {
    const m = new Map<string, any>();
    for (const x of d.app) {
      const k = x.job_id ?? `t:${x.id}`; const j: any = x.job_id ? d.jobMap.get(x.job_id) : null;
      const g = m.get(k) ?? { key: k, label: x.job || x.number, sub: `${x.customer}${j?.title ? ' · ' + j.title : ''}`, customer: x.customer, revenue: 0, ...zero(), tickets: 0, units: new Set<string>(), first: x.date };
      const c = d.tCost.get(x.id) ?? zero();
      g.revenue += x.amount; g.labour += c.labour; g.fuel += c.fuel; g.supplier += c.supplier; g.ownership += c.ownership; g.tickets++; if (x.unit_no) g.units.add(x.unit_no); if (x.date < g.first) g.first = x.date;
      m.set(k, g);
    }
    for (const [jid, c] of d.jobOnly) { const j: any = d.jobMap.get(jid); const g = m.get(jid) ?? { key: jid, label: j?.number ?? jid, sub: `${j?.customer ?? ''} · cost with no ticket in range`, customer: j?.customer ?? '', revenue: 0, ...zero(), tickets: 0, units: new Set<string>(), first: from }; g.supplier += c.supplier; g.fuel += c.fuel; m.set(jid, g); }
    rows = [...m.values()].map(g => finish({ ...g, units: [...g.units].join(', '), notes: g.labour === 0 && g.revenue > 0 ? ['No labour recorded'] : [] }));
  } else {
    const m = new Map<string, any>();
    for (const x of d.lines) {
      const k = x.customer_id ?? x.customer; const g = m.get(k) ?? { key: k, label: x.customer, revenue: 0, ...zero(), tickets: 0, fieldcap: 0 };
      const c = x.src === 'app' ? d.tCost.get(x.id) ?? zero() : zero();
      g.revenue += x.amount; g.labour += c.labour; g.fuel += c.fuel; g.supplier += c.supplier; g.ownership += c.ownership; g.tickets++; if (x.src === 'fieldcap') g.fieldcap += x.amount;
      m.set(k, g);
    }
    rows = [...m.values()].map(g => finish({ ...g, notes: g.fieldcap > 0 ? [`$${r0(g.fieldcap).toLocaleString('en-CA')} of revenue from FieldCap (no costs attached)`] : [] }));
  }
  rows.sort((a, b) => a.profit - b.profit);
  const tot = rows.reduce((s, r) => ({ revenue: s.revenue + r.revenue, labour: s.labour + r.labour, fuel: s.fuel + r.fuel, supplier: s.supplier + r.supplier, ownership: s.ownership + r.ownership }), { revenue: 0, ...zero() });
  const notes: string[] = [];
  if (d.unpriced.hours) notes.push(`${Math.round(d.unpriced.hours)} labour hours have no pay rate (${d.unpriced.people.size} people) and are not costed.`);
  if (d.noDailyCost.length) notes.push(`No daily ownership cost set for ${d.noDailyCost.join(', ')}.`);
  if (d.fuelUnassigned > 1) notes.push(`$${r0(d.fuelUnassigned).toLocaleString('en-CA')} of card fuel is not matched to a truck and is left out.`);
  if (d.dupFuel.length) notes.push(`${d.dupFuel.length} supplier fuel bills matched card charges and were counted once.`);
  if (by !== 'unit') { const truckOnly = d.costs.filter((c: any) => !c.job_id && c.unit_id && c.category !== 'fuel').reduce((n: number, c: any) => n + c.subtotal, 0); if (truckOnly) notes.push(`$${r0(truckOnly).toLocaleString('en-CA')} of repairs and parts belong to trucks, not jobs: see profit by truck.`); }
  return {
    by, from, to, days: d.days, rows, totals: finish({ revenue: tot.revenue, ...tot }),
    labour_source: { timesheets: r0(d.labourSrc.timesheet), ticket_crew_hours: r0(d.labourSrc.ticket) },
    method: 'Revenue before GST. Labour: approved and draft timesheet hours × each person’s pay rate, plus the overtime premium (Alberta rule); where no timesheet exists, the crew on the field ticket × ticket hours. Fuel: card fuel charges by truck, before GST, shared across the truck’s tickets that day. Supplier costs before GST, by truck or job. Ownership: each truck’s daily cost × calendar days (for jobs, the truck’s day shared across its tickets).',
    notes,
  };
}

/** The records under one row of the profit table. */
export async function profitDetail(t: Tenant, by: string, key: string, from: string, to: string) {
  const d = await profitData(t, from, to);
  const pick = (x: RevLine) => by === 'unit' ? x.unit_id === key : by === 'job' ? (x.job_id ?? `t:${x.id}`) === key : (x.customer_id ?? x.customer) === key;
  const tks = d.lines.filter(pick);
  const ids = new Set(tks.map(x => x.id));
  const tickets = tks.map(x => { const c = d.tCost.get(x.id) ?? zero(); return { id: x.id, src: x.src, number: x.number, date: x.date, unit_no: x.unit_no, job: x.job, customer: x.customer, status: x.status, revenue: r2(x.amount), labour: r0(c.labour), fuel: r0(c.fuel), supplier: r0(c.supplier), ownership: r0(c.ownership) }; }).sort((a, b) => b.date.localeCompare(a.date));
  const jobIds = new Set(tks.map(x => x.job_id).filter(Boolean));
  const unitIds = by === 'unit' ? new Set([key]) : new Set(tks.map(x => x.unit_id).filter(Boolean));
  const costs = d.costs.filter((c: any) => by === 'unit' ? c.unit_id === key : c.job_id && jobIds.has(c.job_id)).map((c: any) => ({ id: c.id, date: c.cost_date, vendor: c.vendor, ref: c.ref, category: c.category, amount: r2(c.subtotal), counted: !d.dupFuel.includes(c.id), description: c.description }));
  const fuel = d.fuel.filter((f: any) => f.unit_id && unitIds.has(f.unit_id) && (by === 'unit' || tks.some(x => x.unit_id === f.unit_id && x.date === f.posted_at.slice(0, 10)))).map((f: any) => ({ id: f.id, when: f.posted_at, merchant: f.merchant, litres: f.litres, amount: r2(f.amount / 1.05) }));
  const labour = d.tlines.filter((l: any) => by === 'unit' ? l.unit_id === key : l.job_id && jobIds.has(l.job_id)).map((l: any) => ({ id: l.timesheet_id, date: l.work_date, person_id: l.person_id, kind: l.kind, hours: l.hours, rate: d.rates.get(l.person_id) ?? null }));
  void ids;
  return { by, key, from, to, tickets, costs, fuel: fuel.slice(0, 200), labour: labour.slice(0, 200), daily_cost: by === 'unit' ? (d.unit.get(key) as any)?.daily_cost ?? null : undefined };
}

// ---------------- forecast ----------------
export async function forecast(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  const hist = await revenueLines(db, addDays(today, -400), addDays(today, -1));
  const [bookings, prices, units, open, paid, ready, cust] = await Promise.all([
    db.prepare(`SELECT b.id, b.unit_id, b.start_at, b.end_at, j.id job_id, j.number, j.customer_id, c.name customer FROM bookings b JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id WHERE b.kind='job' AND b.end_at > ? AND b.start_at < ? AND j.status NOT IN ('cancelled')`).bind(today + 'T00:00', addDays(today, 91) + 'T00:00').all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, unit_type, rate, uom FROM price_items WHERE active=1 AND kind='equipment'`).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT u.id, u.unit_no, u.type, u.day_rate, u.status, COALESCE(ut.powered,1) powered FROM units u LEFT JOIN unit_types ut ON ut.code=u.type WHERE u.status<>'retired'`).all<any>().then(r => r.results),
    db.prepare(`SELECT i.id, i.number, i.customer_id, c.name customer, i.due_date, i.total FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='sent'`).all<any>().then(r => r.results),
    db.prepare(`SELECT customer_id, due_date, paid_at FROM invoices WHERE status='paid' AND paid_at<>''`).all<any>().then(r => r.results),
    db.prepare(`SELECT t.customer_id, t.total, t.work_date FROM field_tickets t WHERE t.status IN ('signed','approved')`).all<any>().then(r => r.results),
    db.prepare('SELECT id, name, terms_days FROM customers').all<any>().then(r => r.results),
  ]);
  const unit = new Map(units.map((u: any) => [u.id, u]));
  const rateFor = (u: any, customer: string) => { const h = prices.find((p: any) => p.customer_id === customer && p.unit_type === u.type && p.uom === 'hr') ?? prices.find((p: any) => !p.customer_id && p.unit_type === u.type && p.uom === 'hr'); return h ? { hourly: h.rate } : { hourly: (u.day_rate ?? 0) / WORKDAY }; };
  const dayHours = (s: string, e: string, d: string) => { const a = Math.max(Date.parse(s + ':00Z'), Date.parse(d + 'T00:00:00Z')), b = Math.min(Date.parse(e + ':00Z'), Date.parse(addDays(d, 1) + 'T00:00:00Z')); return Math.max(0, (b - a) / 3600_000); };

  // Booked work per future day.
  const booked: Record<string, number> = {}; const bookedHours: Record<string, number> = {};
  const byCust = new Map<string, { customer: string; amount: number; jobs: Set<string> }>();
  for (const b of bookings) {
    const u: any = unit.get(b.unit_id); if (!u?.powered) continue;
    const r = rateFor(u, b.customer_id);
    for (let i = 0; i < 90; i++) {
      const d = addDays(today, i); const h = Math.min(WORKDAY + 4, dayHours(b.start_at, b.end_at, d)); if (!h) continue;
      booked[d] = (booked[d] ?? 0) + h * r.hourly; bookedHours[d] = (bookedHours[d] ?? 0) + h;
      const g = byCust.get(b.customer_id) ?? { customer: b.customer, amount: 0, jobs: new Set<string>() }; g.amount += h * r.hourly; g.jobs.add(b.number); byCust.set(b.customer_id, g);
    }
  }
  // Run rate by weekday from the last 90 days, and a month-of-year season factor from the last 12 months.
  const last90 = hist.filter(l => l.date >= addDays(today, -90));
  const wd = [0, 0, 0, 0, 0, 0, 0]; const wdN = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 1; i <= 90; i++) { const d = addDays(today, -i); wdN[new Date(d + 'T12:00:00Z').getUTCDay()]++; }
  for (const l of last90) wd[new Date(l.date + 'T12:00:00Z').getUTCDay()] += l.amount;
  const wdRate = wd.map((v, i) => wdN[i] ? v / wdN[i] : 0);
  const runDaily = last90.reduce((n, l) => n + l.amount, 0) / 90;
  const byMonth = new Map<string, number>(); for (const l of hist.filter(l => l.date >= addDays(today, -365))) byMonth.set(l.date.slice(5, 7), (byMonth.get(l.date.slice(5, 7)) ?? 0) + l.amount);
  const monthsWithData = [...byMonth.values()].filter(v => v > 0).length;
  const avgMonth = monthsWithData ? [...byMonth.values()].reduce((a, b) => a + b, 0) / monthsWithData : 0;
  const recentMonths = new Set([0, 1, 2].map(k => addDays(today, -30 * k - 15).slice(5, 7)));
  const recentAvg = [...recentMonths].reduce((n, m) => n + (byMonth.get(m) ?? 0), 0) / Math.max(1, [...recentMonths].filter(m => byMonth.get(m)).length);
  const season = (d: string) => {
    if (monthsWithData >= 9 && recentAvg > 0) { const m = byMonth.get(d.slice(5, 7)); if (m) return Math.min(1.6, Math.max(0.3, m / recentAvg)); }
    return BREAKUP(d) ? 0.65 : 1;
  };
  // Weekly variability gives the range.
  const weeks: number[] = []; for (let w = 0; w < 13; w++) { const a = addDays(today, -7 * (w + 1)), b = addDays(today, -7 * w); weeks.push(hist.filter(l => l.date >= a && l.date < b).reduce((n, l) => n + l.amount, 0)); }
  const mean = weeks.reduce((a, b) => a + b, 0) / weeks.length; const sd = Math.sqrt(weeks.reduce((n, x) => n + (x - mean) ** 2, 0) / Math.max(1, weeks.length - 1));
  const cv = mean > 0 ? Math.min(0.6, sd / mean) : 0.35;

  const horizon = (n: number) => {
    let b = 0, base = 0, exp = 0, low = 0, high = 0, bh = 0;
    for (let i = 0; i < n; i++) {
      const d = addDays(today, i); const bk = booked[d] ?? 0; const bs = wdRate[new Date(d + 'T12:00:00Z').getUTCDay()] * season(d);
      b += bk; base += bs; bh += bookedHours[d] ?? 0;
      exp += Math.max(bk, bs);
    }
    const weeksN = Math.max(1, n / 7); const spread = 1.28 * cv / Math.sqrt(weeksN);   // about an 80% range
    const unbookedExp = Math.max(0, exp - b);
    low = b + unbookedExp * Math.max(0, 1 - spread * 2.5) * 0.85; high = b + unbookedExp * (1 + spread * 2.5) + b * 0.05;
    const powered = units.filter((u: any) => u.powered && u.status === 'active').length;
    return { days: n, booked: r0(b), baseline: r0(base), expected: r0(exp), low: r0(Math.min(low, exp)), high: r0(Math.max(high, exp)), booked_share: exp > 0 ? Math.round(b / exp * 100) : 0, utilization_booked: Math.round(bh / Math.max(1, powered * n * WORKDAY) * 100) };
  };
  const h30 = horizon(30), h90 = horizon(90);
  const weekly: { week: string; booked: number; expected: number; low: number; high: number }[] = [];
  for (let w = 0; w < 13; w++) {
    let b = 0, e = 0; for (let i = 0; i < 7; i++) { const d = addDays(today, w * 7 + i); const bk = booked[d] ?? 0; b += bk; e += Math.max(bk, wdRate[new Date(d + 'T12:00:00Z').getUTCDay()] * season(d)); }
    const s = 1.28 * cv; weekly.push({ week: addDays(today, w * 7), booked: r0(b), expected: r0(e), low: r0(b + Math.max(0, e - b) * Math.max(0, 1 - s * 1.5)), high: r0(e + Math.max(0, e - b) * s * 1.5) });
  }

  // Cash in: each open invoice expected on its due date plus that customer's usual lateness; approved tickets invoiced in ~7 days.
  const late = new Map<string, { n: number; d: number }>(); for (const p of paid) { const g = late.get(p.customer_id) ?? { n: 0, d: 0 }; g.n++; g.d += Math.max(0, daysBetween(p.due_date, p.paid_at.slice(0, 10))); late.set(p.customer_id, g); }
  const lateOf = (c: string) => { const g = late.get(c); return g?.n ? Math.round(g.d / g.n) : 0; };
  const terms = new Map(cust.map((c: any) => [c.id, c.terms_days ?? 30]));
  const cash = { d30: 0, d90: 0, later: 0, items: [] as any[] };
  for (const i of open) { const exp = addDays(i.due_date < today ? today : i.due_date, i.due_date < today ? Math.max(3, lateOf(i.customer_id) - daysBetween(i.due_date, today)) : lateOf(i.customer_id)); const k = daysBetween(today, exp); if (k <= 30) cash.d30 += i.total; else if (k <= 90) cash.d90 += i.total; else cash.later += i.total; cash.items.push({ id: i.id, number: i.number, customer: i.customer, total: r2(i.total), expected: exp, usual_days_late: lateOf(i.customer_id) }); }
  for (const x of ready) { const exp = addDays(today, 7 + (terms.get(x.customer_id) ?? 30) + lateOf(x.customer_id)); const k = daysBetween(today, exp); if (k <= 30) cash.d30 += x.total; else if (k <= 90) cash.d90 += x.total; else cash.later += x.total; }
  cash.items.sort((a, b) => a.expected.localeCompare(b.expected));

  // The three biggest drivers, in plain words.
  const drivers: { label: string; detail: string; weight: number }[] = [];
  const topC = [...byCust.values()].sort((a, b) => b.amount - a.amount);
  drivers.push({ label: 'Work already booked', detail: `$${r0(h30.booked).toLocaleString('en-CA')} booked on the board for the next 30 days (${h30.booked_share}% of the expected figure), ${topC.reduce((n, c) => n + c.jobs.size, 0)} jobs at price-book rates.`, weight: h30.booked });
  drivers.push({ label: 'Recent run rate', detail: `$${r0(runDaily * 7).toLocaleString('en-CA')} a week on average over the last 90 days fills the days not booked yet; weekly revenue has varied about ${Math.round(cv * 100)}%, which sets the range.`, weight: Math.max(0, h30.expected - h30.booked) });
  const breakDays = Array.from({ length: 90 }, (_, i) => addDays(today, i)).filter(BREAKUP).length;
  const s90 = Array.from({ length: 90 }, (_, i) => season(addDays(today, i))); const avgS = s90.reduce((a, b) => a + b, 0) / 90;
  if (breakDays > 0) drivers.push({ label: 'Spring breakup', detail: `${breakDays} of the next 90 days fall in road-ban season (mid-March to May)${monthsWithData >= 9 ? `; last year those months ran at ${Math.round(season(Array.from({ length: 90 }, (_, i) => addDays(today, i)).find(BREAKUP)!) * 100)}% of recent months` : '; assumed 65% of normal until there is a year of history'}.`, weight: Math.abs(1 - avgS) * h90.baseline + 1 });
  else drivers.push({ label: 'Season', detail: monthsWithData >= 9 ? `The next 90 days ran at ${Math.round(avgS * 100)}% of the last three months' pace last year.` : 'Less than 9 months of history: no seasonal adjustment yet.', weight: Math.abs(1 - avgS) * h90.baseline });
  if (topC[0] && h30.booked > 0) drivers.push({ label: 'Biggest customer', detail: `${topC[0].customer} is ${Math.round(topC[0].amount / Math.max(1, topC.reduce((n, c) => n + c.amount, 0)) * 100)}% of booked work (${[...topC[0].jobs].slice(0, 3).join(', ')}).`, weight: topC[0].amount * 0.5 });
  const slow = [...late.entries()].map(([cid, g]) => ({ cid, days: Math.round(g.d / g.n) })).sort((a, b) => b.days - a.days)[0];
  if (slow && slow.days >= 10) { const nm = cust.find((c: any) => c.id === slow.cid)?.name ?? slow.cid; drivers.push({ label: 'Slow payer', detail: `${nm} pays ${slow.days} days late on average, which pushes their cash out of the 30-day window.`, weight: open.filter(i => i.customer_id === slow.cid).reduce((n, i) => n + i.total, 0) }); }
  drivers.sort((a, b) => b.weight - a.weight);

  return {
    today, next30: h30, next90: h90, weekly,
    cash: { next30: r0(cash.d30), days31_90: r0(cash.d90), later: r0(cash.later), invoices: cash.items.slice(0, 15) },
    run_rate_weekly: r0(runDaily * 7), weekly_variability: Math.round(cv * 100), history_months: monthsWithData,
    drivers: drivers.slice(0, 3).map(({ weight, ...d }) => d),
    method: 'Each future day is the larger of the work booked on the board (at price-book rates) and the recent run rate for that weekday, adjusted by last year\'s month (or a 65% spring-breakup factor without a year of history). The range is about 80% likely, from how much weekly revenue has varied over the last 13 weeks. Revenue before GST; cash includes GST.',
  };
}

// ---------------- routes ----------------
const Q = (c: Context<Ctx>) => ({ from: c.req.query('from'), to: c.req.query('to'), preset: c.req.query('preset') });
finance.get('/summary', async c => c.json(await financeSummary(need(c, 'finance'), Q(c))));
finance.get('/profit', async c => {
  const t = need(c, 'finance'); const R = range(t, Q(c)); const by = (['job', 'unit', 'customer'].includes(c.req.query('by') ?? '') ? c.req.query('by') : 'unit') as 'job' | 'unit' | 'customer';
  return c.json({ ...(await profit(t, by, R.from, R.to)), range: R });
});
finance.get('/profit/:by/:key', async c => {
  const t = need(c, 'finance'); const R = range(t, Q(c));
  return c.json(await profitDetail(t, c.req.param('by'), decodeURIComponent(c.req.param('key')), R.from, R.to));
});
finance.get('/forecast', async c => c.json(await forecast(need(c, 'finance'))));
/** Owner sets what a truck costs per day to own. */
finance.get('/daily-costs', async c => {
  const t = need(c, 'finance');
  return c.json({ units: (await t.db.prepare(`SELECT u.id, u.unit_no, u.type, u.daily_cost, COALESCE(ut.label,u.type) label FROM units u LEFT JOIN unit_types ut ON ut.code=u.type WHERE u.status<>'retired' AND COALESCE(ut.powered,1)=1 ORDER BY u.unit_no`).all<any>()).results });
});
finance.put('/daily-costs/:id', async c => {
  const t = need(c, 'admin');
  const { daily_cost } = await c.req.json<{ daily_cost: number | null }>();
  const v = daily_cost == null || (daily_cost as any) === '' ? null : Number(daily_cost);
  if (v != null && (!Number.isFinite(v) || v < 0 || v > 20000)) throw new Error('Enter a daily cost between $0 and $20,000.');
  const u = await t.db.prepare('SELECT id, unit_no, daily_cost FROM units WHERE id=?').bind(c.req.param('id')).first<any>(); if (!u) throw new Error('Unit not found');
  await t.db.prepare('UPDATE units SET daily_cost=? WHERE id=?').bind(v, u.id).run();
  await logEvent(t.db, { kind: 'edit', actor: t.actor, title: `${u.unit_no} daily ownership cost ${v == null ? 'cleared' : `set to $${v}`}`, body: u.daily_cost != null ? `Was $${u.daily_cost}` : '', links: [['unit', u.id]] });
  return c.json({ ok: true });
});

/** Compact facts for Home and the reports: last 30 days, AR and the 30-day outlook. */
export async function financeFacts(t: Tenant) {
  const s = await financeSummary(t, {});
  const f = await forecast(t).catch(() => null);
  const pu = await profit(t, 'unit', s.range.from, s.range.to).catch(() => null);
  return {
    revenue30: s.revenue.total, revenuePrev30: s.revenue.previous, ar: s.ar.total, dso: s.ar.dso,
    over60: s.ar.aging.filter(a => ['d60', 'd90', 'd90p'].includes(a.key)).reduce((n, a) => n + a.amount, 0),
    overdue: s.ar.overdue.slice(0, 3), notInvoiced: s.ar.not_invoiced,
    profit30: pu ? { profit: pu.totals.profit, margin: pu.totals.margin, losing: pu.rows.filter((r: any) => r.profit < 0).slice(0, 3).map((r: any) => ({ id: r.key, unit_no: r.label, profit: r.profit, why: r.notes })) } : null,
    next30: f ? { expected: f.next30.expected, low: f.next30.low, high: f.next30.high, booked: f.next30.booked, cash: f.cash.next30 } : null,
  };
}
