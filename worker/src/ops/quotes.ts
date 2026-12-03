// Quotes. Built from the price book (the customer's own rates win), sent to a customer contact with a private link,
// accepted with a typed name (signature optional) or declined with a reason, then turned into the job in one click:
// the job carries the scope, day, hours and trucks, and quoted rates that differ from the price book become that
// customer's rates, so the field tickets price the way the quote did. A prospect becomes a customer on that click.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { localToday } from './sample';
import { logEvent } from './timeline';
import { priceList, GST } from './tickets';
import { addDays } from './finance';
import { sendEmail, shell, esc } from '../email';
import { pushToUser } from '../push';
import { publicOrigin } from './calendar';
import { realInbox } from './reports';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const quotes = new Hono<Ctx>();
export const portalQuotes = new Hono<Ctx>();
export const quoteLink = new Hono<{ Bindings: Env }>();
const nowIso = () => new Date().toISOString();
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const str = (v: unknown, n = 200) => String(v ?? '').trim().slice(0, n);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = (n: number) => Math.round(n * 100) / 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const QUOTE_STATUS: Record<string, string> = { draft: 'Draft', sent: 'Waiting on customer', accepted: 'Accepted', declined: 'Declined', void: 'Void', expired: 'Expired' };
const shown = (q: any, today: string) => q.status === 'sent' && q.valid_until < today ? 'expired' : q.status;

async function nextQuoteNumber(db: D1Database) {
  const r = await db.prepare(`SELECT MAX(CAST(SUBSTR(number,3) AS INTEGER)) n FROM quotes WHERE number LIKE 'Q-%'`).first<{ n: number }>();
  return `Q-${(r?.n ?? 3000) + 1}`;
}
async function full(db: D1Database, id: string) {
  const q = await db.prepare(`SELECT q.*, COALESCE(c.name, o.name) customer, c.name customer_name, o.name opportunity, o.operator_key, s.name site, s.lsd, ct.name contact, ct.email contact_email, j.number job_number FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id LEFT JOIN opportunities o ON o.id=q.opportunity_id LEFT JOIN sites s ON s.id=q.site_id LEFT JOIN contacts ct ON ct.id=q.contact_id LEFT JOIN jobs j ON j.id=q.job_id WHERE q.id=? OR q.number=?`).bind(id, id).first<any>();
  if (!q) return null;
  const lines = (await db.prepare('SELECT * FROM quote_lines WHERE quote_id=? ORDER BY sort').bind(q.id).all<any>()).results;
  return { ...q, needs: JSON.parse(q.needs || '[]'), lines };
}
async function writeLines(db: D1Database, quoteId: string, lines: any[]) {
  const clean = (lines ?? []).slice(0, 60).map((l: any, i: number) => ({ id: nid('ql'), code: str(l.code, 30), label: str(l.label, 120) || 'Item', kind: str(l.kind, 20) || 'equipment', uom: str(l.uom, 10) || 'hr', qty: Math.max(0, num(l.qty)), rate: Math.max(0, num(l.rate)), book_rate: l.book_rate == null ? null : num(l.book_rate), price_item_id: l.price_item_id ?? null, sort: i }));
  const st: D1PreparedStatement[] = [db.prepare('DELETE FROM quote_lines WHERE quote_id=?').bind(quoteId)];
  for (const l of clean) st.push(db.prepare('INSERT INTO quote_lines (id,quote_id,price_item_id,code,label,kind,uom,qty,rate,amount,book_rate,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(l.id, quoteId, l.price_item_id, l.code, l.label, l.kind, l.uom, l.qty, l.rate, money(l.qty * l.rate), l.book_rate, l.sort));
  const sub = money(clean.reduce((n, l) => n + l.qty * l.rate, 0));
  st.push(db.prepare('UPDATE quotes SET subtotal=?, gst=?, total=?, updated_at=? WHERE id=?').bind(sub, money(sub * GST), money(sub * (1 + GST)), nowIso(), quoteId));
  await db.batch(st);
}
const publicView = (q: any, today: string) => ({ number: q.number, title: q.title, scope: q.scope, customer: q.customer, site: q.site, lsd: q.lsd, est_date: q.est_date, valid_until: q.valid_until, status: shown(q, today), status_label: QUOTE_STATUS[shown(q, today)], lines: q.lines.map((l: any) => ({ label: l.label, qty: l.qty, uom: l.uom, rate: l.rate, amount: l.amount })), subtotal: q.subtotal, gst: q.gst, total: q.total, accepted_name: q.accepted_name, accepted_at: q.accepted_at, po: q.po });

// ---------------- staff ----------------
quotes.get('/', async c => {
  const t = need(c, 'quotes'); const today = localToday(t.company.timezone);
  const rows = (await t.db.prepare(`SELECT q.id, q.number, q.title, q.status, q.total, q.valid_until, q.est_date, q.sent_at, q.accepted_at, q.job_id, q.customer_id, q.opportunity_id, q.created_by, q.created_at, COALESCE(c.name, o.name) customer, j.number job_number FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id LEFT JOIN opportunities o ON o.id=q.opportunity_id LEFT JOIN jobs j ON j.id=q.job_id ${c.req.query('customer') ? 'WHERE q.customer_id=?' : ''} ORDER BY q.created_at DESC LIMIT 300`).bind(...(c.req.query('customer') ? [c.req.query('customer')] : [])).all<any>()).results;
  const list = rows.map(q => ({ ...q, status: shown(q, today), status_label: QUOTE_STATUS[shown(q, today)] }));
  const sum = (s: string) => list.filter(q => q.status === s).reduce((n, q) => n + q.total, 0);
  return c.json({ today, quotes: list, totals: { waiting: money(sum('sent')), accepted_not_booked: money(list.filter(q => q.status === 'accepted' && !q.job_id).reduce((n, q) => n + q.total, 0)), won_90: money(list.filter(q => q.status === 'accepted' && q.accepted_at >= addDays(today, -90)).reduce((n, q) => n + q.total, 0)) } });
});
quotes.get('/:id', async c => {
  const t = need(c, 'quotes'); const today = localToday(t.company.timezone);
  const q = await full(t.db, c.req.param('id')); if (!q) throw Object.assign(new Error('Quote not found'), { status: 404 });
  const book = await priceList(t.db, q.customer_id ?? '');
  const sites = q.customer_id ? (await t.db.prepare('SELECT id, name, lsd FROM sites WHERE customer_id=? ORDER BY name').bind(q.customer_id).all<any>()).results : [];
  const contacts = (await t.db.prepare(`SELECT id, name, role, email FROM contacts WHERE ${q.customer_id ? 'customer_id=?' : 'opportunity_id=?'} ORDER BY name`).bind(q.customer_id ?? q.opportunity_id ?? '').all<any>()).results;
  return c.json({ ...q, status: shown(q, today), status_label: QUOTE_STATUS[shown(q, today)], link: q.approval_token ? `${publicOrigin(c.req.url)}/q/${encodeURIComponent(q.approval_token)}` : null, book, sites, contacts, today });
});
quotes.post('/', async c => {
  const t = need(c, 'quotes'); const db = t.db; const today = localToday(t.company.timezone);
  const b = await c.req.json<any>();
  let customer = b.customer_id || null, opp = b.opportunity_id || null;
  if (customer && !(await db.prepare('SELECT 1 FROM customers WHERE id=?').bind(customer).first())) throw new Error('Unknown customer.');
  if (opp) { const o = await db.prepare('SELECT id, customer_id FROM opportunities WHERE id=?').bind(opp).first<any>(); if (!o) throw new Error('Unknown deal.'); customer ||= o.customer_id; }
  if (!customer && !opp) throw new Error('Pick the customer or deal.');
  const id = nid('qt'); const number = await nextQuoteNumber(db); const now = nowIso();
  await db.prepare(`INSERT INTO quotes (id,number,customer_id,opportunity_id,site_id,contact_id,title,scope,est_date,hours,needs,valid_until,status,notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`)
    .bind(id, number, customer, opp, b.site_id || null, b.contact_id || null, str(b.title, 160) || 'Quote', str(b.scope, 4000), DAY.test(b.est_date ?? '') ? b.est_date : '', Math.min(24, Math.max(1, num(b.hours) || 8)), JSON.stringify(Array.isArray(b.needs) ? b.needs : []), DAY.test(b.valid_until ?? '') ? b.valid_until : addDays(today, 30), str(b.notes, 2000), t.actor, now, now).run();
  // Start with the main equipment line(s) from the price book when the trucks are known.
  let lines = Array.isArray(b.lines) ? b.lines : [];
  if (!lines.length && Array.isArray(b.needs) && b.needs.length) {
    const book = await priceList(db, customer ?? '');
    for (const n of b.needs) { const p = book.find((x: any) => x.kind === 'equipment' && x.unit_type === n.type && x.uom === 'hr'); if (p) lines.push({ price_item_id: p.id, code: p.code, label: p.label, kind: p.kind, uom: p.uom, qty: (num(n.qty) || 1) * (num(b.hours) || 8), rate: p.rate, book_rate: p.rate }); }
  }
  await writeLines(db, id, lines);
  await logEvent(db, { kind: 'quote', actor: t.actor, title: `Quote ${number} started: ${str(b.title, 160)}`, links: customer ? [['customer', customer]] : [] });
  return c.json({ id, number });
});
quotes.patch('/:id', async c => {
  const t = need(c, 'quotes'); const db = t.db;
  const q = await full(db, c.req.param('id')); if (!q) throw new Error('Quote not found');
  if (!['draft', 'sent'].includes(q.status)) throw new Error(`This quote is ${QUOTE_STATUS[q.status].toLowerCase()}; make a new one to change it.`);
  const b = await c.req.json<any>();
  const v = { title: 'title' in b ? str(b.title, 160) || q.title : q.title, scope: 'scope' in b ? str(b.scope, 4000) : q.scope, est_date: DAY.test(b.est_date ?? '') ? b.est_date : 'est_date' in b ? '' : q.est_date, hours: 'hours' in b ? Math.min(24, Math.max(1, num(b.hours) || 8)) : q.hours, needs: Array.isArray(b.needs) ? JSON.stringify(b.needs) : JSON.stringify(q.needs), valid_until: DAY.test(b.valid_until ?? '') ? b.valid_until : q.valid_until, site_id: 'site_id' in b ? b.site_id || null : q.site_id, contact_id: 'contact_id' in b ? b.contact_id || null : q.contact_id, notes: 'notes' in b ? str(b.notes, 2000) : q.notes };
  await db.prepare('UPDATE quotes SET title=?, scope=?, est_date=?, hours=?, needs=?, valid_until=?, site_id=?, contact_id=?, notes=?, updated_at=? WHERE id=?').bind(v.title, v.scope, v.est_date, v.hours, v.needs, v.valid_until, v.site_id, v.contact_id, v.notes, nowIso(), q.id).run();
  if (Array.isArray(b.lines)) await writeLines(db, q.id, b.lines);
  return c.json({ ok: true });
});
/** Send to the contact: a private link by email (and in the portal for customers). Reserved/test addresses get the link to copy instead. */
quotes.post('/:id/send', async c => {
  const t = need(c, 'quotes'); const db = t.db;
  const q = await full(db, c.req.param('id')); if (!q) throw new Error('Quote not found');
  if (!['draft', 'sent'].includes(q.status)) throw new Error(`This quote is ${QUOTE_STATUS[q.status].toLowerCase()}.`);
  if (!q.lines.length || q.total <= 0) throw new Error('Add at least one priced line first.');
  const b = await c.req.json<{ to?: string }>().catch(() => ({} as any));
  const to = str(b.to || q.contact_email, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('Pick a contact with an email address, or type one.');
  const token = q.approval_token || `${t.company.id}~${crypto.randomUUID().replace(/-/g, '')}`;
  await db.prepare(`UPDATE quotes SET status='sent', approval_token=?, sent_to=?, sent_at=?, updated_at=? WHERE id=?`).bind(token, to, nowIso(), nowIso(), q.id).run();
  const link = `${publicOrigin(c.req.url)}/q/${encodeURIComponent(token)}`;
  let emailed = false;
  if (realInbox(to) && !t.viewing) {
    const rows = q.lines.map((l: any) => `<tr><td style="padding:4px 0">${esc(l.label)}</td><td style="padding:4px 8px;color:#7a705c">${l.qty} ${esc(l.uom)} × $${l.rate.toFixed(2)}</td><td style="padding:4px 0;text-align:right">$${l.amount.toFixed(2)}</td></tr>`).join('');
    await sendEmail(c.env, [to], `Quote ${q.number} from ${t.company.name}: ${q.title}`, shell(`Quote ${q.number}`, `<p style="margin:0 0 10px"><b>${esc(q.title)}</b>${q.site ? ` · ${esc(q.site)}${q.lsd ? ` (${esc(q.lsd)})` : ''}` : ''}</p>${q.scope ? `<p style="white-space:pre-wrap;margin:0 0 12px">${esc(q.scope)}</p>` : ''}<table width="100%" style="font-size:14px">${rows}<tr><td colspan="2" style="padding-top:8px">GST 5%</td><td style="text-align:right;padding-top:8px">$${q.gst.toFixed(2)}</td></tr><tr><td colspan="2"><b>Total</b></td><td style="text-align:right"><b>$${q.total.toFixed(2)}</b></td></tr></table><p style="margin:16px 0"><a href="${link}" style="background:#17171a;color:#fff;padding:10px 16px;border-radius:7px;text-decoration:none">Review and accept</a></p><p style="font-size:12px;color:#7a705c">Valid until ${esc(q.valid_until)}.</p>`), `Quote ${q.number}: ${q.title}\nTotal $${q.total.toFixed(2)} incl. GST\nReview and accept: ${link}\nValid until ${q.valid_until}`);
    emailed = true;
  }
  if (q.opportunity_id) await db.prepare(`UPDATE opportunities SET stage=CASE WHEN stage IN ('prospect','contacted','meeting') THEN 'quoted' ELSE stage END, value=COALESCE(value, ?), updated_at=? WHERE id=?`).bind(q.subtotal, nowIso(), q.opportunity_id).run();
  await db.prepare(`INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by",sample,contact_id,message_id,auto) VALUES (?,?,?,'quote',?,?,?,?,0,?,NULL,0)`).bind(nid('sa'), q.opportunity_id, q.customer_id, nowIso(), `Quote ${q.number} sent: ${q.title} ($${q.total.toFixed(2)} incl. GST)`, emailed ? `Emailed to ${to}` : 'Link ready to share', t.actor, q.contact_id).run();
  await logEvent(db, { kind: 'quote', actor: t.actor, title: `Quote ${q.number} sent to ${to}`, body: `$${q.total.toFixed(2)} incl. GST · valid until ${q.valid_until}`, links: q.customer_id ? [['customer', q.customer_id]] : [] });
  return c.json({ ok: true, link, emailed, to });
});
quotes.post('/:id/status', async c => {
  const t = need(c, 'quotes'); const db = t.db;
  const q = await full(db, c.req.param('id')); if (!q) throw new Error('Quote not found');
  const b = await c.req.json<{ status: string; name?: string; reason?: string }>();
  if (b.status === 'void') { if (q.job_id) throw new Error('A job was made from this quote.'); await db.prepare(`UPDATE quotes SET status='void', updated_at=? WHERE id=?`).bind(nowIso(), q.id).run(); }
  else if (b.status === 'accepted') { if (q.status !== 'sent') throw new Error('Only a sent quote can be accepted.'); await accept(db, q, str(b.name, 80) || 'Accepted by phone', '', 'office', t.actor); }
  else if (b.status === 'declined') { if (q.status !== 'sent') throw new Error('Only a sent quote can be declined.'); await decline(db, q, str(b.reason, 500) || 'No reason given', t.actor); }
  else throw new Error('Unknown status');
  return c.json({ ok: true });
});
async function accept(db: D1Database, q: any, name: string, sig: string, via: string, actor: string, po = '') {
  if (sig && (!/^data:image\/(png|jpeg);base64,/.test(sig) || sig.length > 300_000)) throw new Error('Bad signature image.');
  await db.prepare(`UPDATE quotes SET status='accepted', accepted_name=?, signature=?, accepted_at=?, accepted_via=?, po=?, updated_at=? WHERE id=?`).bind(name, sig, nowIso(), via, str(po, 60), nowIso(), q.id).run();
  if (q.opportunity_id) await db.prepare(`UPDATE opportunities SET stage='won', closed_at=?, updated_at=? WHERE id=? AND stage<>'won'`).bind(nowIso(), nowIso(), q.opportunity_id).run();
  await db.prepare(`INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by",sample,contact_id,message_id,auto) VALUES (?,?,?,'quote',?,?,?,?,0,?,NULL,1)`).bind(nid('sa'), q.opportunity_id, q.customer_id, nowIso(), `Quote ${q.number} accepted by ${name}`, via === 'email' ? 'Accepted from the emailed link' : via === 'portal' ? 'Accepted in the portal' : 'Recorded by the office', actor, q.contact_id).run();
  await logEvent(db, { kind: 'quote', actor, title: `Quote ${q.number} accepted by ${name}`, body: `$${Number(q.total).toFixed(2)} incl. GST${po ? ` · PO ${po}` : ''}`, links: q.customer_id ? [['customer', q.customer_id]] : [] });
}
async function decline(db: D1Database, q: any, reason: string, actor: string) {
  await db.prepare(`UPDATE quotes SET status='declined', decline_reason=?, updated_at=? WHERE id=?`).bind(reason, nowIso(), q.id).run();
  await logEvent(db, { kind: 'quote', actor, title: `Quote ${q.number} declined`, body: reason, links: q.customer_id ? [['customer', q.customer_id]] : [] });
}
/** Click two: the accepted quote becomes the job, and its rates become the customer's. */
quotes.post('/:id/job', async c => {
  const t = need(c, 'jobs.write'); const db = t.db; const today = localToday(t.company.timezone);
  const q = await full(db, c.req.param('id')); if (!q) throw new Error('Quote not found');
  if (q.status !== 'accepted') throw new Error('The customer hasn’t accepted this quote yet.');
  if (q.job_id) return c.json({ job_id: q.job_id, already: true });
  let customer = q.customer_id;
  if (!customer) {   // a prospect: becomes a customer now
    const o = await db.prepare('SELECT * FROM opportunities WHERE id=?').bind(q.opportunity_id).first<any>();
    customer = `cu-${String(o.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${crypto.randomUUID().slice(0, 4)}`;
    await db.prepare(`INSERT INTO customers (id,name,operator_key,msa_status,rate_note,billing_email,notes,created_at) VALUES (?,?,?,'none','','',?,?)`).bind(customer, o.name, o.operator_key ?? '', `Won from quote ${q.number}.`, nowIso()).run();
    await db.batch([db.prepare('UPDATE opportunities SET customer_id=? WHERE id=?').bind(customer, o.id), db.prepare('UPDATE quotes SET customer_id=? WHERE id=?').bind(customer, q.id), db.prepare('UPDATE contacts SET customer_id=? WHERE opportunity_id=?').bind(customer, o.id)]);
    await logEvent(db, { kind: 'created', actor: t.actor, title: `${o.name} is now a customer (quote ${q.number} accepted)`, links: [['customer', customer]] });
  }
  // Quoted rates that differ from the price book become this customer's rates.
  const book = await priceList(db, customer);
  const st: D1PreparedStatement[] = []; const changed: string[] = [];
  for (const l of q.lines) {
    if (!l.code) continue;
    const cur = book.find((p: any) => p.code === l.code);
    if (cur && Math.abs(cur.rate - l.rate) < 0.005) continue;
    st.push(db.prepare(`DELETE FROM price_items WHERE customer_id=? AND code=?`).bind(customer, l.code));
    st.push(db.prepare('INSERT INTO price_items (id,customer_id,code,label,kind,unit_type,uom,rate,active,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,0,?)').bind(nid('pi'), customer, l.code, `${l.label} (quote ${q.number})`, l.kind, cur?.unit_type ?? '', l.uom, l.rate, nowIso()));
    changed.push(`${l.code} $${l.rate}`);
  }
  if (st.length) await db.batch(st);
  const r = await db.prepare(`SELECT MAX(CAST(SUBSTR(number,3) AS INTEGER)) n FROM jobs WHERE number LIKE 'J-%'`).first<{ n: number }>();
  const number = `J-${(r?.n ?? 24000) + 1}`; const jid = `j-${crypto.randomUUID().slice(0, 8)}`; const now = nowIso();
  const needs = q.needs.length ? q.needs : [{ type: 'vac', qty: 1 }];
  await db.prepare(`INSERT INTO jobs (id,number,customer_id,site_id,title,scope,status,priority,req_date,req_start,hours,needs,crew_size,contact_id,po,notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,'requested','normal',?,'07:00',?,?,1,?,?,?,?,?,?)`)
    .bind(jid, number, customer, q.site_id, q.title, q.scope, q.est_date && q.est_date >= today ? q.est_date : addDays(today, 1), q.hours, JSON.stringify(needs), q.contact_id, q.po, `From quote ${q.number}, accepted by ${q.accepted_name}.`, t.actor, now, now).run();
  await db.prepare('UPDATE quotes SET job_id=?, updated_at=? WHERE id=?').bind(jid, now, q.id).run();
  await logEvent(db, { kind: 'created', actor: t.actor, title: `${number} made from quote ${q.number}: ${q.title}`, body: changed.length ? `Customer rates set from the quote: ${changed.join(', ')}` : 'Price book rates unchanged', links: [['job', jid], ['customer', customer], ['site', q.site_id]] });
  return c.json({ job_id: jid, number, rates: changed });
});

// ---------------- customer portal ----------------
portalQuotes.get('/', async c => {
  const t = need(c, 'portal'); const today = localToday(t.company.timezone);
  const rows = (await t.db.prepare(`SELECT id FROM quotes WHERE customer_id=? AND status IN ('sent','accepted','declined') ORDER BY created_at DESC LIMIT 40`).bind(t.customerId).all<any>()).results;
  const out = []; for (const r of rows) { const q = await full(t.db, r.id); if (q) out.push({ id: q.id, ...publicView(q, today) }); }
  return c.json({ quotes: out });
});
portalQuotes.post('/:id/accept', async c => {
  const t = need(c, 'portal'); const today = localToday(t.company.timezone);
  const q = await full(t.db, c.req.param('id')); if (!q || q.customer_id !== t.customerId) throw Object.assign(new Error('Quote not found'), { status: 404 });
  if (shown(q, today) !== 'sent') throw new Error(`This quote is ${QUOTE_STATUS[shown(q, today)].toLowerCase()}.`);
  const b = await c.req.json<{ name?: string; data?: string; po?: string }>();
  await accept(t.db, q, str(b.name, 80) || t.actor, b.data ?? '', 'portal', t.actor, b.po ?? '');
  await tell(c.env, t.company.id, `Quote ${q.number} accepted`, `${q.customer} · ${str(b.name, 40) || t.actor}`, `/quotes/${q.id}`);
  return c.json({ ok: true });
});

// ---------------- public link (no sign-in; the token is the key) ----------------
async function byToken(env: Env, token: string) {
  const [companyId] = token.split('~');
  if (!companyId || token.length < 30) throw Object.assign(new Error('This link isn’t valid.'), { status: 404 });
  const co = await env.DB.prepare('SELECT id, name, timezone, db_binding FROM companies WHERE id=?').bind(companyId).first<any>();
  const db: D1Database | undefined = co ? companyDb(env, co.db_binding) : undefined;
  if (!db) throw Object.assign(new Error('This link isn’t valid.'), { status: 404 });
  const row = await db.prepare('SELECT id FROM quotes WHERE approval_token=?').bind(token).first<any>();
  if (!row) throw Object.assign(new Error('This quote link has expired or was replaced.'), { status: 404 });
  return { db, co, q: (await full(db, row.id))! };
}
async function tell(env: Env, companyId: string, title: string, body: string, url: string) {
  const rows = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','office','sales')`).bind(companyId).all<any>()).results;
  for (const r of rows) await pushToUser(env, r.user_id, { title, body, url }).catch(() => 0);
}
quoteLink.onError((e, c) => c.json({ error: e.message }, ((e as any).status ?? 400) as any));
quoteLink.get('/:token', async c => { const { co, q } = await byToken(c.env, c.req.param('token')); return c.json({ company: co.name, quote: publicView(q, localToday(co.timezone)) }); });
quoteLink.post('/:token', async c => {
  const { db, co, q } = await byToken(c.env, c.req.param('token'));
  if (shown(q, localToday(co.timezone)) !== 'sent') throw new Error(`This quote is ${QUOTE_STATUS[shown(q, localToday(co.timezone))].toLowerCase()}.`);
  const b = await c.req.json<{ decision: 'accept' | 'decline'; name: string; reason?: string; data?: string; po?: string }>();
  const name = str(b.name, 80); if (!name) throw new Error('Type your name.');
  const who = `${name} (${q.sent_to || 'email link'})`;
  if (b.decision === 'decline') await decline(db, q, str(b.reason, 500) || 'No reason given', who);
  else await accept(db, q, name, b.data ?? '', 'email', who, b.po ?? '');
  await tell(c.env, co.id, `Quote ${q.number} ${b.decision === 'decline' ? 'declined' : 'accepted'}`, `${q.customer} · ${name}`, `/quotes/${q.id}`);
  return c.json({ ok: true });
});

/** For Home and Ask: quotes waiting, accepted but not booked, expiring this week. */
export async function quoteFacts(t: Tenant) {
  const today = localToday(t.company.timezone);
  const rows = (await t.db.prepare(`SELECT q.id, q.number, q.title, q.status, q.total, q.valid_until, q.sent_at, q.job_id, COALESCE(c.name, o.name) customer FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id LEFT JOIN opportunities o ON o.id=q.opportunity_id WHERE q.status IN ('sent','accepted')`).all<any>().catch(() => ({ results: [] as any[] }))).results;
  return {
    acceptedNotBooked: rows.filter(q => q.status === 'accepted' && !q.job_id).map(q => ({ id: q.id, number: q.number, customer: q.customer, title: q.title, total: q.total })),
    waiting: rows.filter(q => q.status === 'sent' && q.valid_until >= today).length,
    waitingValue: money(rows.filter(q => q.status === 'sent' && q.valid_until >= today).reduce((n, q) => n + q.total, 0)),
    expiringSoon: rows.filter(q => q.status === 'sent' && q.valid_until >= today && q.valid_until <= addDays(today, 7)).map(q => ({ id: q.id, number: q.number, customer: q.customer, valid_until: q.valid_until })),
  };
}

// ---------------- demo ----------------
export async function seedSampleQuotes(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  if (((await db.prepare('SELECT COUNT(*) n FROM quotes WHERE sample=1').first<{ n: number }>().catch(() => null))?.n ?? 0) > 0) return;
  const custs = (await db.prepare(`SELECT c.id, c.name FROM customers c WHERE c.sample=1 ORDER BY c.name`).all<any>()).results;
  const opp = await db.prepare(`SELECT id, name FROM opportunities WHERE customer_id IS NULL AND stage IN ('prospect','contacted','meeting') ORDER BY value DESC LIMIT 1`).first<any>();
  if (!custs.length) return;
  const pick = (n: string) => custs.find((c: any) => c.name.startsWith(n)) ?? custs[0];
  const site = async (cid: string) => (await db.prepare('SELECT id FROM sites WHERE customer_id=? LIMIT 1').bind(cid).first<any>())?.id ?? null;
  const contact = async (cid: string) => (await db.prepare(`SELECT id, email FROM contacts WHERE customer_id=? AND email<>'' ORDER BY role LIMIT 1`).bind(cid).first<any>());
  const mk = async (cust: any, oppId: string | null, title: string, scope: string, needs: any[], hours: number, lines: [string, number][], status: string, age: number) => {
    const id = `qt-s${title.length}${age}`; const number = await nextQuoteNumber(db); const ct = cust ? await contact(cust.id) : null;
    const created = addDays(today, -age) + 'T16:00:00.000Z';
    await db.prepare(`INSERT INTO quotes (id,number,customer_id,opportunity_id,site_id,contact_id,title,scope,est_date,hours,needs,valid_until,status,approval_token,sent_to,sent_at,accepted_name,accepted_at,accepted_via,po,sample,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,'Sam (sales)',?,?)`)
      .bind(id, number, cust?.id ?? null, oppId, cust ? await site(cust.id) : null, ct?.id ?? null, title, scope, addDays(today, 6), hours, JSON.stringify(needs), addDays(today, 30 - age), status, status === 'draft' ? null : `${t.company.id}~${crypto.randomUUID().replace(/-/g, '')}`, status === 'draft' ? '' : ct?.email ?? 'procurement@prospect.example', status === 'draft' ? '' : created, status === 'accepted' ? 'Priya Natarajan' : '', status === 'accepted' ? addDays(today, -1) + 'T18:20:00.000Z' : '', status === 'accepted' ? 'email' : '', status === 'accepted' ? 'PO-77310' : '', created, created).run();
    const book = await priceList(db, cust?.id ?? '');
    await writeLines(db, id, lines.map(([code, qty]) => { const p = book.find((x: any) => x.code === code); return { price_item_id: p?.id, code, label: p?.label ?? code, kind: p?.kind, uom: p?.uom, qty, rate: code === 'VAC' && status === 'accepted' ? (p?.rate ?? 0) - 10 : p?.rate ?? 0, book_rate: p?.rate }; }));
  };
  await mk(pick('Larch'), null, 'Hydrovac daylighting, 6 pipeline crossings', 'Daylight 6 crossings along the new gathering line, 2 m depth, locates by the customer. Includes disposal of slurry at an approved facility.', [{ type: 'hydrovac', qty: 1 }], 10, [['HYDROVAC', 20], ['KM', 360], ['DISPOSAL', 24], ['H2S', 2]], 'sent', 2);
  await mk(pick('Bluestem'), null, 'Winter tank cleanout program, 3 batteries', 'Cleanouts at three batteries in January before breakup: vac truck with swamper, 2 days per battery.', [{ type: 'vac', qty: 1 }], 10, [['VAC', 60], ['SWAMPER', 60], ['KM', 540], ['DISPOSAL', 90]], 'accepted', 4);
  await mk(pick('Wolf'), null, 'Flush-by on 4 wells', 'Flush-by unit and operator, one well per day.', [{ type: 'flushby', qty: 1 }], 9, [['FLUSHBY', 36], ['KM', 400]], 'draft', 0);
  if (opp) await mk(null, opp.id, `Pressure testing for ${opp.name}`, 'Pressure test new flowlines ahead of tie-in.', [{ type: 'pressure', qty: 1 }], 8, [['PRESSURE', 16], ['KM', 240]], 'sent', 6);
}
export async function clearSampleQuotes(db: D1Database) {
  await db.batch([db.prepare('DELETE FROM quote_lines WHERE quote_id IN (SELECT id FROM quotes WHERE sample=1)'), db.prepare('DELETE FROM quotes WHERE sample=1')]);
}
void (null as unknown as Context<Ctx>);
