// CRM: who to call (ranked from public AER/Petrinex activity near the yards), the pipeline, every sales touch,
// and the weekly sales report. Numbers come from records; the AI only writes the summary of those numbers.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { logEvent } from './timeline';
import { localToday } from './sample';
import { addDays } from './rules';
import { km } from './suggest';
import { claude, newMeter } from '../ai';
import { sendEmail, shell, esc } from '../email';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const crm = new Hono<Ctx>();
const STAGES = ['prospect', 'contacted', 'meeting', 'quoted', 'won', 'lost'] as const;
const KINDS = ['call', 'email', 'meeting', 'visit', 'quote', 'note'];
const str = (v: unknown, n = 200) => String(v ?? '').trim().slice(0, n);
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const now = () => new Date().toISOString();
const RADIUS_KM = 160;

/** Ranked operators with recent activity within reach of the yards. */
async function prospects(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone); const since = addDays(today, -45);
  const yards = (await db.prepare('SELECT * FROM yards WHERE lat IS NOT NULL').all<any>()).results;
  if (!yards.length) return { yards: [], list: [] };
  const near = (lat: number, lon: number) => yards.some(y => km(y, { lat, lon }) <= RADIUS_KM);
  const bb = { s: Math.min(...yards.map(y => y.lat)) - 1.5, n: Math.max(...yards.map(y => y.lat)) + 1.5, w: Math.min(...yards.map(y => y.lon)) - 2.4, e: Math.max(...yards.map(y => y.lon)) + 2.4 };
  const [lic, sp, fac, customers, opps, touches] = await Promise.all([
    db.prepare('SELECT UPPER(licensee) op, lat, lon, issued_date d, well_name, field FROM licences WHERE issued_date>=? AND lat IS NOT NULL').bind(since).all<any>().then(r => r.results),
    db.prepare("SELECT UPPER(licensee) op, lat, lon, activity_at d, contractor||' '||rig rig, well_name FROM spuds WHERE activity_at>=? AND lat IS NOT NULL").bind(since).all<any>().then(r => r.results),
    db.prepare("SELECT UPPER(operator) op, COUNT(*) n FROM facilities WHERE status='ACTIVE' AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? GROUP BY 1 HAVING COUNT(*)>=5").bind(bb.s, bb.n, bb.w, bb.e).all<any>().then(r => r.results),
    db.prepare('SELECT id,name,UPPER(operator_key) k FROM customers').all<any>().then(r => r.results),
    db.prepare("SELECT id,stage,UPPER(operator_key) k FROM opportunities WHERE stage NOT IN ('lost')").all<any>().then(r => r.results),
    db.prepare(`SELECT o.operator_key k, MAX(a.at) last FROM sales_activities a JOIN opportunities o ON o.id=a.opportunity_id GROUP BY 1`).all<any>().then(r => r.results),
  ]);
  const m = new Map<string, any>();
  const get = (op: string) => m.get(op) ?? (m.set(op, { operator: op, licences: 0, spuds: 0, rigs: new Set<string>(), facilities: 0, latest: '', wells: [] as string[] }), m.get(op));
  for (const r of lic) if (near(r.lat, r.lon)) { const o = get(r.op); o.licences++; o.latest = r.d > o.latest ? r.d : o.latest; if (o.wells.length < 3) o.wells.push(`${r.well_name} (licensed ${r.d})`); }
  for (const r of sp) if (near(r.lat, r.lon)) { const o = get(r.op); o.spuds++; o.rigs.add(r.rig); o.latest = r.d.slice(0, 10) > o.latest ? r.d.slice(0, 10) : o.latest; if (o.wells.length < 3) o.wells.push(`${r.well_name} spudded ${r.d.slice(0, 10)} by ${r.rig}`); }
  // Facility counts use the whole box; good enough to show who already has a big installed base nearby.
  for (const f of fac) { const o = m.get(f.op); if (o) o.facilities = f.n; else if (f.n >= 60) get(f.op).facilities = f.n; }
  const list = [...m.values()].map(o => {
    const cu = customers.find(c => c.k && c.k === o.operator);
    const op = opps.find(x => x.k === o.operator);
    const score = Math.round(o.licences * 3 + o.spuds * 4 + o.rigs.size * 5 + Math.min(40, o.facilities * 0.08));
    const why = [o.spuds && `${o.spuds} well${o.spuds > 1 ? "s" : ""} spudded`, o.rigs.size && `${o.rigs.size} rig${o.rigs.size > 1 ? 's' : ''} working`, o.licences && `${o.licences} new licence${o.licences > 1 ? "s" : ""}`, o.facilities && `${o.facilities} active facilities in the area`].filter(Boolean).join(' · ');
    return { operator: o.operator, licences: o.licences, spuds: o.spuds, rigs: o.rigs.size, facilities: o.facilities, latest: o.latest, wells: o.wells, score, why, customer: cu ? { id: cu.id, name: cu.name } : null, opportunity: op ?? null, lastTouch: touches.find(x => x.k?.toUpperCase() === o.operator)?.last ?? null };
  }).filter(o => o.score > 0).sort((a, b) => b.score - a.score).slice(0, 60);
  return { yards: yards.map(y => y.name), radius: RADIUS_KM, since, list };
}

const pretty = (op: string) => op.toLowerCase().replace(/\b([a-z])/g, s => s.toUpperCase()).replace(/\b(Inc|Ltd|Corp|Ulc)\b\.?/gi, m => m[0].toUpperCase() + m.slice(1).toLowerCase()).replace(/\s+(Inc|Ltd|Corp|Ulc)\.?$/i, '').trim();

crm.get('/prospects', async c => { need(c, 'crm'); return c.json(await prospects(c.get('tenant'))); });

crm.get('/', async c => {
  const t = need(c, 'crm'); const db = t.db; const today = localToday(t.company.timezone);
  const [opps, acts] = await Promise.all([
    db.prepare(`SELECT o.*, c.name customer, (SELECT COUNT(*) FROM sales_activities a WHERE a.opportunity_id=o.id) touches, (SELECT MAX(at) FROM sales_activities a WHERE a.opportunity_id=o.id) last_touch FROM opportunities o LEFT JOIN customers c ON c.id=o.customer_id ORDER BY o.updated_at DESC`).all<any>().then(r => r.results),
    db.prepare(`SELECT a.*, o.name opp FROM sales_activities a LEFT JOIN opportunities o ON o.id=a.opportunity_id WHERE a.at >= ? ORDER BY a.at DESC LIMIT 60`).bind(addDays(today, -30)).all<any>().then(r => r.results),
  ]);
  const open = opps.filter(o => !['won', 'lost'].includes(o.stage));
  const monthStart = today.slice(0, 8) + '01';
  return c.json({
    today, stages: STAGES, opportunities: opps, activities: acts,
    stats: {
      openValue: open.reduce((n, o) => n + (o.value ?? 0), 0), open: open.length,
      wonMonth: opps.filter(o => o.stage === 'won' && (o.closed_at ?? '') >= monthStart).length,
      wonValueMonth: opps.filter(o => o.stage === 'won' && (o.closed_at ?? '') >= monthStart).reduce((n, o) => n + (o.value ?? 0), 0),
      overdue: open.filter(o => o.next_date && o.next_date < today).length,
      touchesWeek: acts.filter(a => a.at >= addDays(today, -7)).length,
    },
  });
});

crm.post('/opportunities', async c => {
  const t = need(c, 'crm'); const b = await c.req.json<any>();
  const name = str(b.name, 120) || (b.operator_key ? pretty(b.operator_key) : '');
  if (!name) throw new Error('Name the opportunity.');
  const cust = b.customer_id || (b.operator_key ? (await t.db.prepare('SELECT id FROM customers WHERE UPPER(operator_key)=?').bind(str(b.operator_key, 120).toUpperCase()).first<any>())?.id : null) || null;
  const id = nid('op');
  await t.db.prepare('INSERT INTO opportunities (id,name,customer_id,operator_key,stage,value,owner,next_step,next_date,source,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, name, cust, str(b.operator_key, 120).toUpperCase(), STAGES.includes(b.stage) ? b.stage : 'prospect', Number(b.value) || null, str(b.owner, 80) || t.actor, str(b.next_step), b.next_date || null, ['aer', 'portal', 'referral'].includes(b.source) ? b.source : 'manual', str(b.notes, 4000), now(), now()).run();
  if (cust) await logEvent(t.db, { kind: 'sales', actor: t.actor, title: `Sales opportunity opened: ${name}`, body: b.notes ? str(b.notes, 300) : '', links: [['customer', cust]] });
  return c.json({ id });
});

crm.patch('/opportunities/:id', async c => {
  const t = need(c, 'crm'); const b = await c.req.json<any>();
  const cur = await t.db.prepare('SELECT * FROM opportunities WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!cur) throw new Error('Not found');
  if (b.stage && !STAGES.includes(b.stage)) throw new Error('Unknown stage');
  const keys = ['name', 'stage', 'value', 'owner', 'next_step', 'next_date', 'lost_reason', 'notes'].filter(k => k in b);
  const closing = b.stage && ['won', 'lost'].includes(b.stage) && !['won', 'lost'].includes(cur.stage);
  if (keys.length) await t.db.prepare(`UPDATE opportunities SET ${keys.map(k => `${k}=?`).join(',')}, updated_at=?${closing ? ', closed_at=?' : ''} WHERE id=?`)
    .bind(...keys.map(k => k === 'value' ? (Number(b[k]) || null) : k === 'next_date' ? (b[k] || null) : str(b[k], 4000)), now(), ...(closing ? [now()] : []), cur.id).run();
  let customerId = cur.customer_id;
  // Won and not yet a customer: create the customer so jobs can be booked for them right away.
  if (b.stage === 'won' && !customerId) {
    customerId = 'cu-' + cur.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24) + '-' + crypto.randomUUID().slice(0, 4);
    await t.db.prepare('INSERT INTO customers (id,name,operator_key,msa_status,rate_note,billing_email,notes,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(customerId, cur.name, cur.operator_key, 'pending', '', '', `Won through the sales pipeline (${cur.owner}).`, now()).run();
    await t.db.prepare('UPDATE opportunities SET customer_id=? WHERE id=?').bind(customerId, cur.id).run();
  }
  if (b.stage && b.stage !== cur.stage) {
    await t.db.prepare('INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by") VALUES (?,?,?,?,?,?,?,?)').bind(nid('sa'), cur.id, customerId, 'note', now(), `Stage: ${cur.stage} → ${b.stage}`, b.lost_reason ? str(b.lost_reason) : '', t.actor).run();
    if (customerId) await logEvent(t.db, { kind: 'sales', actor: t.actor, title: `${cur.name}: ${b.stage === 'won' ? 'won' : b.stage === 'lost' ? 'lost' : `moved to ${b.stage}`}`, body: b.lost_reason ?? '', links: [['customer', customerId]] });
  }
  return c.json({ ok: true, customer_id: customerId });
});

crm.post('/activities', async c => {
  const t = need(c, 'crm'); const b = await c.req.json<any>();
  if (!str(b.summary)) throw new Error('What happened?');
  const opp = b.opportunity_id ? await t.db.prepare('SELECT * FROM opportunities WHERE id=?').bind(b.opportunity_id).first<any>() : null;
  const cust = opp?.customer_id ?? b.customer_id ?? null;
  await t.db.prepare('INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by") VALUES (?,?,?,?,?,?,?,?)')
    .bind(nid('sa'), opp?.id ?? null, cust, KINDS.includes(b.kind) ? b.kind : 'note', b.at || now(), str(b.summary, 2000), str(b.outcome, 300), t.actor).run();
  if (opp) await t.db.prepare('UPDATE opportunities SET updated_at=?, next_step=COALESCE(NULLIF(?,\'\'),next_step), next_date=COALESCE(?,next_date), stage=CASE WHEN stage=\'prospect\' THEN \'contacted\' ELSE stage END WHERE id=?').bind(now(), str(b.next_step), b.next_date || null, opp.id).run();
  if (cust) await logEvent(t.db, { kind: 'sales', actor: t.actor, title: `${b.kind ?? 'Note'}: ${str(b.summary, 200)}`, body: b.outcome ? `Outcome: ${str(b.outcome, 300)}` : '', links: [['customer', cust]] });
  return c.json({ ok: true });
});

// ---------------- weekly sales report ----------------
export async function weeklyNumbers(t: Tenant, end?: string) {
  const db = t.db; const to = end ?? localToday(t.company.timezone); const from = addDays(to, -7);
  const [acts, moved, created, won, lost, open] = await Promise.all([
    db.prepare(`SELECT "by", kind, COUNT(*) n FROM sales_activities WHERE at>=? AND at<? AND summary NOT LIKE 'Stage:%' GROUP BY 1,2`).bind(from, addDays(to, 1)).all<any>().then(r => r.results),
    db.prepare(`SELECT a.summary, o.name FROM sales_activities a JOIN opportunities o ON o.id=a.opportunity_id WHERE a.at>=? AND a.summary LIKE 'Stage:%'`).bind(from).all<any>().then(r => r.results),
    db.prepare(`SELECT name, source, value FROM opportunities WHERE created_at>=?`).bind(from).all<any>().then(r => r.results),
    db.prepare(`SELECT name, value FROM opportunities WHERE stage='won' AND closed_at>=?`).bind(from).all<any>().then(r => r.results),
    db.prepare(`SELECT name, lost_reason FROM opportunities WHERE stage='lost' AND closed_at>=?`).bind(from).all<any>().then(r => r.results),
    db.prepare(`SELECT stage, COUNT(*) n, COALESCE(SUM(value),0) v FROM opportunities WHERE stage NOT IN ('won','lost') GROUP BY 1`).all<any>().then(r => r.results),
  ]);
  const jobs = await db.prepare(`SELECT COUNT(*) n, COUNT(DISTINCT customer_id) customers FROM jobs WHERE req_date>=? AND req_date<? AND status<>'cancelled'`).bind(from, to).first<any>();
  const p = await prospects(t);
  return { from, to, activitiesByRep: acts, stageMoves: moved, newOpportunities: created, won, lost, openPipeline: open, jobsDone: jobs, topUncontactedProspects: p.list.filter(x => !x.customer && !x.opportunity).slice(0, 5).map(x => ({ operator: pretty(x.operator), why: x.why, latest: x.latest })) };
}
async function writeReport(env: Env, t: Tenant) {
  const n = await weeklyNumbers(t);
  const meter = newMeter();
  let text = '';
  try {
    const r = await claude(env, meter, 'sr-haiku', { max_tokens: 4000, system: 'You write the weekly sales report for an Alberta oilfield services company. Use ONLY the JSON numbers given; never invent a name, figure or event. Sections: Headline (one sentence), Pipeline, Activity by person, Won / lost, Who to call next (from topUncontactedProspects, with the reason given). Short bullets, plain words, no preamble. If a section has no data say so in one line.', messages: [{ role: 'user', content: JSON.stringify(n) }] });
    text = r.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('').trim();
  } catch (e) { text = `The AI summary is unavailable right now (${(e as Error).message.slice(0, 80)}). The numbers below are complete.`; }
  return { numbers: n, text, cost: meter.usd };
}
crm.get('/report', async c => { need(c, 'crm'); return c.json(await weeklyNumbers(c.get('tenant'))); });
crm.post('/report/write', async c => { need(c, 'crm'); return c.json(await writeReport(c.env, c.get('tenant'))); });
crm.post('/report/email', async c => {
  const t = need(c, 'crm'); const u = c.get('user');
  const r = await writeReport(c.env, t);
  await sendEmail(c.env, [u.email], `Weekly sales report · ${r.numbers.from} to ${r.numbers.to}`, shell('Weekly sales report', `<p style="white-space:pre-wrap;margin:0">${esc(r.text)}</p><p style="font-size:12px;color:#9a907b">Written by Claude Haiku 5.5 from the CRM and AER records only.</p>`), r.text);
  return c.json({ sent: u.email });
});

/** Monday morning: owners and sales get the report by email + push, when the company turns it on. */
export async function mondaySalesReport(env: Env, t: Tenant) {
  const r = await writeReport(env, t);
  const people = (await env.DB.prepare(`SELECT u.id, u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=? AND m.role IN ('owner','sales')`).bind(t.company.id).all<any>()).results;
  const { pushToUser } = await import('../push');
  for (const p of people) await Promise.allSettled([
    sendEmail(env, [p.email], `Weekly sales report · ${r.numbers.from} to ${r.numbers.to}`, shell('Weekly sales report', `<p style="white-space:pre-wrap;margin:0">${esc(r.text)}</p>`), r.text),
    pushToUser(env, p.id, { title: 'Weekly sales report', body: r.text.split('\n').find(l => l.trim())?.slice(0, 140) ?? '', url: '/sales/pipeline' }),
  ]);
}
export type { Context };

/** SAMPLE pipeline built from the real AER prospect list: invented stages, values and calls, all flagged sample. */
export async function seedSampleCrm(t: Tenant) {
  const db = t.db;
  await db.batch([db.prepare('DELETE FROM sales_activities WHERE sample=1'), db.prepare('DELETE FROM opportunities WHERE sample=1')]);
  const p = await prospects(t);
  const reps = [t.settings.presentation ? 'Sam Patel' : 'Sales (sample)', t.actor];
  const plan: [string, number, string, string][] = [['quoted', 180000, 'Send revised vac + hydrovac rates', 'Quote for winter battery program'], ['meeting', 95000, 'Lunch with production superintendent', 'Asked about hydrovac capacity in Q1'], ['contacted', 60000, 'Follow up after rig moves', 'Left voicemail with field office'], ['won', 140000, '', 'Signed MSA, first jobs next week'], ['contacted', 40000, 'Email capabilities sheet', 'Spoke to foreman at the Brazeau battery'], ['prospect', 75000, 'First call', ''], ['lost', 50000, '', 'Went with incumbent on price'], ['prospect', 30000, 'Find the right contact', '']];
  const st: D1PreparedStatement[] = [];
  const today = localToday(t.company.timezone);
  const FICT = ['Bramblewood Resources', 'Redwillow Resources', 'Saskatoon Hill Oil', 'Juniper Flats Energy', 'Owlhead Resources', 'Sweetgrass Coulee Oil', 'Thistledown Energy', 'Crocus Ridge Energy'];
  const picks = t.settings.presentation ? FICT.slice(0, plan.length).map(n => ({ operator: n.toUpperCase(), why: 'new licences and spuds near the yards' } as any)) : p.list.filter(x => !x.customer).slice(0, plan.length);
  picks.forEach((x, i) => {
    const [stage, value, next, note] = plan[i]; const id = `op-s${i}`; const created = addDays(today, -(30 - i * 3));
    st.push(db.prepare('INSERT INTO opportunities (id,name,customer_id,operator_key,stage,value,owner,next_step,next_date,source,lost_reason,notes,sample,created_at,updated_at,closed_at) VALUES (?,?,NULL,?,?,?,?,?,?,?,?,?,1,?,?,?)')
      .bind(id, t.settings.presentation ? FICT[i] : pretty(x.operator), t.settings.presentation ? '' : x.operator, stage, value, reps[i % 2], next, next ? addDays(today, (i % 4) - 1) : null, t.settings.presentation ? 'referral' : 'aer', stage === 'lost' ? 'Price' : '', t.settings.presentation ? '' : `Sample. Flagged by AER activity: ${x.why}.`, created + 'T15:00:00Z', addDays(today, -i) + 'T16:00:00Z', ['won', 'lost'].includes(stage) ? addDays(today, -2) + 'T16:00:00Z' : null));
    if (note) st.push(db.prepare('INSERT INTO sales_activities (id,opportunity_id,customer_id,kind,at,summary,outcome,"by",sample) VALUES (?,?,NULL,?,?,?,?,?,1)').bind(`sa-s${i}`, id, ['call', 'meeting', 'call', 'meeting', 'visit'][i % 5], addDays(today, -(i % 6)) + 'T17:30:00Z', note, '', reps[i % 2]));
  });
  if (st.length) await db.batch(st);
}
