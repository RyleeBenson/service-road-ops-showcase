// /api/ops/connect, /inbox, /spend: the plug-in layer. Each provider is one entry in REGISTRY; all of them feed
// the same tables, so the screens, reports, AI and timelines work the same whichever one a company uses.
import { Hono } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from '../ops/tenant';
import { localToday } from '../ops/sample';
import { addDays } from '../ops/rules';
import { ingestMessages, sortInbox, demoMessages, routeInbox, ensureRules } from './mail';
import { ingestTransactions, parseCardCsv, demoTransactions } from './cards';
import { refreshDemoPositions } from './gps';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
export const connect = new Hono<Ctx>();

export interface Provider { id: string; name: string; kind: 'email' | 'cards' | 'accounting' | 'telematics' | 'field'; how: 'oauth' | 'file' | 'api_key' | 'forward'; blurb: string; unlocks: string; setup: string[]; demo: boolean; live: boolean }
export const REGISTRY: Provider[] = [
  { id: 'm365', name: 'Microsoft 365 / Outlook', kind: 'email', how: 'oauth', demo: true, live: false, blurb: 'Company mailboxes (dispatch@, office@, people) read by the AI.', unlocks: 'Requests, complaints, invoices and safety reports sorted and filed against customers and jobs; inbox numbers in the morning brief.', setup: ['An admin at Pilot Field Co approves "Service Road Ops" once in Microsoft Entra (read-only mail access to the mailboxes they choose).', 'We register the app with Microsoft; publisher verification takes a few weeks, so start early.'] },
  { id: 'google', name: 'Google Workspace / Gmail', kind: 'email', how: 'oauth', demo: true, live: false, blurb: 'Same as Microsoft 365, for Gmail-based companies.', unlocks: 'Same inbox sorting and filing.', setup: ['A Workspace admin approves read-only Gmail access for chosen mailboxes.', 'Google app verification for Gmail scopes takes a few weeks.'] },
  { id: 'forward', name: 'Forwarding address', kind: 'email', how: 'forward', demo: true, live: false, blurb: 'Forward a mailbox (or individual emails) to a private address. Works with any email system.', unlocks: 'Inbox sorting without any admin approval. Good for a quick start.', setup: ['Set an auto-forward rule on dispatch@ or office@ to the private address shown here.'] },
  { id: 'wex', name: 'WEX fleet cards', kind: 'cards', how: 'file', demo: true, live: true, blurb: 'Fuel and fleet card transactions.', unlocks: 'Every charge matched to the employee, truck and job; fuel cost per truck and job; anomalies flagged.', setup: ['Export transactions as CSV from the WEX portal (Reports → Transaction detail) and upload it here. API sync once WEX grants access.'] },
  { id: 'corpay', name: 'Corpay / Fleetcor', kind: 'cards', how: 'file', demo: true, live: true, blurb: 'Fuel cards (incl. Fuelman, Comdata).', unlocks: 'Same matching and checks.', setup: ['Export transaction detail as CSV and upload.'] },
  { id: 'petropass', name: 'Petro-Pass / SuperPass', kind: 'cards', how: 'file', demo: true, live: true, blurb: 'Petro-Canada commercial fuel cards.', unlocks: 'Same matching and checks.', setup: ['Download the transaction CSV from the Petro-Pass portal and upload.'] },
  { id: 'shellfleet', name: 'Shell Fleet', kind: 'cards', how: 'file', demo: true, live: true, blurb: 'Shell fleet fuel cards.', unlocks: 'Same matching and checks.', setup: ['Export from Shell Fleet Hub as CSV and upload.'] },
  { id: 'bankcard', name: 'Bank corporate cards', kind: 'cards', how: 'file', demo: true, live: true, blurb: 'Any bank card statement (RBC, TD, ATB, Scotiabank, BMO, AMEX…).', unlocks: 'Meals, hotels, parts and supplies matched to people and jobs.', setup: ['Download the statement as CSV from online banking and upload. Columns are matched automatically.'] },
  { id: 'quickbooks', name: 'QuickBooks Online', kind: 'accounting', how: 'oauth', demo: false, live: false, blurb: 'Invoices, payments, AR.', unlocks: 'Real revenue on the owner screen, AR by customer, invoice status on jobs.', setup: ['Owner clicks Connect and approves in Intuit.'] },
  { id: 'sage', name: 'Sage', kind: 'accounting', how: 'oauth', demo: false, live: false, blurb: 'Invoices, payments, AR.', unlocks: 'Same as QuickBooks.', setup: ['Owner approves access in Sage.'] },
  { id: 'samsara', name: 'Samsara', kind: 'telematics', how: 'api_key', demo: true, live: false, blurb: 'GPS, odometer, engine hours, DVIRs.', unlocks: 'Truck locations on the map, service due by real km/hours, fuel vs distance checks.', setup: ['Create a read-only API token in Samsara and paste it here.'] },
  { id: 'geotab', name: 'Geotab', kind: 'telematics', how: 'api_key', demo: true, live: false, blurb: 'GPS, odometer, engine hours.', unlocks: 'Same as Samsara.', setup: ['Create a read-only service user and enter it here.'] },
  { id: 'motive', name: 'Motive (KeepTruckin)', kind: 'telematics', how: 'api_key', demo: true, live: false, blurb: 'GPS, hours of service, inspections.', unlocks: 'Same as Samsara, plus hours of service.', setup: ['Create an API key in Motive and paste it here.'] },
  { id: 'fieldcap', name: 'FieldCap', kind: 'field', how: 'file', demo: false, live: true, blurb: 'Field tickets and hours.', unlocks: 'Tickets on customer timelines and in the portal, revenue by customer.', setup: ['Export tickets as CSV from FieldCap and upload in Settings. API once FieldCap grants access.'] },
];

const now = () => new Date().toISOString();
async function setStatus(t: Tenant, provider: string, status: string, note = '') {
  await t.db.prepare('INSERT OR REPLACE INTO connectors (company_id,provider,status,config,last_sync,note,updated_at) VALUES (?,?,?,?,?,?,?)').bind(t.company.id, provider, status, '{}', now(), note, now()).run();
}

connect.get('/', async c => {
  const t = need(c, 'connect');
  const rows = (await t.db.prepare('SELECT * FROM connectors WHERE company_id=?').bind(t.company.id).all<any>()).results;
  const [mail, tx] = await Promise.all([
    t.db.prepare('SELECT provider, COUNT(*) n FROM messages GROUP BY 1').all<any>().then(r => r.results),
    t.db.prepare('SELECT provider, COUNT(*) n FROM card_transactions GROUP BY 1').all<any>().then(r => r.results),
  ]);
  return c.json({ providers: REGISTRY.map(p => { const r = rows.find(x => x.provider === p.id); return { ...p, status: r?.status ?? 'off', last_sync: r?.last_sync ?? null, note: r?.note ?? '' }; }), counts: { mail, tx } });
});

connect.post('/:provider/demo', async c => {
  const t = need(c, 'connect');
  const p = REGISTRY.find(x => x.id === c.req.param('provider'));
  if (!p?.demo) throw new Error('No demo for this connection.');
  const today = localToday(t.company.timezone);
  if (p.kind === 'email') {
    const [customers, jobs] = await Promise.all([
      t.db.prepare('SELECT id, name FROM customers').all<any>().then(r => r.results),
      t.db.prepare('SELECT j.number, j.customer_id, j.title, j.req_date, s.lsd FROM jobs j LEFT JOIN sites s ON s.id=j.site_id WHERE j.req_date>=? AND j.req_date<=? ORDER BY j.req_date').bind(addDays(today, -3), addDays(today, 2)).all<any>().then(r => r.results),
    ]);
    if (!customers.length) throw new Error('Load the sample data first (Settings → Sample data) so the demo emails have customers and jobs to match.');
    await t.db.prepare("DELETE FROM messages WHERE provider='demo'").run();
    await ingestMessages(t, demoMessages(t, customers, jobs, today).map(m => ({ ...m, provider: 'demo' })));
    const r = await sortInbox(c.env, t);
    await (await import('../ops/accounts')).logInboxActivities(t).catch(() => null);
    const rt = await routeInbox(c.env, t);
    await setStatus(t, p.id, 'demo', `${r.sorted} demo emails sorted, ${rt.routed} forwarded`);
    return c.json({ ok: true, ...r, ...rt });
  }
  if (p.kind === 'cards') {
    const { rows, assignments } = await demoTransactions(t);
    if (!rows.length) throw new Error('Load the sample data first so the demo charges have trucks and bookings to match.');
    await t.db.batch([t.db.prepare("DELETE FROM card_transactions WHERE provider='demo'"), t.db.prepare('DELETE FROM card_assignments WHERE sample=1'),
      ...assignments.map(a => t.db.prepare('INSERT OR REPLACE INTO card_assignments (card,person_id,unit_id,provider,sample) VALUES (?,?,NULL,?,1)').bind(a.card, a.person_id, 'demo'))]);
    const r = await ingestTransactions(t, rows);
    await setStatus(t, p.id, 'demo', `${r.added} demo charges, ${r.flagged} flagged`);
    return c.json({ ok: true, ...r });
  }
  if (p.kind === 'telematics') {
    if (!(await t.db.prepare('SELECT 1 FROM units LIMIT 1').first())) throw new Error('Load the sample data first so there are trucks to track.');
    await refreshDemoPositions(t);
    await setStatus(t, p.id, 'demo', 'Demo GPS feed from the day\'s board');
    return c.json({ ok: true });
  }
  throw new Error('No demo for this connection.');
});

connect.post('/:provider/upload', async c => {
  const t = need(c, 'connect');
  const p = REGISTRY.find(x => x.id === c.req.param('provider'));
  if (!p || p.kind !== 'cards') throw new Error('Upload works for card statements here; FieldCap uploads are in Settings.');
  const text = await c.req.text();
  if (text.length > 3_000_000) throw new Error('File too big (3 MB max).');
  const { rows, map, skipped } = parseCardCsv(text, p.id);
  if (!rows.length) throw new Error(`No transactions found. Columns seen: ${Object.values(map).join(', ') || 'none recognised'}.`);
  const r = await ingestTransactions(t, rows);
  await setStatus(t, p.id, 'connected', `Last file: ${rows.length} charges`);
  return c.json({ ...r, skipped, map });
});

connect.post('/:provider/request', async c => {
  const t = need(c, 'connect');
  const p = REGISTRY.find(x => x.id === c.req.param('provider'));
  if (!p) throw new Error('Unknown connection');
  await setStatus(t, p.id, 'off', `Requested by ${t.actor} on ${localToday(t.company.timezone)}: Service Road will send the approval link.`);
  return c.json({ ok: true });
});

connect.delete('/:provider', async c => {
  const t = need(c, 'connect');
  const p = REGISTRY.find(x => x.id === c.req.param('provider'));
  if (!p) throw new Error('Unknown connection');
  if (p.kind === 'email') await t.db.prepare("DELETE FROM messages WHERE provider='demo'").run();
  if (p.kind === 'cards') await t.db.batch([t.db.prepare("DELETE FROM card_transactions WHERE provider='demo'"), t.db.prepare('DELETE FROM card_assignments WHERE sample=1')]);
  if (p.kind === 'telematics') await t.db.prepare("DELETE FROM unit_positions WHERE source='demo'").run();
  await setStatus(t, p.id, 'off');
  return c.json({ ok: true });
});

// ---------------- inbox ----------------
connect.get('/inbox', async c => {
  const t = need(c, 'inbox');
  const rows = (await t.db.prepare(`SELECT m.*, c.name customer, j.number job_number FROM messages m LEFT JOIN customers c ON c.id=m.customer_id LEFT JOIN jobs j ON j.id=m.job_id ORDER BY m.received_at DESC LIMIT 200`).all<any>()).results;
  const open = rows.filter(r => r.state !== 'done');
  return c.json({ messages: rows, stats: { open: open.length, urgent: open.filter(r => r.urgency === 'urgent').length, needsReply: open.filter(r => r.needs_reply).length, requests: open.filter(r => r.category === 'request').length, invoices: open.filter(r => r.category === 'invoice').reduce((n, r) => n + (r.amount ?? 0), 0) } });
});
connect.patch('/inbox/:id', async c => {
  const t = need(c, 'inbox');
  const b = await c.req.json<{ state?: string; job_id?: string | null }>();
  if (b.state) await t.db.prepare('UPDATE messages SET state=? WHERE id=?').bind(b.state === 'done' ? 'done' : 'new', c.req.param('id')).run();
  if ('job_id' in b) await t.db.prepare('UPDATE messages SET job_id=? WHERE id=?').bind(b.job_id || null, c.req.param('id')).run();
  return c.json({ ok: true });
});
connect.post('/inbox/sort', async c => { const t = need(c, 'inbox'); const r = await sortInbox(c.env, t); const { logInboxActivities } = await import('../ops/accounts'); await logInboxActivities(t).catch(() => null); return c.json({ ...r, ...(await routeInbox(c.env, t)) }); });

// ---------------- inbox routing rules ----------------
connect.get('/rules', async c => {
  const t = need(c, 'inbox'); await ensureRules(t);
  const [rules, people] = await Promise.all([t.db.prepare('SELECT * FROM email_rules ORDER BY created_at, id').all<any>().then(r => r.results), t.db.prepare(`SELECT id, name FROM people WHERE status='active' ORDER BY name`).all<any>().then(r => r.results)]);
  return c.json({ rules, people });
});
connect.post('/rules', async c => {
  const t = need(c, 'connect'); const b = await c.req.json<any>();
  if (!String(b.name ?? '').trim()) throw new Error('Name the rule.');
  if (!b.forward_role && !b.forward_person) throw new Error('Choose who it goes to.');
  await t.db.prepare('INSERT INTO email_rules (id,name,match_category,match_urgency,match_text,forward_role,forward_person,email_copy,active,created_at) VALUES (?,?,?,?,?,?,?,?,1,?)')
    .bind(`er-${crypto.randomUUID().slice(0, 8)}`, String(b.name).slice(0, 120), b.match_category ?? '', b.match_urgency ?? '', String(b.match_text ?? '').slice(0, 80), b.forward_role ?? '', b.forward_person || null, b.email_copy ? 1 : 0, now()).run();
  await t.db.prepare(`UPDATE messages SET routed_to='' WHERE state<>'done'`).run();
  return c.json({ ...(await routeInbox(c.env, t)) });
});
connect.patch('/rules/:id', async c => {
  const t = need(c, 'connect'); const b = await c.req.json<any>();
  const keys = ['active', 'email_copy'].filter(k => k in b);
  if (keys.length) await t.db.prepare(`UPDATE email_rules SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...keys.map(k => b[k] ? 1 : 0), c.req.param('id')).run();
  return c.json({ ok: true });
});
connect.delete('/rules/:id', async c => { const t = need(c, 'connect'); await t.db.prepare('DELETE FROM email_rules WHERE id=?').bind(c.req.param('id')).run(); return c.json({ ok: true }); });

// ---------------- spend ----------------
connect.get('/spend', async c => {
  const t = need(c, 'spend'); const today = localToday(t.company.timezone);
  const from = c.req.query('from') ?? addDays(today, -30), to = c.req.query('to') ?? today;
  const rows = (await t.db.prepare(`SELECT x.*, p.name person, u.unit_no, j.number job_number, cu.name customer FROM card_transactions x LEFT JOIN people p ON p.id=x.person_id LEFT JOIN units u ON u.id=x.unit_id LEFT JOIN jobs j ON j.id=x.job_id LEFT JOIN customers cu ON cu.id=j.customer_id WHERE x.posted_at >= ? AND x.posted_at < ? ORDER BY x.posted_at DESC`).bind(from + 'T00:00', addDays(to, 1) + 'T00:00').all<any>()).results;
  const list = rows.map(r => ({ ...r, flags: JSON.parse(r.flags || '[]') }));
  const group = (key: (r: any) => string | null) => { const m = new Map<string, { key: string; total: number; fuel: number; litres: number; n: number; flagged: number }>(); for (const r of list) { const k = key(r) ?? 'Unmatched'; const g = m.get(k) ?? { key: k, total: 0, fuel: 0, litres: 0, n: 0, flagged: 0 }; g.total += r.amount; g.n++; if (r.category === 'fuel') { g.fuel += r.amount; g.litres += r.litres ?? 0; } if (r.flags.length && r.review === 'open') g.flagged++; m.set(k, g); } return [...m.values()].map(g => ({ ...g, total: Math.round(g.total * 100) / 100, fuel: Math.round(g.fuel * 100) / 100, litres: Math.round(g.litres) })).sort((a, b) => b.total - a.total); };
  return c.json({ from, to, transactions: list, byPerson: group(r => r.person), byUnit: group(r => r.unit_no), byJob: group(r => r.job_number ? `${r.job_number} · ${r.customer}` : null), byCategory: group(r => r.category),
    totals: { total: Math.round(list.reduce((n, r) => n + r.amount, 0) * 100) / 100, fuel: Math.round(list.filter(r => r.category === 'fuel').reduce((n, r) => n + r.amount, 0)), litres: Math.round(list.reduce((n, r) => n + (r.litres ?? 0), 0)), flagged: list.filter(r => r.flags.length && r.review === 'open').length, matchedToJob: list.length ? Math.round(list.filter(r => r.job_id).length / list.length * 100) : 0 } });
});
connect.patch('/spend/:id', async c => {
  const t = need(c, 'spend');
  const b = await c.req.json<{ review: string; note?: string }>();
  if (!['open', 'ok', 'query'].includes(b.review)) throw new Error('Unknown review state');
  await t.db.prepare('UPDATE card_transactions SET review=?, review_note=? WHERE id=?').bind(b.review, String(b.note ?? '').slice(0, 300), c.req.param('id')).run();
  return c.json({ ok: true });
});
