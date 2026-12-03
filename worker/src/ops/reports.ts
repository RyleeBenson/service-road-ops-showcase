// Scheduled reports nobody has to write. Each person picks reports and when they arrive ("every weekday at 6").
// A 15-minute cron finds schedules that are due, gathers the facts from the records, has the AI write them up using
// only those facts with a [ref] on every figure, and delivers by email and push. Every [ref] links to its record.
// Customer reports wait in a review queue: an owner approves the first one per customer (then optionally auto-sends).
// Test accounts and reserved domains (.invalid, .example, .test) never get real email: the report lands in the
// in-app outbox (Reports → Sent), which is how local and demo sends are checked.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, can, DEFAULT_SETTINGS, type Tenant, type Role } from './tenant';
import { localToday } from './sample';
import { claude, newMeter } from '../ai';
import { sendEmail, shell, esc } from '../email';
import { pushToUser } from '../push';
import { logEvent } from './timeline';
import { addDays, daysBetween, financeSummary, forecast, profit } from './finance';
import { paySettings, periodOf, payCalc } from './timesheets';
import { utcToLocal } from './safety';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const reports = new Hono<Ctx>();
const nowIso = () => new Date().toISOString();
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const r0 = (n: number) => Math.round(n);
const $ = (n: number) => `$${r0(n).toLocaleString('en-CA')}`;

export const TYPES: Record<string, { label: string; blurb: string; perm: string; cadence: string; at: string; dow?: number }> = {
  daily_ops: { label: 'Daily operations', blurb: 'Yesterday: jobs done, tickets written, trucks down, safety, unbilled work.', perm: 'reports', cadence: 'weekdays', at: '06:00' },
  weekly_owner: { label: 'Weekly owner report', blurb: 'The week: revenue, profit by truck, who owes us, the next 30 days, safety and payroll.', perm: 'finance', cadence: 'weekly', at: '07:00', dow: 1 },
  weekly_customer: { label: 'Weekly customer report', blurb: 'To a customer: jobs done for them, hours, tickets to approve, safety on their sites, what is booked next. An owner approves the first one.', perm: 'reports.customer', cadence: 'weekly', at: '08:00', dow: 1 },
  payroll_period: { label: 'Pay period summary', blurb: 'The pay period that just closed: hours, overtime, LOA, gross estimate, days not approved.', perm: 'payroll', cadence: 'period_end', at: '07:00' },
};

// ---------------- time ----------------
/** Local wall time in a timezone → UTC ISO. */
export function localToUtc(date: string, hhmm: string, tz: string) {
  const guess = Date.parse(`${date}T${hhmm}:00Z`);
  const off = (ms: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map(x => [x.type, x.value])); return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - ms; };
  let ms = guess - off(guess); ms = guess - off(ms);
  return new Date(ms).toISOString();
}
export function nextRun(s: { cadence: string; dow: number; at_time: string }, tz: string, after: Date, t?: Tenant) {
  const today = localToday(tz);
  for (let i = 0; i < 40; i++) {
    const d = addDays(today, i); const wd = new Date(d + 'T12:00:00Z').getUTCDay();
    let ok = s.cadence === 'daily' || (s.cadence === 'weekdays' && wd >= 1 && wd <= 5) || (s.cadence === 'weekly' && wd === s.dow);
    if (s.cadence === 'period_end' && t) { const p = paySettings(t); ok = periodOf(p, addDays(d, -1)).end === addDays(d, -1); }
    if (!ok) continue;
    const at = localToUtc(d, s.at_time, tz);
    if (Date.parse(at) > after.getTime()) return at;
  }
  return localToUtc(addDays(today, 7), s.at_time, tz);
}

// ---------------- facts ----------------
interface Src { ref: string; label: string; url: string }
interface Facts { title: string; from: string; to: string; facts: any; sources: Src[]; fallback: string[] }
function refs() {
  const list: Src[] = []; const seen = new Map<string, string>();
  return { list, ref(label: string, url: string) { const k = url + '|' + label; if (seen.has(k)) return seen.get(k)!; const r = `S${list.length + 1}`; list.push({ ref: r, label, url }); seen.set(k, r); return r; } };
}

async function dailyOps(t: Tenant): Promise<Facts> {
  const db = t.db; const today = localToday(t.company.timezone); const y = addDays(today, -1); const R = refs();
  const [jobs, tks, down, safety, unbilled, booked] = await Promise.all([
    db.prepare(`SELECT j.id, j.number, j.title, j.status, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.req_date=? AND j.status<>'cancelled' ORDER BY j.number`).bind(y).all<any>().then(r => r.results),
    db.prepare(`SELECT t.id, t.number, t.subtotal, t.status, c.name customer, u.unit_no FROM field_tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN units u ON u.id=t.unit_id WHERE t.work_date=? AND t.status<>'void'`).bind(y).all<any>().then(r => r.results),
    db.prepare(`SELECT id, unit_no, status, status_note FROM units WHERE status IN ('in_shop','out_of_service')`).all<any>().then(r => r.results),
    db.prepare(`SELECT id, number, kind, title, status FROM safety_forms WHERE kind IN ('near_miss','incident') AND form_date=?`).bind(y).all<any>().then(r => r.results).catch(() => [] as any[]),
    db.prepare(`SELECT COUNT(*) n FROM bookings b JOIN jobs j ON j.id=b.job_id WHERE b.kind='job' AND SUBSTR(b.start_at,1,10)=? AND NOT EXISTS (SELECT 1 FROM field_tickets t WHERE t.booking_id=b.id AND t.status<>'void')`).bind(y).first<any>(),
    db.prepare(`SELECT COUNT(DISTINCT b.unit_id) n, COUNT(DISTINCT b.job_id) jobs FROM bookings b WHERE b.kind='job' AND b.start_at < ? AND b.end_at > ?`).bind(addDays(today, 1) + 'T00:00', today + 'T00:00').first<any>(),
  ]);
  const done = jobs.filter(j => ['complete', 'ticketed', 'invoiced'].includes(j.status));
  const facts = {
    day: y,
    jobs_scheduled: { n: jobs.length, ref: R.ref(`Jobs on ${y}`, `/jobs?from=${y}&to=${y}`) },
    jobs_done: done.map(j => ({ job: j.number, customer: j.customer, title: j.title, ref: R.ref(`${j.number} ${j.customer}`, `/jobs/${j.id}`) })),
    jobs_not_finished: jobs.filter(j => !done.includes(j)).map(j => ({ job: j.number, customer: j.customer, status: j.status, ref: R.ref(`${j.number} ${j.customer}`, `/jobs/${j.id}`) })),
    tickets: { n: tks.length, ticketed_before_gst: r0(tks.reduce((n, x) => n + x.subtotal, 0)), waiting_on_customer: tks.filter(x => x.status === 'submitted').length, disputed: tks.filter(x => x.status === 'disputed').map(x => ({ ticket: x.number, customer: x.customer, ref: R.ref(`Ticket ${x.number}`, `/tickets/${x.id}`) })), ref: R.ref(`Field tickets ${y}`, '/tickets') },
    finished_work_with_no_ticket: { n: Number(unbilled?.n) || 0, ref: R.ref('Unbilled work', '/tickets') },
    trucks_down: down.map(u => ({ unit: u.unit_no, why: u.status_note || u.status.replace(/_/g, ' '), ref: R.ref(u.unit_no, `/fleet/${u.id}`) })),
    safety_reports: safety.map(s => ({ number: s.number, kind: s.kind === 'incident' ? 'incident' : 'near miss', title: s.title, status: s.status, ref: R.ref(`${s.number}`, `/safety/${s.id}`) })),
    today: { trucks_booked: Number(booked?.n) || 0, jobs: Number(booked?.jobs) || 0, ref: R.ref(`Board ${today}`, `/board?d=${today}`) },
  };
  const fb = [
    `${done.length} of ${jobs.length} jobs finished on ${y} [${facts.jobs_scheduled.ref}].`,
    `${tks.length} field tickets written, ${$(facts.tickets.ticketed_before_gst)} before GST [${facts.tickets.ref}]${facts.tickets.disputed.length ? `; ${facts.tickets.disputed.length} disputed` : ''}.`,
    facts.finished_work_with_no_ticket.n ? `${facts.finished_work_with_no_ticket.n} trucks worked with no field ticket yet [${facts.finished_work_with_no_ticket.ref}].` : 'Every truck that worked has a ticket.',
    down.length ? `Down: ${facts.trucks_down.map(u => `${u.unit} (${u.why}) [${u.ref}]`).join(', ')}.` : 'No trucks down.',
    safety.length ? `Safety: ${facts.safety_reports.map(s => `${s.kind} ${s.number} [${s.ref}]`).join(', ')}.` : 'No incidents or near misses reported.',
    `Today: ${facts.today.trucks_booked} trucks on ${facts.today.jobs} jobs [${facts.today.ref}].`,
  ];
  return { title: `Yesterday at ${t.company.name}`, from: y, to: y, facts, sources: R.list, fallback: fb };
}

async function weeklyOwner(t: Tenant): Promise<Facts> {
  const today = localToday(t.company.timezone); const from = addDays(today, -7), to = addDays(today, -1); const R = refs();
  const [s, f, pu] = await Promise.all([financeSummary(t, { from, to }), forecast(t), profit(t, 'unit', from, to)]);
  const sf = await t.db.prepare(`SELECT kind, COUNT(*) n FROM safety_forms WHERE form_date >= ? AND form_date <= ? GROUP BY kind`).bind(from, to).all<any>().then(r => r.results).catch(() => [] as any[]);
  const fin = `/finance?from=${from}&to=${to}`;
  const facts = {
    week: { from, to },
    revenue_before_gst: { amount: s.revenue.total, previous_week: s.revenue.previous, tickets: s.revenue.tickets, ref: R.ref(`Revenue ${from} to ${to}`, fin) },
    top_customers: s.revenue.by_customer.slice(0, 3).map(c => ({ customer: c.label, amount: c.amount, ref: R.ref(`${c.label} revenue`, fin) })),
    profit_by_truck: { total: pu.totals.profit, margin_pct: pu.totals.margin, ref: R.ref('Profit by truck', `/finance/profit?by=unit&from=${from}&to=${to}`),
      lowest: pu.rows.slice(0, 3).map((r: any) => ({ unit: r.label, profit: r.profit, revenue: r.revenue, why: r.notes, ref: R.ref(`${r.label} profit`, `/finance/profit?by=unit&from=${from}&to=${to}&open=${encodeURIComponent(r.key)}`) })),
      highest: pu.rows.slice(-2).reverse().map((r: any) => ({ unit: r.label, profit: r.profit, ref: R.ref(`${r.label} profit`, `/finance/profit?by=unit&from=${from}&to=${to}&open=${encodeURIComponent(r.key)}`) })) },
    owed_to_us: { ar_incl_gst: s.ar.total, dso_days: s.ar.dso, over_60_days_late: s.ar.aging.filter(a => ['d60', 'd90', 'd90p'].includes(a.key)).reduce((n, a) => n + a.amount, 0), approved_not_invoiced: s.ar.not_invoiced.amount, ref: R.ref('Accounts receivable', '/finance?tab=ar'),
      biggest_overdue: s.ar.overdue.slice(0, 3).map(i => ({ invoice: i.number, customer: i.customer, total: i.total, days_late: i.days_late, ref: R.ref(`Invoice ${i.number}`, `/invoices/${i.id}`) })) },
    next_30_days: { expected: f.next30.expected, low: f.next30.low, high: f.next30.high, booked: f.next30.booked, cash_expected: f.cash.next30, drivers: f.drivers.map(d => d.detail), ref: R.ref('Forecast', '/finance?tab=forecast') },
    safety: { forms: Object.fromEntries(sf.map((x: any) => [x.kind, Number(x.n)])), ref: R.ref('Safety', '/safety') },
  };
  const fb = [
    `Revenue ${$(facts.revenue_before_gst.amount)} before GST from ${facts.revenue_before_gst.tickets} tickets, against ${$(facts.revenue_before_gst.previous_week)} the week before [${facts.revenue_before_gst.ref}].`,
    `Profit across the trucks ${$(facts.profit_by_truck.total)}${facts.profit_by_truck.margin_pct != null ? ` (${facts.profit_by_truck.margin_pct}%)` : ''}; lowest ${facts.profit_by_truck.lowest.map(r => `${r.unit} ${$(r.profit)} [${r.ref}]`).join(', ')}.`,
    `Owed to us ${$(facts.owed_to_us.ar_incl_gst)} incl. GST, ${facts.owed_to_us.dso_days ?? '–'} days of revenue; ${$(facts.owed_to_us.over_60_days_late)} more than 60 days late [${facts.owed_to_us.ref}].`,
    `Next 30 days: about ${$(facts.next_30_days.expected)} (likely ${$(facts.next_30_days.low)} to ${$(facts.next_30_days.high)}), ${$(facts.next_30_days.booked)} already booked [${facts.next_30_days.ref}].`,
  ];
  return { title: `${t.company.name}: week of ${from}`, from, to, facts, sources: R.list, fallback: fb };
}

async function weeklyCustomer(t: Tenant, customerId: string, appUrl: string): Promise<Facts> {
  const db = t.db; const today = localToday(t.company.timezone); const from = addDays(today, -7), to = addDays(today, -1); const R = refs();
  const cu = await db.prepare('SELECT id, name FROM customers WHERE id=?').bind(customerId).first<any>();
  if (!cu) throw new Error('Customer not found');
  const [jobs, tks, next, safety] = await Promise.all([
    db.prepare(`SELECT j.id, j.number, j.title, j.req_date, j.status, s.name site, s.lsd FROM jobs j LEFT JOIN sites s ON s.id=j.site_id WHERE j.customer_id=? AND j.req_date >= ? AND j.req_date <= ? AND j.status<>'cancelled' ORDER BY j.req_date`).bind(customerId, from, to).all<any>().then(r => r.results),
    db.prepare(`SELECT t.id, t.number, t.work_date, t.status, t.total, t.start_at, t.end_at, t.approval_token, t.po, u.unit_no FROM field_tickets t LEFT JOIN units u ON u.id=t.unit_id WHERE t.customer_id=? AND t.work_date >= ? AND t.work_date <= ? AND t.status NOT IN ('void','draft') ORDER BY t.work_date`).bind(customerId, from, to).all<any>().then(r => r.results),
    db.prepare(`SELECT j.id, j.number, j.title, j.req_date, j.req_start, s.lsd FROM jobs j LEFT JOIN sites s ON s.id=j.site_id WHERE j.customer_id=? AND j.req_date >= ? AND j.req_date <= ? AND j.status NOT IN ('cancelled') ORDER BY j.req_date LIMIT 10`).bind(customerId, today, addDays(today, 14)).all<any>().then(r => r.results),
    db.prepare(`SELECT f.id, f.number, f.kind, f.title, f.form_date FROM safety_forms f LEFT JOIN jobs j ON j.id=f.job_id WHERE j.customer_id=? AND f.kind IN ('near_miss','incident') AND f.form_date >= ? AND f.form_date <= ?`).bind(customerId, from, to).all<any>().then(r => r.results).catch(() => [] as any[]),
  ]);
  const hrs = (a: string, b: string) => a && b ? Math.max(0, (Date.parse(b + ':00Z') - Date.parse(a + ':00Z')) / 3600_000) : 0;
  // Links in a customer report go to the customer portal, or to the ticket approval page.
  const portal = (p = '') => `${appUrl}/portal${p}`;
  const facts = {
    customer: cu.name, week: { from, to },
    jobs_done: jobs.map(j => ({ job: j.number, title: j.title, date: j.req_date, site: j.site, lsd: j.lsd, ref: R.ref(`${j.number} ${j.title}`, portal()) })),
    field_tickets: tks.map(x => ({ ticket: x.number, date: x.work_date, unit: x.unit_no, hours: Math.round(hrs(x.start_at, x.end_at) * 4) / 4, total_incl_gst: x.total, po: x.po, status: ({ submitted: 'waiting for your approval', signed: 'approved by you', approved: 'approved', invoiced: 'invoiced', disputed: 'disputed' } as any)[x.status] ?? x.status, ref: R.ref(`Ticket ${x.number}`, x.status === 'submitted' && x.approval_token ? `${appUrl}/approve/${encodeURIComponent(x.approval_token)}` : portal()) })),
    totals: { tickets: tks.length, hours: Math.round(tks.reduce((n, x) => n + hrs(x.start_at, x.end_at), 0) * 4) / 4, amount_incl_gst: Math.round(tks.reduce((n, x) => n + x.total, 0) * 100) / 100, waiting_for_approval: tks.filter(x => x.status === 'submitted').length },
    safety_on_your_sites: safety.map(s => ({ number: s.number, kind: s.kind === 'incident' ? 'incident' : 'near miss', title: s.title, date: s.form_date, ref: R.ref(`${s.number}`, portal()) })),
    booked_next_14_days: next.map(j => ({ job: j.number, title: j.title, date: j.req_date, start: j.req_start, lsd: j.lsd, ref: R.ref(`${j.number}`, portal()) })),
  };
  const fb = [
    `${jobs.length} jobs done for ${cu.name} this week${jobs.length ? `: ${facts.jobs_done.slice(0, 4).map(j => `${j.job} [${j.ref}]`).join(', ')}` : ''}.`,
    `${tks.length} field tickets, ${facts.totals.hours} hours, ${$(facts.totals.amount_incl_gst)} incl. GST${facts.totals.waiting_for_approval ? `; ${facts.totals.waiting_for_approval} waiting for your approval: ${facts.field_tickets.filter(x => x.status === 'waiting for your approval').map(x => `${x.ticket} [${x.ref}]`).join(', ')}` : ''}.`,
    safety.length ? `Safety on your sites: ${facts.safety_on_your_sites.map(s => `${s.kind} ${s.number} [${s.ref}]`).join(', ')}.` : 'No incidents or near misses on your sites.',
    next.length ? `Booked next: ${facts.booked_next_14_days.slice(0, 5).map(j => `${j.date} ${j.job} [${j.ref}]`).join(', ')}.` : 'Nothing booked for the next two weeks yet.',
  ];
  return { title: `Your week with ${t.company.name}`, from, to, facts, sources: R.list, fallback: fb };
}

async function payrollPeriod(t: Tenant): Promise<Facts> {
  const db = t.db; const p = paySettings(t); const today = localToday(t.company.timezone); const R = refs();
  const per = periodOf(p, addDays(periodOf(p, today).start, -1));
  const sheets = (await db.prepare('SELECT s.*, pe.name FROM timesheets s JOIN people pe ON pe.id=s.person_id WHERE s.work_date >= ? AND s.work_date <= ?').bind(per.start, per.end).all<any>()).results;
  const rates = new Map((await db.prepare('SELECT person_id, rate FROM pay_rates').all<any>()).results.map((r: any) => [r.person_id, r.rate]));
  const calc = payCalc(p, sheets, per.start);
  let reg = 0, ot = 0, hol = 0, loa = 0, gross = 0; const people: any[] = [];
  for (const [pid, c] of calc) { reg += c.regular; ot += c.ot; hol += c.holiday; loa += c.loa; const r = rates.get(pid); const g = r ? c.regular * r + (c.ot + c.holiday) * r * p.otRate + c.loa * p.loaRate : 0; gross += g; people.push({ name: sheets.find(s => s.person_id === pid)?.name, hours: c.total, overtime: c.ot }); }
  const open = sheets.filter(s => ['draft', 'submitted'].includes(s.status));
  const exp = await db.prepare('SELECT id, created_at FROM pay_exports WHERE period_start=?').bind(per.start).first<any>();
  const ref = R.ref(`Pay period ${per.start} to ${per.end}`, `/timesheets?date=${per.start}`);
  const facts = { period: per, people: calc.size, regular_hours: reg, overtime_hours: ot, holiday_hours: hol, living_out_allowance_days: loa, no_timesheets_in_period: sheets.length === 0, gross_estimate: r0(gross), most_overtime: people.sort((a, b) => b.overtime - a.overtime).slice(0, 3), days_not_approved: open.length, people_with_unapproved_days: new Set(open.map(s => s.person_id)).size, exported_to_payroll: !!exp, ref };
  const fb = [
    `${calc.size} people worked ${r0(reg + ot + hol)} hours in the period ${per.start} to ${per.end}: ${r0(reg)} regular, ${r0(ot)} overtime, ${r0(hol)} holiday; ${loa} LOA days [${ref}].`,
    `Gross estimate ${$(gross)} at current pay rates [${ref}].`,
    open.length ? `${open.length} days from ${facts.people_with_unapproved_days} people still need approval before export [${ref}].` : 'Every day is approved.',
    exp ? 'Exported to payroll.' : 'Not exported to payroll yet.',
  ];
  return { title: `Pay period ${per.start} to ${per.end}`, from: per.start, to: per.end, facts, sources: R.list, fallback: fb };
}

export async function buildFacts(t: Tenant, type: string, customerId: string | null, appUrl: string) {
  if (type === 'daily_ops') return dailyOps(t);
  if (type === 'weekly_owner') return weeklyOwner(t);
  if (type === 'weekly_customer') return weeklyCustomer(t, customerId ?? '', appUrl);
  if (type === 'payroll_period') return payrollPeriod(t);
  throw new Error('Unknown report type');
}

async function writeUp(env: Env, t: Tenant, type: string, f: Facts): Promise<{ text: string; ai: boolean }> {
  const audience = type === 'weekly_customer' ? `a customer contact at ${f.facts.customer}. Warm, plain and professional, from ${t.company.name}. Never mention internal costs, margins, pay, other customers or crew phone numbers` : `the ${type === 'payroll_period' ? 'payroll office' : 'owner'} of ${t.company.name}, an Alberta oilfield services company. Most important first: what needs a decision, then money, then the rest`;
  try {
    const r = await claude(env, newMeter(), 'sr-haiku', {
      max_tokens: 2500, thinking: { type: 'disabled' },
      system: `You write a short scheduled report for ${audience}. Use ONLY the JSON facts; never invent names, numbers or events. 4 to 7 bullets, each at most 40 words, starting with "- ". After every figure or named record put its source tag exactly as given in the facts' "ref" field, in square brackets, like [S3]. Write dollars with a $ and thousands separators, like $17,605 (say "before GST" or "incl. GST" as the field names say). LOA means living-out allowance, never leave. If there is nothing to report in a section, say so in one short bullet; do not pad. No greeting, no sign-off, no headings. Refer to people by name; never guess he/she from a name.`,
      messages: [{ role: 'user', content: JSON.stringify(f.facts) }],
    });
    const text = r.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('').trim();
    if (!text || r.stop_reason === 'max_tokens') throw new Error('empty or cut off');
    // Every tag must be a real source; drop any the model made up.
    const valid = new Set(f.sources.map(s => s.ref));
    return { text: text.replace(/\[(S\d+)\]/g, (m, k) => valid.has(k) ? m : ''), ai: true };
  } catch { return { text: f.fallback.map(x => `- ${x}`).join('\n'), ai: false }; }
}

function renderEmail(appUrl: string, title: string, text: string, sources: Src[], period: string, ai: boolean) {
  const abs = (u: string) => u.startsWith('http') ? u : appUrl + u;
  const byRef = new Map(sources.map(s => [s.ref, s]));
  const used = [...new Set([...text.matchAll(/\[(S\d+)\]/g)].map(m => m[1]))].filter(r => byRef.has(r));
  const num = new Map(used.map((r, i) => [r, i + 1]));
  const line = (s: string) => esc(s.replace(/^- /, '')).replace(/\[(S\d+)\]/g, (_, k) => num.has(k) ? `<a href="${esc(abs(byRef.get(k)!.url))}" style="color:#8a5a2b;text-decoration:none"><sup>${num.get(k)}</sup></a>` : '');
  const bullets = text.split('\n').filter(x => x.trim()).map(x => `<li style="margin:0 0 8px">${line(x)}</li>`).join('');
  const srcs = used.map(r => `<li><a href="${esc(abs(byRef.get(r)!.url))}" style="color:#8a5a2b">${esc(byRef.get(r)!.label)}</a></li>`).join('');
  const html = shell(title, `<p style="margin:0 0 12px;color:#7a705c;font-size:13px">${esc(period)}</p><ul style="padding-left:18px;margin:0">${bullets}</ul>
${srcs ? `<p style="margin:16px 0 6px;font-size:12px;color:#7a705c">Sources</p><ol style="font-size:12px;color:#7a705c;padding-left:18px;margin:0">${srcs}</ol>` : ''}
<p style="font-size:11px;color:#9a907b;margin-top:14px">${ai ? 'Written by AI from the records linked above.' : 'Figures taken straight from the records linked above.'}</p>`);
  const plain = `${title}\n${period}\n\n${text.replace(/\[(S\d+)\]/g, (_, k) => num.has(k) ? `[${num.get(k)}]` : '')}\n\nSources:\n${used.map(r => `[${num.get(r)}] ${byRef.get(r)!.label}: ${abs(byRef.get(r)!.url)}`).join('\n')}`;
  return { html, plain };
}

export const realInbox = (email: string) => !!email && !/\.(invalid|example|test|localhost)$/i.test(email.split('@')[1] ?? '') && !/@example\.(com|org|net)$/i.test(email);

/** Write a report for one schedule (or an ad-hoc run) and deliver it, or queue it for approval. */
export async function runSchedule(env: Env, t: Tenant, s: any, opts: { force?: boolean } = {}) {
  const f = await buildFacts(t, s.type, s.customer_id, env.APP_URL);
  const w = await writeUp(env, t, s.type, f);
  const id = nid('rr'); const now = nowIso();
  const needsApproval = s.type === 'weekly_customer' && !(s.approved && s.auto_send) && !opts.force;
  const owner = await env.DB.prepare('SELECT id, email, name, is_test FROM users WHERE id=?').bind(s.user_id).first<any>();
  const recipients: any[] = [];
  if (s.type === 'weekly_customer') { for (const e of JSON.parse(s.recipients || '[]')) recipients.push({ email: e, channel: 'email' }); if (owner) recipients.push({ email: owner.email, user_id: owner.id, channel: 'copy', test: !!owner.is_test }); }
  else if (owner) recipients.push({ email: owner.email, user_id: owner.id, channel: 'email', test: !!owner.is_test });
  await t.db.prepare(`INSERT INTO report_runs (id,schedule_id,type,customer_id,period_from,period_to,title,text,facts,sources,recipients,status,ai,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, s.id ?? null, s.type, s.customer_id ?? null, f.from, f.to, f.title, w.text, JSON.stringify(f.facts).slice(0, 60000), JSON.stringify(f.sources), JSON.stringify(recipients), needsApproval ? 'awaiting_approval' : 'sending', w.ai ? 1 : 0, s.sample ? 1 : 0, now).run();
  if (needsApproval) {
    const owners = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role='owner'`).bind(t.company.id).all<any>()).results;
    for (const o of owners) await pushToUser(env, o.user_id, { title: `Review before it goes out: ${f.title}`, body: `${f.facts.customer} · ${JSON.parse(s.recipients || '[]').length} contacts`, url: `/scheduled?run=${id}` }).catch(() => 0);
    return { id, status: 'awaiting_approval' };
  }
  return deliver(env, t, id);
}

export async function deliver(env: Env, t: Tenant, runId: string) {
  const r = await t.db.prepare('SELECT * FROM report_runs WHERE id=?').bind(runId).first<any>();
  if (!r) throw new Error('Report not found');
  const sources: Src[] = JSON.parse(r.sources || '[]'); const recips: any[] = JSON.parse(r.recipients || '[]');
  const period = r.period_from === r.period_to ? r.period_from : `${r.period_from} to ${r.period_to}`;
  const { html, plain } = renderEmail(env.APP_URL, r.title, r.text, sources, period, !!r.ai);
  const errors: string[] = [];
  for (const x of recips) {
    if (x.channel === 'email' || x.channel === 'copy') {
      if (x.test || !realInbox(x.email)) x.delivered = 'outbox';
      else { try { await sendEmail(env, [x.email], x.channel === 'copy' ? `Copy: ${r.title}` : r.title, html, plain); x.delivered = 'email'; } catch (e) { x.delivered = 'failed'; errors.push(`${x.email}: ${(e as Error).message.slice(0, 80)}`); } }
    }
    if (x.user_id) { const n = await pushToUser(env, x.user_id, { title: r.title, body: r.text.split('\n')[0].replace(/^- /, '').replace(/\[S\d+\]/g, '').slice(0, 140), url: `/scheduled?run=${r.id}` }).catch(() => 0); x.push = n || 0; }
  }
  const status = errors.length && errors.length === recips.filter(x => x.channel !== 'push').length ? 'failed' : 'sent';
  await t.db.prepare('UPDATE report_runs SET recipients=?, status=?, error=?, sent_at=? WHERE id=?').bind(JSON.stringify(recips), status, errors.join('; '), nowIso(), r.id).run();
  await logEvent(t.db, { kind: 'report', actor: 'Scheduled reports', title: `${r.title} sent`, body: recips.map(x => `${x.email} (${x.delivered ?? 'push'})`).join(', '), links: r.customer_id ? [['customer', r.customer_id]] : [] });
  return { id: r.id, status, recipients: recips, errors };
}

/** The 15-minute cron: every company, every schedule that is due. */
export async function runDueReports(env: Env) {
  const cos = (await env.DB.prepare('SELECT * FROM companies').all<any>()).results;
  const out: any[] = [];
  for (const co of cos) {
    const db = companyDb(env, co.db_binding); if (!db) continue;
    let settings = DEFAULT_SETTINGS; try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(co.settings || '{}') }; } catch { /* */ }
    const t: Tenant = { company: { id: co.id, name: co.name, timezone: co.timezone }, role: 'owner', personId: null, customerId: null, viewing: null, db, settings, actor: 'Scheduled reports' };
    const due = (await db.prepare(`SELECT * FROM report_schedules WHERE active=1 AND next_run_at<>'' AND next_run_at <= ?`).bind(nowIso()).all<any>().catch(() => ({ results: [] as any[] }))).results;
    for (const s of due) {
      // Claim it first so an overlapping run never sends twice.
      const nxt = nextRun(s, co.timezone, new Date(), t);
      const claimed = await db.prepare('UPDATE report_schedules SET next_run_at=?, last_run_at=? WHERE id=? AND next_run_at=?').bind(nxt, nowIso(), s.id, s.next_run_at).run();
      if (!(claimed.meta as any)?.changes && (claimed.meta as any)?.changes !== undefined) continue;
      try { out.push({ company: co.id, schedule: s.id, ...(await runSchedule(env, t, s)) }); }
      catch (e) { console.error('report failed', s.id, e); out.push({ company: co.id, schedule: s.id, error: (e as Error).message }); }
    }
  }
  return out;
}

// ---------------- routes ----------------
const T = (c: Context<Ctx>) => c.get('tenant');
const allowedTypes = (role: Role) => Object.entries(TYPES).filter(([, v]) => can(role, v.perm)).map(([k]) => k);

reports.get('/', async c => {
  const t = need(c, 'reports'); const user = c.get('user') as User;
  const isOwner = t.role === 'owner';
  const scheds = (await t.db.prepare(`SELECT s.*, c.name customer FROM report_schedules s LEFT JOIN customers c ON c.id=s.customer_id WHERE ${isOwner ? '1=1' : 's.user_id=?'} ORDER BY s.created_at`).bind(...(isOwner ? [] : [user.id])).all<any>()).results;
  const ids = scheds.map(s => s.id);
  const runs = (await t.db.prepare(`SELECT r.id, r.schedule_id, r.type, r.title, r.status, r.ai, r.period_from, r.period_to, r.recipients, r.created_at, r.sent_at, c.name customer FROM report_runs r LEFT JOIN customers c ON c.id=r.customer_id WHERE ${isOwner ? '1=1' : `r.schedule_id IN (${ids.map(() => '?').join(',') || "''"})`} ORDER BY r.created_at DESC LIMIT 60`).bind(...(isOwner ? [] : ids)).all<any>()).results;
  const users = (await c.env.DB.prepare(`SELECT u.id, u.name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=?`).bind(t.company.id).all<any>()).results;
  const uname = new Map(users.map((u: any) => [u.id, u.name]));
  const tz = t.company.timezone;
  return c.json({
    types: Object.entries(TYPES).map(([k, v]) => ({ key: k, ...v, allowed: allowedTypes(t.role).includes(k) })),
    schedules: scheds.map(s => ({ ...s, recipients: JSON.parse(s.recipients || '[]'), channels: JSON.parse(s.channels || '[]'), owner: uname.get(s.user_id) ?? '', mine: s.user_id === user.id, next_local: s.next_run_at ? utcToLocal(s.next_run_at, tz) : '' })),
    runs: runs.map(r => ({ ...r, recipients: JSON.parse(r.recipients || '[]').map((x: any) => ({ email: x.channel === 'email' && r.type === 'weekly_customer' && !isOwner ? '(customer contact)' : x.email, delivered: x.delivered, push: x.push, channel: x.channel })) })),
    awaiting: runs.filter(r => r.status === 'awaiting_approval').length,
    can_approve: can(t.role, 'reports.approve'),
  });
});
reports.get('/runs/:id', async c => {
  const t = need(c, 'reports'); const user = c.get('user') as User;
  const r = await t.db.prepare('SELECT r.*, s.user_id FROM report_runs r LEFT JOIN report_schedules s ON s.id=r.schedule_id WHERE r.id=?').bind(c.req.param('id')).first<any>();
  if (!r || (t.role !== 'owner' && r.user_id !== user.id)) throw Object.assign(new Error('Report not found'), { status: 404 });
  const { html } = renderEmail(c.env.APP_URL, r.title, r.text, JSON.parse(r.sources || '[]'), r.period_from === r.period_to ? r.period_from : `${r.period_from} to ${r.period_to}`, !!r.ai);
  return c.json({ ...r, facts: JSON.parse(r.facts || '{}'), sources: JSON.parse(r.sources || '[]'), recipients: JSON.parse(r.recipients || '[]'), html });
});
reports.post('/schedules', async c => {
  const t = need(c, 'reports'); const user = c.get('user') as User;
  const b = await c.req.json<any>();
  const type = String(b.type ?? '');
  if (!TYPES[type]) throw new Error('Pick a report.');
  if (!allowedTypes(t.role).includes(type)) throw Object.assign(new Error(`Your role (${t.role}) can't schedule that report.`), { status: 403 });
  const cadence = ['daily', 'weekdays', 'weekly', 'period_end'].includes(b.cadence) ? b.cadence : TYPES[type].cadence;
  const at = /^\d{2}:\d{2}$/.test(b.at_time ?? '') ? b.at_time : TYPES[type].at;
  const dow = Number.isInteger(b.dow) && b.dow >= 0 && b.dow <= 6 ? b.dow : TYPES[type].dow ?? 1;
  let customer: string | null = null, recipients: string[] = [];
  if (type === 'weekly_customer') {
    const cu = await t.db.prepare('SELECT id FROM customers WHERE id=?').bind(b.customer_id ?? '').first<any>(); if (!cu) throw new Error('Pick the customer.');
    customer = cu.id;
    const contacts = (await t.db.prepare(`SELECT email FROM contacts WHERE customer_id=? AND email<>''`).bind(cu.id).all<any>()).results.map((x: any) => x.email.toLowerCase());
    recipients = (Array.isArray(b.recipients) ? b.recipients : []).map((x: unknown) => String(x).trim().toLowerCase()).filter((e: string) => contacts.includes(e));
    if (!recipients.length) throw new Error('Pick at least one of the customer’s contacts (add their email on the customer page first).');
  }
  const id = nid('rs');
  const s = { id, user_id: user.id, type, customer_id: customer, recipients: JSON.stringify(recipients), cadence, dow, at_time: at };
  const next = nextRun(s, t.company.timezone, new Date(), t);
  await t.db.prepare(`INSERT INTO report_schedules (id,user_id,type,customer_id,recipients,cadence,dow,at_time,channels,active,approved,auto_send,last_run_at,next_run_at,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,0,0,'',?,?,0,?)`)
    .bind(id, user.id, type, customer, s.recipients, cadence, dow, at, '["email","push"]', next, t.actor, nowIso()).run();
  return c.json({ id, next_run_at: next });
});
reports.patch('/schedules/:id', async c => {
  const t = need(c, 'reports'); const user = c.get('user') as User;
  const s = await t.db.prepare('SELECT * FROM report_schedules WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!s || (s.user_id !== user.id && t.role !== 'owner')) throw Object.assign(new Error('Schedule not found'), { status: 404 });
  const b = await c.req.json<any>();
  const nx = { ...s, cadence: ['daily', 'weekdays', 'weekly', 'period_end'].includes(b.cadence) ? b.cadence : s.cadence, at_time: /^\d{2}:\d{2}$/.test(b.at_time ?? '') ? b.at_time : s.at_time, dow: Number.isInteger(b.dow) ? b.dow : s.dow, active: typeof b.active === 'boolean' ? (b.active ? 1 : 0) : s.active };
  if (typeof b.auto_send === 'boolean') { if (!can(t.role, 'reports.approve')) throw Object.assign(new Error('Only an owner can let customer reports send without review.'), { status: 403 }); nx.auto_send = b.auto_send ? 1 : 0; }
  const next = nx.active ? nextRun(nx, t.company.timezone, new Date(), t) : '';
  await t.db.prepare('UPDATE report_schedules SET cadence=?, at_time=?, dow=?, active=?, auto_send=?, next_run_at=? WHERE id=?').bind(nx.cadence, nx.at_time, nx.dow, nx.active, nx.auto_send ?? s.auto_send, next, s.id).run();
  return c.json({ ok: true, next_run_at: next });
});
reports.delete('/schedules/:id', async c => {
  const t = need(c, 'reports'); const user = c.get('user') as User;
  const s = await t.db.prepare('SELECT * FROM report_schedules WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!s || (s.user_id !== user.id && t.role !== 'owner')) throw Object.assign(new Error('Schedule not found'), { status: 404 });
  await t.db.prepare('DELETE FROM report_schedules WHERE id=?').bind(s.id).run();
  return c.json({ ok: true });
});
/** Write it now (to check it, or because it is wanted now). Customer reports still go to review unless approved for auto-send. */
reports.post('/schedules/:id/run', async c => {
  const t = need(c, 'reports'); const user = c.get('user') as User;
  const s = await t.db.prepare('SELECT * FROM report_schedules WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!s || (s.user_id !== user.id && t.role !== 'owner')) throw Object.assign(new Error('Schedule not found'), { status: 404 });
  return c.json(await runSchedule(c.env, t, s));
});
/** Owner approves (and sends) a customer report waiting for review. The first approval marks the customer approved. */
reports.post('/runs/:id/approve', async c => {
  const t = need(c, 'reports.approve'); const b = await c.req.json<{ auto_send?: boolean; text?: string }>().catch(() => ({} as any));
  const r = await t.db.prepare('SELECT * FROM report_runs WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r || r.status !== 'awaiting_approval') throw new Error('This report is not waiting for review.');
  if (typeof b.text === 'string' && b.text.trim()) await t.db.prepare('UPDATE report_runs SET text=? WHERE id=?').bind(b.text.trim().slice(0, 6000), r.id).run();
  await t.db.prepare('UPDATE report_runs SET approved_by=?, approved_at=? WHERE id=?').bind(t.actor, nowIso(), r.id).run();
  if (r.schedule_id) await t.db.prepare('UPDATE report_schedules SET approved=1, auto_send=? WHERE id=?').bind(b.auto_send ? 1 : 0, r.schedule_id).run();
  return c.json(await deliver(c.env, t, r.id));
});
reports.post('/runs/:id/decline', async c => {
  const t = need(c, 'reports.approve');
  const r = await t.db.prepare('SELECT * FROM report_runs WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r || r.status !== 'awaiting_approval') throw new Error('This report is not waiting for review.');
  await t.db.prepare(`UPDATE report_runs SET status='declined', approved_by=?, approved_at=? WHERE id=?`).bind(t.actor, nowIso(), r.id).run();
  return c.json({ ok: true });
});
/** Owner: run every due schedule now (what the 15-minute cron does). */
reports.post('/run-due', async c => { need(c, 'admin'); return c.json({ ran: await runDueReports(c.env) }); });
void daysBetween; void T;

// ---------------- demo ----------------
export async function seedSampleReports(t: Tenant, env: Env) {
  const db = t.db;
  if (((await db.prepare('SELECT COUNT(*) n FROM report_schedules WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) return;
  const mem = (await env.DB.prepare(`SELECT user_id, role FROM memberships WHERE company_id=?`).bind(t.company.id).all<any>()).results;
  const owner = mem.find(m => m.role === 'owner')?.user_id, office = mem.find(m => m.role === 'office')?.user_id, disp = mem.find(m => m.role === 'dispatcher')?.user_id;
  const top = await db.prepare(`SELECT c.id FROM customers c JOIN contacts k ON k.customer_id=c.id AND k.email<>'' WHERE c.sample=1 GROUP BY c.id ORDER BY (SELECT COUNT(*) FROM field_tickets t WHERE t.customer_id=c.id) DESC LIMIT 1`).first<any>();
  const emails = top ? (await db.prepare(`SELECT email FROM contacts WHERE customer_id=? AND email<>'' LIMIT 2`).bind(top.id).all<any>()).results.map((x: any) => x.email.toLowerCase()) : [];
  const rows: any[] = [];
  if (owner) rows.push([owner, 'daily_ops', null, '[]', 'weekdays', 1, '06:00'], [owner, 'weekly_owner', null, '[]', 'weekly', 1, '07:00']);
  if (owner && top && emails.length) rows.push([owner, 'weekly_customer', top.id, JSON.stringify(emails), 'weekly', 1, '08:00']);
  if (office) rows.push([office, 'payroll_period', null, '[]', 'period_end', 1, '07:00']);
  if (disp) rows.push([disp, 'daily_ops', null, '[]', 'weekdays', 1, '05:30']);
  const now = nowIso();
  await db.batch(rows.map(r => { const s = { cadence: r[4], dow: r[5], at_time: r[6] }; return db.prepare(`INSERT INTO report_schedules (id,user_id,type,customer_id,recipients,cadence,dow,at_time,channels,active,approved,auto_send,last_run_at,next_run_at,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,'["email","push"]',1,0,0,'',?,'Sample data',1,?)`).bind(nid('rs'), r[0], r[1], r[2], r[3], r[4], r[5], r[6], nextRun(s, t.company.timezone, new Date(), t), now); }));
}
export async function clearSampleReports(db: D1Database) {
  await db.batch([db.prepare('DELETE FROM report_runs WHERE sample=1 OR schedule_id IN (SELECT id FROM report_schedules WHERE sample=1)'), db.prepare('DELETE FROM report_schedules WHERE sample=1')]);
}
