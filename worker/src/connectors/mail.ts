// Company email → sorted, filed work. Any provider (Microsoft 365, Google Workspace, IMAP, a forwarding address,
// or the demo feed) hands over normalized messages; this file sorts them with the AI against the company's own
// customers and jobs, and files the important ones on the customer/job timelines.
import type { Env } from '../env';
import type { Tenant } from '../ops/tenant';
import { claude, newMeter } from '../ai';
import { logEvents, type EventIn } from '../ops/timeline';
import { localToday } from '../ops/sample';
import { addDays } from '../ops/rules';
import { CUSTOMERS, FICTIONAL } from '../ops/sample';

export interface InMessage { id?: string; provider: string; received_at: string; mailbox?: string; from_name?: string; from_addr?: string; subject: string; body: string; sample?: boolean }
const CATS = ['request', 'complaint', 'invoice', 'quote', 'ticket', 'schedule', 'safety', 'other'];

export async function ingestMessages(t: Tenant, list: InMessage[]) {
  const st = list.map(m => t.db.prepare('INSERT OR IGNORE INTO messages (id,provider,received_at,mailbox,from_name,from_addr,subject,body,sample) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(m.id ?? `ms-${crypto.randomUUID().slice(0, 10)}`, m.provider, m.received_at, m.mailbox ?? '', (m.from_name ?? '').slice(0, 120), (m.from_addr ?? '').slice(0, 160), m.subject.slice(0, 300), m.body.slice(0, 8000), m.sample ? 1 : 0));
  for (let i = 0; i < st.length; i += 50) await t.db.batch(st.slice(i, i + 50));
  return list.length;
}

/** Sort unsorted messages in batches: category, urgency, customer, job, summary, next action. */
export async function sortInbox(env: Env, t: Tenant, max = 60) {
  const db = t.db; const today = localToday(t.company.timezone);
  const pending = (await db.prepare('SELECT * FROM messages WHERE sorted_at IS NULL ORDER BY received_at LIMIT ?').bind(max).all<any>()).results;
  if (!pending.length) return { sorted: 0, cost: 0 };
  const [customers, jobs] = await Promise.all([
    db.prepare('SELECT id, name, operator_key FROM customers').all<any>().then(r => r.results),
    db.prepare(`SELECT j.id, j.number, j.title, j.req_date, c.name customer, s.lsd FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE j.req_date>=? AND j.req_date<=?`).bind(addDays(today, -21), addDays(today, 14)).all<any>().then(r => r.results),
  ]);
  const custIds = new Set(customers.map(c => c.id)), jobIds = new Set(jobs.map(j => j.id));
  const meter = newMeter(); const evs: EventIn[] = [];
  for (let i = 0; i < pending.length; i += 12) {
    const chunk = pending.slice(i, i + 12);
    const r = await claude(env, meter, 'sr-haiku', {
      max_tokens: 6000,
      system: `You sort the company inbox for ${t.company.name}, an Alberta oilfield services company (vac trucks, hydrovacs). For each email return one JSON object. Match customer_id and job_id ONLY from the lists given (by company name, email domain, job number, LSD or site); otherwise null. category: request (customer wants work done), complaint, invoice (a bill to us), quote (someone asks us for a price), ticket (field ticket / timesheet / signed paperwork), schedule (date/time change to existing work), safety (incident, near miss, H2S, spill), other. urgency: urgent (spill, emergency, safety, same-day), normal, low (newsletters, FYI). needs_reply true if a person must answer. summary: one plain sentence. action: the next step for the office in under 12 words. amount: dollar figure for invoices/quotes if stated, else null. Return ONLY a JSON array, same order as given.`,
      messages: [{ role: 'user', content: JSON.stringify({ today, customers: customers.map(c => ({ id: c.id, name: c.name })), jobs: jobs.map(j => ({ id: j.id, number: j.number, customer: j.customer, title: j.title, date: j.req_date, lsd: j.lsd })), emails: chunk.map(m => ({ from: `${m.from_name} <${m.from_addr}>`, subject: m.subject, body: m.body.slice(0, 1800), received: m.received_at })) }) }],
    });
    const text = r.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('');
    let out: any[] = [];
    try { out = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)); } catch { out = []; }
    const st: D1PreparedStatement[] = [];
    chunk.forEach((m, k) => {
      const o = out[k] ?? {};
      const cust = custIds.has(o.customer_id) ? o.customer_id : null, job = jobIds.has(o.job_id) ? o.job_id : null;
      const cat = CATS.includes(o.category) ? o.category : 'other';
      st.push(db.prepare('UPDATE messages SET customer_id=?, job_id=?, category=?, urgency=?, needs_reply=?, summary=?, action=?, amount=?, sorted_at=? WHERE id=?')
        .bind(cust, job, cat, ['urgent', 'normal', 'low'].includes(o.urgency) ? o.urgency : 'normal', o.needs_reply ? 1 : 0, String(o.summary ?? '').slice(0, 300), String(o.action ?? '').slice(0, 120), Number.isFinite(Number(o.amount)) && o.amount != null ? Number(o.amount) : null, new Date().toISOString(), m.id));
      if (cust || job) evs.push({ kind: 'email', actor: m.from_name || m.from_addr, at: m.received_at, sample: !!m.sample, title: `Email: ${m.subject}`.slice(0, 200), body: String(o.summary ?? ''), links: [['customer', cust], ['job', job]] });
    });
    await db.batch(st);
  }
  await logEvents(db, evs);
  return { sorted: pending.length, cost: +meter.usd.toFixed(4) };
}

// ---------------- demo feed ----------------
// Realistic mail for the sample customers: requests, a complaint, invoices, a safety report, a quote request.
// Senders are invented and marked "(sample)"; addresses use the reserved .test domain.
export function demoMessages(t: Tenant, customers: { id: string; name: string }[], jobs: { number: string; customer_id: string; title: string; lsd: string | null; req_date: string }[], today: string): InMessage[] {
  const c = (n: string) => customers.find(x => x.name.startsWith(n))?.name ?? n;
  const dom = (n: string) => `${n.toLowerCase().split(' ')[0]}-sample.test`;
  const j = (cust: string) => jobs.find(x => customers.find(c => c.id === x.customer_id)?.name.startsWith(cust));
  const at = (d: number, h: string) => `${addDays(today, d)}T${h}:00.000Z`;
  const jv = j('Vermilion'), jw = j('Whitecap'), jb = j('Bonterra'), jc = j('Cenovus');
  const M: [number, string, string, string, string, string][] = [
    [0, '12:41', 'Production foreman (sample)', `foreman@${dom('Vermilion')}`, 'URGENT: emulsion spill at our 10-09 battery', `Hi, we've got about 2 m³ of emulsion out of the tank berm at ${jv?.lsd ?? '10-09-053-13W5'} after a dump valve stuck open. Berm is holding but we need a vac truck and a crew there this afternoon. Please call me back ASAP. AER has been notified.`],
    [0, '11:05', 'Field supervisor (sample)', `ops@${dom('Whitecap')}`, `Re: ${jw?.number ?? 'J-24207'} start time`, `Morning, can we push tomorrow's pressure test to 10:00 instead of 07:00? Our flowline tie-in crew is running late. Same site (${jw?.lsd ?? ''}). Thanks.`],
    [0, '09:20', 'Accounts payable (sample)', `ap@${dom('Bonterra')}`, 'Field ticket missing signature', `Hello, ticket for ${jb?.number ?? 'job'} (${jb?.title ?? ''}) came through without our foreman's signature so we can't process it. Can you resend a signed copy? We pay net 30 from approval.`],
    [0, '08:02', 'Tire shop, Drayton Valley (sample)', 'billing@tire-shop-sample.test', 'Invoice 88412: V-102 steer tires', 'Please find attached invoice 88412 for two 315/80R22.5 steer tires mounted on unit V-102, total $1,986.40 incl. GST. Due in 30 days.'],
    [-1, '16:48', 'Brent Lefebvre (sample)', 'brent@pilot-sample.test', 'Near miss on lease road today', 'Heads up: coming off the Bonterra lease around 2pm a pickup came around the blind corner on the wrong side. No contact, I stopped in time. Might be worth a call to their foreman about a sign at the corner.'],
    [-1, '14:12', 'Completions coordinator (sample)', `completions@${dom('Saturn')}`, 'Quote request: hydrovac daylighting, 6 crossings', 'We have six pipeline crossings to daylight near Drayton Valley the week of the 8th. Can you send a quote for a hydrovac and crew, approx. 4 days? Need it by Friday for our AFE.'],
    [-1, '10:30', 'Production foreman (sample)', `foreman@${dom('Cenovus')}`, 'Truck was 2 hours late', `Your truck showed up at 09:00 for ${jc?.number ?? 'yesterday\'s job'} when we booked 07:00. We had operators standing around. Not the first time this month. Please make sure tomorrow's crew is on time.`],
    [-1, '09:00', 'AER (sample notice)', 'noreply@aer-sample.test', 'Directive 050 drilling waste reminder', 'Reminder: updated Directive 050 requirements for drilling waste disposal take effect on the first of next month. No action needed if your disposal manifests are current.'],
    [-2, '15:22', 'Engineering tech (sample)', `eng@${dom('InPlay')}`, 'Can you do a flush-by Thursday?', 'Do you have a flush-by unit available Thursday for our 4-28 well? Waxed up again. Half day probably.'],
    [-2, '13:10', 'Fuel card provider (sample)', 'statements@fuelcard-sample.test', 'Your November fuel card statement is ready', 'Your fleet statement for the period is available. Total charges $38,412.77 across 21 cards. Log in to view transaction detail.'],
    [-2, '08:45', 'Dale Kowalchuk (sample)', 'dale@pilot-sample.test', 'PU-901 timesheet', 'Attached my timesheet for the week. 52 hrs total, includes 4 hrs standby at Vermilion on Tuesday waiting for the operator to isolate.'],
    [-3, '17:30', 'Rentals desk (sample)', 'rentals@equipment-sample.test', 'Light tower rental extension', 'Confirming the extension on light tower LT-2209 through next Friday at $145/day. Reply to confirm or we will pick it up Monday.'],
    [-3, '11:15', 'Production superintendent (sample)', `super@${dom('Journey')}`, 'Winter tank clean-out program', 'We are planning tank clean-outs at 14 batteries Jan to Mar. Would like to meet to discuss pricing and availability for a vac + steamer program. Are you free next week?'],
    [-4, '10:02', 'Safety coordinator (sample)', `hse@${dom('Whitecap')}`, 'H2S tickets for crews on our sites', 'Reminder that everyone on Whitecap sites needs a current H2S Alive. Please send current ticket copies for crews scheduled next week.'],
  ];
  const pres = !!t.settings.presentation;
  // Presentation: every real operator name in the demo mail (subjects, bodies, domains) becomes its fictional stand-in.
  const swaps = CUSTOMERS.map(([, real], i) => [real.split(' ')[0], FICTIONAL[i].split(' ')[0], real, FICTIONAL[i]] as const);
  const fict = (s: string) => { if (!pres) return s; let o = s; for (const [short, fshort, full, ffull] of swaps) { o = o.split(full).join(ffull).replace(new RegExp(`\\b${short}\\b`, 'gi'), m => m[0] === m[0].toLowerCase() ? fshort.toLowerCase() : fshort); } return o; };
  const clean = (s: string) => pres ? fict(s.replace(/ \(sample( notice)?\)/, '').replace(/^AER$/, 'Regulator notice')) : s;
  const addrOf = (a: string) => pres ? fict(a.replace(/-sample\.test$/, '.example').replace('solutions.example', 'northbound.example')) : a;
  return M.map(([d, h, from, addr, subject, body], i) => ({ id: `ms-sample-${i}`, provider: 'demo', received_at: at(d, h), mailbox: i % 3 === 0 ? 'dispatch@' : 'office@', from_name: clean(from), from_addr: addrOf(addr), subject: fict(subject.replace(/Vermilion|Whitecap|Bonterra|Cenovus/g, m => c(m))), body: fict(body), sample: true }));
}

// ---------------- routing: forward important mail to the right people ----------------
export const DEFAULT_RULES = [
  { name: 'Spills, injuries and other safety reports', match_category: 'safety', match_urgency: '', forward_role: 'dispatcher', email_copy: 1 },
  { name: 'Anything urgent goes to the owner', match_category: '', match_urgency: 'urgent', forward_role: 'owner', email_copy: 0 },
  { name: 'Work requests and schedule changes to dispatch', match_category: 'request', match_urgency: '', forward_role: 'dispatcher', email_copy: 0 },
  { name: 'Schedule changes to dispatch', match_category: 'schedule', match_urgency: '', forward_role: 'dispatcher', email_copy: 0 },
  { name: 'Invoices and tickets to the office', match_category: 'invoice', match_urgency: '', forward_role: 'office', email_copy: 0 },
  { name: 'Quote requests to sales', match_category: 'quote', match_urgency: '', forward_role: 'sales', email_copy: 0 },
  { name: 'Complaints to the owner', match_category: 'complaint', match_urgency: '', forward_role: 'owner', email_copy: 0 },
];
export async function ensureRules(t: Tenant) {
  const n = (await t.db.prepare('SELECT COUNT(*) n FROM email_rules').first<{ n: number }>())?.n ?? 0;
  if (n) return;
  const now = new Date().toISOString();
  await t.db.batch(DEFAULT_RULES.map((r, i) => t.db.prepare('INSERT INTO email_rules (id,name,match_category,match_urgency,match_text,forward_role,forward_person,email_copy,active,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,0,?)')
    .bind(`er-${i}`, r.name, r.match_category, r.match_urgency, '', r.forward_role, null, r.email_copy, now)));
}

/** Apply routing rules to sorted messages that haven't been routed yet. */
export async function routeInbox(env: Env, t: Tenant) {
  await ensureRules(t);
  const rules = (await t.db.prepare('SELECT * FROM email_rules WHERE active=1 ORDER BY created_at, id').all<any>()).results;
  const msgs = (await t.db.prepare(`SELECT * FROM messages WHERE sorted_at IS NOT NULL AND routed_to='' ORDER BY received_at`).all<any>()).results;
  if (!msgs.length) return { routed: 0 };
  const members = (await env.DB.prepare(`SELECT u.id, u.name, u.email, u.is_test, m.role, m.person_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=?`).bind(t.company.id).all<any>()).results;
  const people = (await t.db.prepare('SELECT id, name FROM people').all<any>()).results;
  const ROLE: Record<string, string> = { owner: 'Owner', dispatcher: 'Dispatch', office: 'Office', sales: 'Sales' };
  const { pushToUser } = await import('../push');
  const { sendEmail, shell, esc } = await import('../email');
  const evs: EventIn[] = []; const st: D1PreparedStatement[] = []; let routed = 0;
  for (const m of msgs) {
    const hits = rules.filter(r => (!r.match_category || r.match_category === m.category) && (!r.match_urgency || r.match_urgency === m.urgency) && (!r.match_text || `${m.subject} ${m.body}`.toLowerCase().includes(r.match_text.toLowerCase())));
    if (!hits.length) { st.push(t.db.prepare(`UPDATE messages SET routed_to='-' WHERE id=?`).bind(m.id)); continue; }
    const labels: string[] = []; const notify = new Map<string, any>(); let copy = false;
    for (const r of hits) {
      if (r.forward_person) { const p = people.find(x => x.id === r.forward_person); labels.push(p?.name ?? 'an employee'); for (const u of members.filter(u => u.person_id === r.forward_person)) notify.set(u.id, u); }
      if (r.forward_role) { const who = members.filter(u => u.role === r.forward_role); labels.push(`${ROLE[r.forward_role] ?? r.forward_role}${who.length ? ` (${who.map(u => u.name.split(' ')[0]).slice(0, 2).join(', ')})` : ''}`); for (const u of who) notify.set(u.id, u); }
      if (r.email_copy) copy = true;
    }
    const label = [...new Set(labels)].join(' · ');
    st.push(t.db.prepare('UPDATE messages SET routed_to=?, routed_rule=? WHERE id=?').bind(label, hits.map(h => h.name).join('; ').slice(0, 300), m.id));
    evs.push({ kind: 'email', actor: 'Inbox rules', at: m.received_at, sample: !!m.sample, title: `Forwarded "${m.subject}" to ${label}`.slice(0, 280), body: hits.map(h => h.name).join('; '), links: [['customer', m.customer_id], ['job', m.job_id]] });
    if (!t.viewing && !m.sample) for (const u of notify.values()) {
      await pushToUser(env, u.id, { title: `${m.urgency === 'urgent' ? 'URGENT · ' : ''}${m.subject}`.slice(0, 90), body: m.summary || m.from_name, url: '/inbox' }).catch(() => 0);
      if (copy && !u.is_test && !/\.invalid$|\.example$/.test(u.email)) await sendEmail(env, [u.email], `Fwd: ${m.subject}`, shell('Forwarded by your inbox rules', `<p><b>${esc(m.from_name)}</b> &lt;${esc(m.from_addr)}&gt;</p><p>${esc(m.summary)}</p><pre style="white-space:pre-wrap;font:14px/1.5 sans-serif">${esc(m.body)}</pre>`), m.body).catch(() => {});
    }
    routed++;
  }
  for (let i = 0; i < st.length; i += 80) await t.db.batch(st.slice(i, i + 80));
  // Rules can run again over the same message (a new rule, a re-sort): log each forward once, not once per run.
  const seen = new Set((await t.db.prepare(`SELECT title || '|' || at AS k FROM events WHERE kind='email' AND actor='Inbox rules'`).all<{ k: string }>()).results.map(r => r.k));
  await logEvents(t.db, evs.filter(e => !seen.has(`${e.title}|${e.at}`)));
  return { routed };
}
