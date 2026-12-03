// Company records: files and notes saved once, linked to what they're about, read by the AI so they can be found
// and cited. Search covers saved records and the inbox, and every result is filtered by role on the server.
// Today search matches words; once an embeddings deployment exists (Canada East), meaning-based search slots in here.
import { Hono } from 'hono';
import type { Env } from '../env';
import { need, can, type Tenant } from './tenant';
import { putFile, isImageDataUrl, fileBase64 } from '../files';
import { claude, newMeter } from '../ai';

type Ctx = { Bindings: Env; Variables: any };
export const records = new Hono<Ctx>();
const ROLES = ['owner', 'dispatcher', 'office', 'field', 'sales', 'customer'];
const KINDS = ['document', 'photo', 'rate_sheet', 'msa', 'permit', 'certificate', 'note'];

/** Save a record. Photos are stored (blob storage when configured) and read by the AI into text. */
export async function saveRecord(env: Env, t: Tenant, r: { title: string; kind?: string; source?: string; body?: string; image?: string; job_id?: string; unit_id?: string; person_id?: string; customer_id?: string; roles?: string[]; sample?: boolean }) {
  let fileId: string | null = null, body = (r.body ?? '').slice(0, 20000);
  if (r.image) {
    if (!isImageDataUrl(r.image)) throw new Error('Send a JPEG, PNG or WebP photo under about 4 MB.');
    fileId = await putFile(env, t.db, r.image, !!r.sample);
    if (!body.trim() && !r.sample) body = await readImage(env, t, fileId).catch(() => '');
  }
  const roles = (r.roles?.length ? r.roles : ['owner', 'dispatcher', 'office']).filter(x => ROLES.includes(x));
  if (!roles.includes('owner')) roles.unshift('owner');
  const id = `doc-${crypto.randomUUID()}`;
  await t.db.prepare('INSERT INTO documents (id,title,kind,source,file_id,body,job_id,unit_id,person_id,customer_id,roles,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, r.title.slice(0, 200), KINDS.includes(r.kind ?? '') ? r.kind : (fileId ? 'photo' : 'note'), r.source ?? 'upload', fileId, body, r.job_id || null, r.unit_id || null, r.person_id || null, r.customer_id || null, roles.join(','), t.actor, r.sample ? 1 : 0, new Date().toISOString()).run();
  return { id, fileId, body };
}

async function readImage(env: Env, t: Tenant, fileId: string) {
  const f = await fileBase64(env, t.db, fileId); if (!f) return '';
  const r = await claude(env, newMeter(), 'sr-haiku', { max_tokens: 1200, messages: [{ role: 'user', content: [
    { type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } },
    { type: 'text', text: 'Write out the text in this image exactly, then one plain line saying what it is (for example "Rate sheet for Fireweed Oil & Gas, 2026"). No commentary.' }] }] });
  return (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').slice(0, 20000);
}

records.post('/', async c => {
  const t = need(c, 'jobs.write');
  const b = await c.req.json<any>();
  if (!String(b.title ?? '').trim()) return c.json({ error: 'Give it a title.' }, 400);
  try { return c.json(await saveRecord(c.env, t, b)); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

/** Search records and the inbox. q = words; job/unit/person/customer narrow it. */
export async function searchRecords(t: Tenant, q: string, f: { job?: string; unit?: string; person?: string; customer?: string } = {}, limit = 20) {
  const words = q.toLowerCase().split(/[^a-z0-9$.-]+/).filter(w => w.length > 1).slice(0, 8);
  const like = words.map(() => `(LOWER(title) LIKE ? OR LOWER(body) LIKE ?)`).join(' OR ');
  const args = words.flatMap(w => [`%${w}%`, `%${w}%`]);
  const where: string[] = [`(',' || roles || ',') LIKE ?`]; const wargs: unknown[] = [`%,${t.role},%`];
  if (like) { where.push(`(${like})`); wargs.push(...args); }
  for (const [k, col] of [['job', 'job_id'], ['unit', 'unit_id'], ['person', 'person_id'], ['customer', 'customer_id']] as const) if (f[k]) { where.push(`${col} = ?`); wargs.push(f[k]); }
  if (t.role === 'customer') { where.push('customer_id = ?'); wargs.push(t.customerId); }
  const docs = (await t.db.prepare(`SELECT id,title,kind,source,file_id,body,job_id,unit_id,person_id,customer_id,created_by,created_at FROM documents WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`).bind(...wargs).all<any>()).results;
  let mail: any[] = [];
  if (can(t.role, 'inbox') && (like || f.job || f.customer)) {
    const mw: string[] = []; const ma: unknown[] = [];
    if (like) { mw.push(`(${words.map(() => '(LOWER(subject) LIKE ? OR LOWER(body) LIKE ?)').join(' OR ')})`); ma.push(...args); }
    if (f.job) { mw.push('job_id = ?'); ma.push(f.job); }
    if (f.customer) { mw.push('customer_id = ?'); ma.push(f.customer); }
    mail = (await t.db.prepare(`SELECT id, subject AS title, 'email' AS kind, 'email' AS source, body, job_id, customer_id, from_name AS created_by, received_at AS created_at FROM messages WHERE ${mw.join(' AND ')} ORDER BY received_at DESC LIMIT 100`).bind(...ma).all<any>().catch(() => ({ results: [] as any[] }))).results;
  }
  const score = (r: any) => words.reduce((s, w) => s + (String(r.title).toLowerCase().includes(w) ? 3 : 0) + (String(r.body).toLowerCase().split(w).length - 1), 0);
  return [...docs, ...mail].map(r => ({ ...r, score: score(r), snippet: snip(r.body, words) }))
    .sort((a, b) => b.score - a.score || String(b.created_at).localeCompare(String(a.created_at))).slice(0, limit)
    .map(({ body, ...r }) => r);
}
function snip(body: string, words: string[]) {
  const s = String(body ?? ''); const low = s.toLowerCase();
  const hits = words.map(w => low.indexOf(w)).filter(x => x >= 0);
  const i = hits.length ? Math.max(0, Math.min(...hits) - 60) : 0;
  return s.slice(i, i + 240).replace(/\s+/g, ' ').trim();
}

records.get('/', async c => {
  const t = need(c, 'ops.read');
  const q = c.req.query();
  return c.json({ results: await searchRecords(t, q.q ?? '', { job: q.job, unit: q.unit, person: q.person, customer: q.customer }, 50) });
});
records.get('/:id', async c => {
  const t = need(c, 'ops.read');
  const d = await t.db.prepare(`SELECT * FROM documents WHERE id=? AND (',' || roles || ',') LIKE ?`).bind(c.req.param('id'), `%,${t.role},%`).first<any>();
  return d ? c.json(d) : c.json({ error: 'Not found or not available for your role.' }, 404);
});

/** Demo company: a handful of the paperwork a real company keeps, so search and Ask have something to find. */
export async function seedSampleRecords(t: Tenant) {
  if (((await t.db.prepare('SELECT COUNT(*) n FROM documents WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) return;
  const R: [string, string, string, Partial<Record<'customer_id' | 'unit_id' | 'job_id', string>>, string[]][] = [
    ['Fireweed Oil & Gas rate sheet 2026', 'rate_sheet', 'Agreed rates, effective January 1, 2026. Vac truck $165/h. Hydrovac $245/h. Pressure truck $185/h. Pickup with operator $95/h. Standby billed at 50% after the first hour. Mileage $2.40/km round trip. H2S monitor $45/day. Minimum 4 hours per call-out. Invoices need the AFE and the field ticket number.', { customer_id: 'cu-fireweed-oil-gas' }, ['owner', 'office', 'dispatcher']],
    ['Coldwater Ridge Energy master service agreement', 'msa', 'MSA between Coldwater Ridge Energy and Northbound Field Services. Term to December 31, 2027. Payment terms net 45. Field tickets must be signed by the Coldwater representative on site. Contractor keeps COR in good standing and WCB clearance current. Insurance: $5M general liability. Disputes on invoices raised within 30 days.', { customer_id: 'cu-coldwater-ridge-energy' }, ['owner', 'office']],
    ['Larch Hill Energy rate sheet 2026', 'rate_sheet', 'Vac truck $160/h. Hydrovac daylighting $250/h, crossings priced per crossing at $1,150. Pressure test $190/h. Standby after 1 hour at $95/h. Fuel surcharge 4%.', { customer_id: 'cu-larch-hill-energy' }, ['owner', 'office', 'dispatcher', 'sales']],
    ['HV-203 CVIP inspection certificate', 'certificate', 'Commercial Vehicle Inspection Program. Unit HV-203, Peterbilt 567. Passed. Inspection date 2026-03-14. Next due 2027-03-14. Note: boom cylinder seal weeping, monitor.', { unit_id: 'u-hv-203' }, ['owner', 'office', 'dispatcher', 'field']],
    ['Road use agreement, county road 721', 'permit', 'Road use permit for heavy loads on county road 721 between Range Road 50 and the Coldwater battery access. Valid November 1, 2026 to March 31, 2027. Road bans override this permit. Call the county 24 hours before moving over-dimensional loads.', { customer_id: 'cu-coldwater-ridge-energy' }, ['owner', 'office', 'dispatcher', 'field']],
  ];
  const now = new Date().toISOString();
  await t.db.batch(R.map(([title, kind, body, l, roles], i) => t.db.prepare('INSERT INTO documents (id,title,kind,source,file_id,body,job_id,unit_id,person_id,customer_id,roles,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)')
    .bind(`doc-sample-${i + 1}`, title, kind, 'upload', null, body, l.job_id ?? null, l.unit_id ?? null, null, l.customer_id ?? null, roles.join(','), 'Office', now)));
}
