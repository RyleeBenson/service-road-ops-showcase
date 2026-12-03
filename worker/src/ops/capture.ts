// Capture: photograph or paste anything (paper field ticket, supplier invoice or receipt, the shop whiteboard,
// a customer's work order, PO, email or text message) and the AI reads it into a draft record. Names are matched
// to the company's own customers, trucks, people and jobs on the server; nothing is saved until someone checks
// the draft and presses Create.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { claude, newMeter } from '../ai';
import { localToday } from './sample';
import { logEvent } from './timeline';
import { insertTicket, log, priceList } from './tickets';
import { parseLsd, lsdLocation, fmtLsd } from './roads';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const T = (c: Context<Ctx>) => c.get('tenant');
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : 0; };
const money = (n: number) => Math.round(n * 100) / 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/, HM = /^\d{2}:\d{2}$/;
export const COST_CATS = ['fuel', 'parts', 'repairs', 'tires', 'disposal', 'rental', 'other'];
const KINDS = ['field_ticket', 'supplier_invoice', 'whiteboard', 'work_order', 'event', 'message'];

const lineSchema = { type: 'object', properties: { code: { type: 'string', description: 'price book code if it clearly matches one' }, label: { type: 'string' }, qty: { type: 'number' }, uom: { type: 'string', description: 'hr, day, km, each, m3, L, bbl' }, rate: { type: 'number', description: 'only if written on the document' } }, required: ['label', 'qty'] };
const TOOL = {
  name: 'record',
  description: 'Report what the document or message is and every field you can read from it.',
  input_schema: {
    type: 'object', required: ['kind', 'summary'],
    properties: {
      kind: { type: 'string', enum: KINDS, description: 'field_ticket: a service ticket for work done (ours or a customer\'s form). supplier_invoice: a bill or receipt we have to pay (fuel, parts, repairs, disposal, rentals). whiteboard: a photo of a dispatch board / schedule listing trucks and jobs. work_order: a customer asking for work (work order, PO, email, text). event: a calendar entry typed by staff (time off, shop day, or a job). message: anything else, e.g. a question.' },
      summary: { type: 'string', description: 'One plain sentence: what this is.' },
      unclear: { type: 'array', items: { type: 'string' }, description: 'Only values that are illegible, contradictory, or truly ambiguous on the document (max 3, a few words each). Do NOT list normal inferences like resolving "tomorrow", a default start time, or using a unit type.' },
      field_ticket: { type: 'object', properties: { ticket_no: { type: 'string' }, customer: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' }, unit_no: { type: 'string' }, job_number: { type: 'string' }, site: { type: 'string', description: 'LSD or site name' }, po: { type: 'string' }, afe: { type: 'string' }, start_time: { type: 'string', description: 'HH:MM 24h' }, end_time: { type: 'string', description: 'HH:MM 24h' }, crew: { type: 'array', items: { type: 'string' } }, description: { type: 'string' }, lines: { type: 'array', items: lineSchema }, signed_by: { type: 'string' }, total: { type: 'number' } } },
      supplier_invoice: { type: 'object', properties: { vendor: { type: 'string' }, invoice_no: { type: 'string' }, date: { type: 'string' }, category: { type: 'string', enum: COST_CATS }, subtotal: { type: 'number' }, gst: { type: 'number' }, total: { type: 'number' }, unit_no: { type: 'string', description: 'truck the cost is for, if written' }, job_number: { type: 'string' }, description: { type: 'string', description: 'what was bought, in a few words' } } },
      whiteboard: { type: 'object', properties: { date: { type: 'string' }, rows: { type: 'array', items: { type: 'object', properties: { unit_no: { type: 'string' }, customer: { type: 'string' }, job_number: { type: 'string' }, site: { type: 'string' }, start_time: { type: 'string' }, end_time: { type: 'string' }, hours: { type: 'number' }, crew: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } } } } } },
      work_order: { type: 'object', properties: { customer: { type: 'string' }, contact_name: { type: 'string' }, contact_phone: { type: 'string' }, site: { type: 'string', description: 'LSD or site name' }, date: { type: 'string' }, start_time: { type: 'string' }, hours: { type: 'number' }, title: { type: 'string', description: 'short job title, e.g. Wellsite spill clean-up' }, scope: { type: 'string' }, po: { type: 'string' }, urgent: { type: 'boolean' }, units: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', description: 'unit type code' }, qty: { type: 'number' } } } } } },
      event: { type: 'object', properties: { type: { type: 'string', enum: ['time_off', 'maintenance'] }, person: { type: 'string' }, unit_no: { type: 'string' }, start_date: { type: 'string' }, end_date: { type: 'string' }, start_time: { type: 'string' }, hours: { type: 'number' }, reason: { type: 'string' } } },
      message: { type: 'object', properties: { reply: { type: 'string', description: 'a short suggested reply' } } },
    },
  },
};

async function context(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  const [customers, units, people, types, jobs] = await Promise.all([
    db.prepare('SELECT id, name FROM customers ORDER BY name').all<any>().then(r => r.results),
    db.prepare(`SELECT id, unit_no, type FROM units WHERE status<>'retired' ORDER BY unit_no`).all<any>().then(r => r.results),
    db.prepare(`SELECT id, name FROM people WHERE status<>'inactive' ORDER BY name`).all<any>().then(r => r.results),
    db.prepare('SELECT code, label FROM unit_types ORDER BY sort').all<any>().then(r => r.results),
    db.prepare(`SELECT j.id, j.number, j.title, j.req_date, j.customer_id, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.req_date BETWEEN ? AND ? ORDER BY j.req_date`).bind(addDays(today, -21), addDays(today, 21)).all<any>().then(r => r.results),
  ]);
  const prices = await priceList(db, '');
  return { today, customers, units, people, types, jobs, prices };
}
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);

// ---------- matching what was read to real records ----------
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !['ltd', 'inc', 'corp', 'the', 'and', 'energy', 'resources', 'oil', 'gas', 'petroleum'].includes(w));
function matchCustomer(ctx: any, name: string) {
  if (!name) return null; const n = name.toLowerCase();
  const exact = ctx.customers.find((c: any) => c.name.toLowerCase() === n) ?? ctx.customers.find((c: any) => c.name.toLowerCase().includes(n) || n.includes(c.name.toLowerCase()));
  if (exact) return exact;
  const w = words(name); let best: any = null, score = 0;
  for (const c of ctx.customers) { const s = words(c.name).filter(x => w.includes(x)).length; if (s > score) { best = c; score = s; } }
  return score ? best : null;
}
const matchUnit = (ctx: any, u: string) => u ? ctx.units.find((x: any) => norm(x.unit_no) === norm(u)) ?? null : null;
function matchPerson(ctx: any, name: string) {
  if (!name) return null; const n = name.toLowerCase().replace(/\./g, '').trim();
  const full = ctx.people.find((p: any) => p.name.toLowerCase() === n); if (full) return full;
  const [f, ...r] = n.split(/\s+/); const l = r[r.length - 1];
  const both = ctx.people.filter((p: any) => { const [pf, ...pr] = p.name.toLowerCase().split(' '); return pf.startsWith(f) && (!l || pr[pr.length - 1]?.startsWith(l)); });
  if (both.length === 1) return both[0];
  const last = ctx.people.filter((p: any) => p.name.toLowerCase().split(' ').pop() === f); if (last.length === 1) return last[0];
  return null;
}
const matchJob = (ctx: any, n: string) => n ? ctx.jobs.find((j: any) => norm(j.number) === norm(n.startsWith('J') ? n : 'J' + n)) ?? null : null;
const cleanDay = (d: string, today: string) => DAY.test(d ?? '') ? d : today;
const cleanTime = (t: string, dflt = '07:00') => { const m = /^(\d{1,2}):?(\d{2})?/.exec(String(t ?? '')); if (!m) return dflt; const h = Math.min(23, +m[1]); return `${String(h).padStart(2, '0')}:${m[2] ?? '00'}`; };

async function resolve(t: Tenant, ctx: any, x: any) {
  const warn: string[] = [...(x.unclear ?? []).map((u: string) => `Couldn’t read clearly: ${u}`)];
  const today = ctx.today; let kind = x.kind;
  const need = (label: string, found: any, raw: string) => { if (raw && !found) warn.push(`${label} “${raw}” doesn’t match anything on file.`); return found; };
  if (kind === 'field_ticket') {
    const f = x.field_ticket ?? {};
    const job = matchJob(ctx, f.job_number); const cu = (job && ctx.customers.find((c: any) => c.id === job.customer_id)) || need('Customer', matchCustomer(ctx, f.customer), f.customer);
    const unit = need('Truck', matchUnit(ctx, f.unit_no), f.unit_no);
    const prices = cu ? await priceList(t.db, cu.id) : ctx.prices;
    const date = cleanDay(f.date, today);
    const booking = job && unit ? await t.db.prepare(`SELECT id FROM bookings WHERE job_id=? AND unit_id=? AND SUBSTR(start_at,1,10)=? LIMIT 1`).bind(job.id, unit.id, date).first<any>() : null;
    const lines = (f.lines ?? []).map((l: any) => {
      const p = prices.find((p: any) => l.code && norm(p.code) === norm(l.code)) ?? prices.find((p: any) => norm(p.label) === norm(l.label)) ?? (unit && /truck|vac|hydro|pressure|picker|flush|tractor|pickup|unit|hrs?|hours?/i.test(l.label) && l.uom !== 'km' ? prices.find((p: any) => p.kind === 'equipment' && p.unit_type === unit.type) : null) ?? (/km|mileage|kilomet/i.test(l.label) ? prices.find((p: any) => p.code === 'KM') : null);
      const rate = l.rate ?? p?.rate ?? 0;
      if (!p && l.rate == null) warn.push(`No price for “${l.label}”. Set a rate before sending.`);
      return { price_item_id: p?.id ?? null, code: p?.code ?? '', label: p && p.kind === 'equipment' && unit ? `${p.label} ${unit.unit_no}` : l.label, kind: p?.kind ?? 'material', uom: l.uom || p?.uom || 'each', qty: num(l.qty), rate: num(rate), book_rate: p?.rate ?? null };
    });
    if (f.total && lines.length) { const sum = lines.reduce((s: number, l: any) => s + l.qty * l.rate, 0) * 1.05; if (Math.abs(sum - num(f.total)) > 2) warn.push(`The paper total is $${num(f.total).toFixed(2)}; the lines at price-book rates come to $${sum.toFixed(2)}.`); }
    const crew = (f.crew ?? []).map((n: string) => ({ raw: n, person: matchPerson(ctx, n) }));
    for (const c of crew) if (!c.person) warn.push(`Crew “${c.raw}” isn’t on the team list.`);
    if (!cu) warn.push('Pick the customer before creating the ticket.');
    return { kind, warn, data: { customer_id: cu?.id ?? '', customer: cu?.name ?? f.customer ?? '', job_id: job?.id ?? null, job_number: job?.number ?? f.job_number ?? '', unit_id: unit?.id ?? null, unit_no: unit?.unit_no ?? f.unit_no ?? '', booking_id: booking?.id ?? null, work_date: date, start_at: f.start_time ? `${date}T${cleanTime(f.start_time)}` : '', end_at: f.end_time ? `${date}T${cleanTime(f.end_time, '17:00')}` : '', po: str(f.po, 60), afe: str(f.afe, 60), description: str(f.description, 1500), paper_no: str(f.ticket_no, 40), signed_by: str(f.signed_by, 80), crew: crew.filter((c: any) => c.person).map((c: any) => ({ person_id: c.person.id, name: c.person.name, role: 'operator' })), lines } };
  }
  if (kind === 'supplier_invoice') {
    const f = x.supplier_invoice ?? {};
    const unit = need('Truck', matchUnit(ctx, f.unit_no), f.unit_no); const job = need('Job', matchJob(ctx, f.job_number), f.job_number);
    const total = num(f.total), gst = num(f.gst) || (total ? money(total - total / 1.05) : 0), sub = num(f.subtotal) || money(total - gst);
    if (!total) warn.push('No total found. Enter it before saving.');
    return { kind, warn, data: { vendor: str(f.vendor, 80), ref: str(f.invoice_no, 40), cost_date: cleanDay(f.date, today), category: COST_CATS.includes(f.category) ? f.category : 'other', subtotal: sub, gst, total: total || money(sub + gst), unit_id: unit?.id ?? null, unit_no: unit?.unit_no ?? f.unit_no ?? '', job_id: job?.id ?? null, job_number: job?.number ?? f.job_number ?? '', description: str(f.description, 300) } };
  }
  if (kind === 'whiteboard') {
    const f = x.whiteboard ?? {}; const date = cleanDay(f.date, today);
    const rows = (f.rows ?? []).map((r: any) => {
      const unit = matchUnit(ctx, r.unit_no); const job = matchJob(ctx, r.job_number);
      const cu = job ? ctx.customers.find((c: any) => c.id === job.customer_id) : matchCustomer(ctx, r.customer);
      const jobGuess = job ?? (cu ? ctx.jobs.find((j: any) => j.customer_id === cu.id && j.req_date === date) : null);
      const start = cleanTime(r.start_time), hours = num(r.hours) || (r.end_time ? Math.max(1, (Date.parse(`2000-01-01T${cleanTime(r.end_time, '17:00')}:00Z`) - Date.parse(`2000-01-01T${start}:00Z`)) / 3600_000) : 8);
      const crew = (r.crew ?? []).map((n: string) => ({ raw: n, person: matchPerson(ctx, n) }));
      const issues = [!unit && `truck “${r.unit_no ?? '?'}” not found`, !jobGuess && `no job for ${cu?.name ?? r.customer ?? 'this row'} on ${date}`, ...crew.filter((c: any) => !c.person).map((c: any) => `“${c.raw}” not on the team`)].filter(Boolean);
      return { unit_id: unit?.id ?? null, unit_no: unit?.unit_no ?? r.unit_no ?? '', job_id: jobGuess?.id ?? null, job_number: jobGuess?.number ?? r.job_number ?? '', customer: cu?.name ?? r.customer ?? '', site: str(r.site, 80), start_at: `${date}T${start}`, hours: Math.round(hours * 4) / 4, crew: crew.filter((c: any) => c.person).map((c: any, i: number) => ({ person_id: c.person.id, name: c.person.name, role: i === 0 ? 'operator' : 'swamper' })), note: str(r.note, 200), issues };
    });
    return { kind, warn, data: { date, rows } };
  }
  if (kind === 'work_order' || (kind === 'event' && !['time_off', 'maintenance'].includes(x.event?.type))) {
    kind = 'work_order';
    const f = x.work_order ?? {};
    const cu = need('Customer', matchCustomer(ctx, f.customer), f.customer);
    let site: any = null; let newSite: any = null;
    if (cu && f.site) { const s = norm(f.site); const all = (await t.db.prepare('SELECT id, name, lsd FROM sites WHERE customer_id=?').bind(cu.id).all<any>()).results; const lsdBits = String(f.site).match(/\d{1,2}-\d{1,2}(-\d{3}-\d{1,2}W\d)?/gi) ?? []; site = all.find(x => (x.lsd && (norm(x.lsd).includes(s) || s.includes(norm(x.lsd)))) || norm(x.name).includes(s)) ?? all.find(x => lsdBits.some(b => (x.lsd ?? '').toUpperCase().startsWith(b.toUpperCase()) || x.name.includes(b))); if (!site) { const l = parseLsd(f.site); const loc = l && await lsdLocation(l); if (l && loc) { newSite = { lsd: fmtLsd(l), name: String(f.site).replace(/\d{1,2}-\d{1,2}-\d{1,3}-\d{1,2}\s*-?W\d\s*M?/i, '').trim() || `Site ${fmtLsd(l)}`, lat: loc.lat, lon: loc.lon }; warn.push(`New site ${fmtLsd(l)} will be added for ${cu.name}, GPS from the township grid.`); } else warn.push(`Site “${f.site}” isn’t on file for ${cu.name}. Add it on the customer page, or leave it blank.`); } }
    const units = (f.units ?? []).map((u: any) => ({ type: ctx.types.find((t: any) => t.code === u.type || t.label.toLowerCase() === String(u.type).toLowerCase())?.code ?? 'vac', qty: Math.max(1, Math.min(6, Math.round(num(u.qty) || 1))) }));
    if (!cu) warn.push('Pick the customer before creating the job.');
    return { kind, warn, data: { customer_id: cu?.id ?? '', customer: cu?.name ?? f.customer ?? '', site_id: site?.id ?? '', site: site ? `${site.lsd} ${site.name}` : str(f.site, 80), title: str(f.title, 160) || 'Work request', scope: str(f.scope, 3000), req_date: cleanDay(f.date, addDays(today, 1)), req_start: cleanTime(f.start_time), hours: num(f.hours) || 8, po: str(f.po, 60), priority: f.urgent ? 'urgent' : 'normal', needs: units.length ? units : [{ type: 'vac', qty: 1 }], contact: [f.contact_name, f.contact_phone].filter(Boolean).join(' · '), new_site: newSite } };
  }
  if (kind === 'event') {
    const f = x.event ?? {};
    if (f.type === 'time_off') { const p = need('Person', matchPerson(ctx, f.person), f.person); return { kind: 'time_off', warn, data: { person_id: p?.id ?? '', person: p?.name ?? f.person ?? '', start_date: cleanDay(f.start_date, today), end_date: cleanDay(f.end_date || f.start_date, today), reason: str(f.reason, 120) || 'Time off' } }; }
    const u = need('Truck', matchUnit(ctx, f.unit_no), f.unit_no); const d = cleanDay(f.start_date, today); const st = cleanTime(f.start_time);
    return { kind: 'maintenance', warn, data: { unit_id: u?.id ?? '', unit_no: u?.unit_no ?? f.unit_no ?? '', start_at: `${d}T${st}`, hours: num(f.hours) || 8, note: str(f.reason, 200) || 'Shop' } };
  }
  return { kind: 'message', warn, data: { reply: str(x.message?.reply, 600) } };
}

export const capture = new Hono<Ctx>();

capture.post('/', async c => {
  const t = need(c, 'ops.read'); if (t.role === 'sales') throw Object.assign(new Error('Capture is for operations and office.'), { status: 403 });
  const b = await c.req.json<{ files?: string[]; text?: string; hint?: string }>();
  const files = (b.files ?? []).filter(f => /^data:(image\/(png|jpeg|webp|gif)|application\/pdf);base64,/.test(f)).slice(0, 4);
  const text = str(b.text, 6000);
  if (!files.length && !text) throw new Error('Add a photo, a PDF or paste some text.');
  if (files.reduce((s, f) => s + f.length, 0) > 9_000_000) throw new Error('Those files are too large. Try fewer pages or smaller photos.');
  const ctx = await context(t);
  const content: any[] = files.map(f => { const [, mt, data] = /^data:([^;]+);base64,(.*)$/.exec(f)!; return mt === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: mt, data } } : { type: 'image', source: { type: 'base64', media_type: mt, data } }; });
  const hint = b.hint === 'calendar' ? 'This was typed into the calendar by staff: it is an event (time off or shop day) or a job (use work_order).' : b.hint ? `The person said this is a ${b.hint}.` : '';
  content.push({ type: 'text', text: `${text ? `Text:\n"""${text}"""\n\n` : ''}${hint}\nRead it and call record. Use dates as YYYY-MM-DD; today is ${ctx.today} (${new Date(ctx.today + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })}); resolve "tomorrow", "Tuesday", "next week" from that. Times in 24h HH:MM.` });
  const system = `You read documents and messages for ${t.company.name}, an Alberta oilfield services company (vac trucks, hydrovacs, pressure trucks). Read handwriting carefully. Never invent values: leave a field out if it isn't there, and list doubtful readings in "unclear". Use the company's own names when the document clearly refers to them.
Customers: ${ctx.customers.map((x: any) => x.name).join('; ')}
Trucks: ${ctx.units.map((u: any) => `${u.unit_no} (${u.type})`).join(', ')}
Unit type codes: ${ctx.types.map((x: any) => `${x.code}=${x.label}`).join(', ')}
Crew: ${ctx.people.map((p: any) => p.name).join(', ')}
Recent and upcoming jobs: ${ctx.jobs.map((j: any) => `${j.number} ${j.customer} ${j.req_date} ${j.title}`).join(' | ').slice(0, 5000)}
Price book codes: ${ctx.prices.map((p: any) => `${p.code}=${p.label}/${p.uom}`).join(', ')}`;
  const meter = newMeter();
  const model = files.length ? 'sr-opus' : 'sr-haiku';
  const r = await claude(c.env, meter, model, { max_tokens: 4000, system: system + '\nAlways answer by calling the record tool exactly once.', tools: [TOOL], tool_choice: model === 'sr-opus' ? { type: 'auto' } : { type: 'tool', name: 'record' }, messages: [{ role: 'user', content }] });
  const x = r.content.find((p: any) => p.type === 'tool_use')?.input;
  if (!x) throw new Error('Couldn’t read that. Try a sharper photo, or paste the text.');
  const res = await resolve(t, ctx, x);
  const id = nid('cap');
  await t.db.prepare('INSERT INTO captures (id,kind,status,source,input_text,files,extracted,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, res.kind, 'review', files.some(f => f.startsWith('data:application/pdf')) ? 'pdf' : files.length ? 'photo' : 'text', text, JSON.stringify(files.slice(0, 2).filter(f => f.length < 2_500_000)), JSON.stringify(x), t.actor, nowIso()).run();
  return c.json({ id, kind: res.kind, summary: str(x.summary, 300), warnings: res.warn, data: res.data, cost: money(meter.usd * 100) / 100 });
});

capture.get('/', async c => {
  const t = need(c, 'ops.read');
  const rows = (await t.db.prepare(`SELECT id, kind, status, source, input_text, result, created_by, created_at, extracted FROM captures ${t.role === 'field' ? 'WHERE created_by=?' : ''} ORDER BY created_at DESC LIMIT 60`).bind(...(t.role === 'field' ? [t.actor] : [])).all<any>()).results;
  return c.json({ captures: rows.map(r => { let s = ''; try { s = JSON.parse(r.extracted).summary ?? ''; } catch { /* */ } const { extracted, ...rest } = r; return { ...rest, summary: s, input_text: r.input_text.slice(0, 160) }; }) });
});
capture.get('/:id/file/:n', async c => {
  const t = need(c, 'ops.read'); const r = await t.db.prepare('SELECT files FROM captures WHERE id=?').bind(c.req.param('id')).first<any>();
  const f = r ? JSON.parse(r.files)[Number(c.req.param('n'))] : null; if (!f) return c.text('Not found', 404);
  const [, mt, data] = /^data:([^;]+);base64,(.*)$/.exec(f)!;
  return new Response(Uint8Array.from(atob(data), ch => ch.charCodeAt(0)), { headers: { 'content-type': mt, 'cache-control': 'private, max-age=3600' } });
});

/** Field tickets and supplier costs are created here; jobs, bookings and time off go through their own endpoints (same role checks), then /done. */
capture.post('/:id/apply', async c => {
  const t = T(c); const db = t.db;
  const cap = await db.prepare('SELECT * FROM captures WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!cap) throw new Error('Scan not found'); if (cap.status === 'applied') throw new Error('Already created.');
  const { kind, data: d } = await c.req.json<{ kind: string; data: any }>();
  let result = '';
  if (kind === 'field_ticket') {
    need(c, 'tickets.write');
    if (!d.customer_id) throw new Error('Pick the customer.'); if (!DAY.test(d.work_date ?? '')) throw new Error('Pick the work date.');
    if (t.role === 'field' && d.job_id && !(await db.prepare('SELECT 1 FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.job_id=? AND cr.person_id=?').bind(d.job_id, t.personId).first())) throw Object.assign(new Error('Only the crew on that job can file its ticket.'), { status: 403 });
    let crew = d.crew ?? [];
    if (d.booking_id && !crew.length) crew = (await db.prepare('SELECT cr.person_id, cr.role, p.name FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=?').bind(d.booking_id).all<any>()).results;
    if (t.role === 'field' && t.personId && !crew.some((x: any) => x.person_id === t.personId)) crew.push({ person_id: t.personId, name: t.actor, role: 'operator' });
    const tk = await insertTicket(t, { ...d, start_at: HM.test(String(d.start_at).slice(11)) ? d.start_at : '', end_at: HM.test(String(d.end_at).slice(11)) ? d.end_at : '', crew, description: [d.description, d.paper_no && `Paper ticket ${d.paper_no}`].filter(Boolean).join('\n'), lines: (d.lines ?? []).map((l: any) => ({ ...l, qty: num(l.qty), rate: num(l.rate) })) });
    const files = JSON.parse(cap.files || '[]').filter((f: string) => f.startsWith('data:image/'));
    for (const f of files) await db.prepare('INSERT INTO ticket_photos (id,ticket_id,data,caption,created_at) VALUES (?,?,?,?,?)').bind(nid('tp'), tk.id, f, 'Scanned paper ticket', nowIso()).run();
    await log(db, tk.id, t.actor, 'scanned', `Read from a ${cap.source === 'pdf' ? 'PDF' : cap.source === 'photo' ? 'photo of the paper ticket' : 'message'}${d.signed_by ? `; signed on paper by ${str(d.signed_by, 80)}` : ''}`);
    result = `ticket:${tk.id}`;
  } else if (kind === 'supplier_invoice') {
    if (!['owner', 'office', 'dispatcher', 'field'].includes(t.role)) throw Object.assign(new Error('Your role can’t file costs.'), { status: 403 });
    if (!str(d.vendor)) throw new Error('Who is the vendor?'); if (!(num(d.total) > 0)) throw new Error('Enter the total.');
    const id = nid('cost');
    await db.prepare('INSERT INTO costs (id,vendor,ref,cost_date,category,subtotal,gst,total,unit_id,job_id,description,capture_id,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, str(d.vendor, 80), str(d.ref, 40), DAY.test(d.cost_date) ? d.cost_date : localToday(t.company.timezone), COST_CATS.includes(d.category) ? d.category : 'other', money(num(d.subtotal)), money(num(d.gst)), money(num(d.total)), d.unit_id || null, d.job_id || null, str(d.description, 300), cap.id, t.actor, nowIso()).run();
    await logEvent(db, { kind: 'cost', actor: t.actor, title: `$${num(d.total).toFixed(2)} ${str(d.category)} from ${str(d.vendor, 80)}${d.ref ? ` (#${str(d.ref, 40)})` : ''}`, body: str(d.description, 300), links: [['unit', d.unit_id], ['job', d.job_id]] });
    result = `cost:${id}`;
  } else throw new Error('Create this one from the review screen.');
  await db.prepare(`UPDATE captures SET status='applied', result=?, applied_at=? WHERE id=?`).bind(result, nowIso(), cap.id).run();
  return c.json({ ok: true, result });
});
capture.post('/:id/done', async c => {
  const t = need(c, 'ops.read'); const { result, discard } = await c.req.json<{ result?: string; discard?: boolean }>();
  await t.db.prepare(`UPDATE captures SET status=?, result=?, applied_at=? WHERE id=?`).bind(discard ? 'discarded' : 'applied', str(result, 300), nowIso(), c.req.param('id')).run();
  return c.json({ ok: true });
});

// Supplier costs list (owner and office): by category, truck and job.
capture.get('/costs', async c => {
  const t = need(c, 'spend');
  const rows = (await t.db.prepare(`SELECT k.*, u.unit_no, j.number job_number FROM costs k LEFT JOIN units u ON u.id=k.unit_id LEFT JOIN jobs j ON j.id=k.job_id ORDER BY k.cost_date DESC, k.created_at DESC LIMIT 300`).all<any>()).results;
  return c.json({ costs: rows, cats: COST_CATS });
});

/** A month of believable supplier costs for the demo company: fuel, parts, tires, disposal, against real trucks and jobs. */
export async function seedSampleCosts(t: Tenant) {
  const db = t.db;
  if (((await db.prepare('SELECT COUNT(*) n FROM costs').first<{ n: number }>())?.n ?? 0) > 0) return;
  const units = (await db.prepare(`SELECT id, unit_no, type FROM units WHERE status<>'retired' AND type IN ('vac','hydrovac','pressure','flushby','picker','tractor','pickup') ORDER BY unit_no`).all<any>()).results;
  const jobs = (await db.prepare(`SELECT id, number FROM jobs WHERE status IN ('complete','ticketed','invoiced') ORDER BY req_date DESC LIMIT 20`).all<any>()).results;
  if (!units.length) return;
  const today = localToday(t.company.timezone); const now = nowIso();
  const fuel = ['Esso Cardlock', 'Petro-Canada Super Pass', 'Shell Flying J', 'Federated Co-op Cardlock'];
  const rows: any[] = [];
  let k = 0;
  for (let d = 26; d >= 0; d -= 1) {
    const day = addDays(today, -d);
    for (const u of units.filter((_, i) => (i + d) % 4 === 0).slice(0, 3)) {
      const litres = u.type === 'pickup' ? 60 + (k % 30) : 260 + (k * 37) % 180; const total = money(litres * 1.629 * 1.05);
      rows.push(['fuel', fuel[k % fuel.length], `0${98000 + k}`, day, money(total / 1.05), money(total - total / 1.05), total, u.id, null, `${litres} L diesel`]); k++;
    }
  }
  const extra: [string, string, number, string][] = [['parts', 'Kenworth Edmonton', 1840.5, 'Air dryer and brake chambers'], ['tires', 'Kal Tire Drayton Valley', 3920, '4 drive tires, mount and balance'], ['repairs', 'Westcan Hydraulics', 2215.75, 'Vac pump rebuild'], ['disposal', 'Secure Energy Drayton Valley', 1368, '36 m³ produced water'], ['disposal', 'Tervita Whitecourt', 912, '24 m³ hydrovac slurry'], ['parts', 'NAPA Whitecourt', 286.4, 'Filters and DEF'], ['rental', 'United Rentals Nisku', 640, 'Light tower, 4 days'], ['repairs', 'Fountain Tire Nisku', 485, 'Windshield, PU-903']];
  extra.forEach(([cat, vendor, sub, desc], i) => { const u = units[(i * 3) % units.length]; const j = jobs[i % Math.max(1, jobs.length)]; rows.push([cat, vendor, `INV-${31200 + i * 7}`, addDays(today, -2 - i * 3), sub, money(sub * 0.05), money(sub * 1.05), cat === 'disposal' ? null : u.id, cat === 'disposal' ? j?.id ?? null : null, desc]); });
  const st = rows.map(r => db.prepare('INSERT INTO costs (id,vendor,ref,cost_date,category,subtotal,gst,total,unit_id,job_id,description,capture_id,sample,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,1,?,?)').bind(nid('cost'), r[1], r[2], r[3], r[0], r[4], r[5], r[6], r[7], r[8], r[9], 'Capture', now));
  for (let i = 0; i < st.length; i += 80) await db.batch(st.slice(i, i + 80));
}
