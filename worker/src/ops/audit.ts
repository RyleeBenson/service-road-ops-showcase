// Audit log: who changed what and when, people and AI alike, kept in each company's own database.
// Every POST/PUT/PATCH/DELETE under /api/ops is written after it runs (with its status), plus one row per Ask
// question. Owners can read it and export it as CSV. Reads aren't logged; request bodies aren't stored.
import { Hono, type Context, type Next } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';

type Ctx = { Bindings: Env; Variables: any };
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const VERB: Record<string, string> = { POST: 'Saved', PUT: 'Updated', PATCH: 'Updated', DELETE: 'Deleted' };
const ipOf = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0].trim() || c.req.header('cf-connecting-ip') || '';

interface Row { via: string; method: string; path: string; status: number; area: string; record: string; summary: string; ip: string }
async function write(t: Tenant, u: User | undefined, r: Row) {
  await t.db.prepare('INSERT INTO audit (at,user_id,actor,role,viewing,via,method,path,status,area,record,summary,ip) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(new Date().toISOString(), u?.id ?? '', t.actor, t.role, t.viewing ?? '', r.via, r.method, r.path.slice(0, 300), r.status, r.area, r.record.slice(0, 120), r.summary.slice(0, 500), r.ip.slice(0, 64)).run()
    .catch(e => console.error('audit write failed', (e as Error).message));
}

/** Middleware for /api/ops: log every change after it runs. */
export async function auditWrites(c: Context<Ctx>, next: Next) {
  await next();
  if (!WRITE.has(c.req.method)) return;
  const path = c.req.path.replace(/^\/api\/ops/, '');
  if (path.startsWith('/audit')) return;
  const t = c.get('tenant') as Tenant | undefined; if (!t) return;
  const parts = path.split('/'), area = parts[1] ?? '', rec = parts[2] ?? '';
  const record = /^[\w.:-]+$/.test(rec) ? rec : '';
  const summary = `${VERB[c.req.method]} ${area}${record ? ' ' + record : ''}${c.res.status >= 400 ? ' (refused)' : ''}`;
  await write(t, c.get('user'), { via: 'person', method: c.req.method, path, status: c.res.status, area, record, summary, ip: ipOf(c) });
}

export const audit = new Hono<Ctx>();

/** Ask posts here after it answers: the question, the tools it used and what it cost (not the answer). */
audit.post('/ai', async c => {
  const t = c.get('tenant') as Tenant;
  const b = await c.req.json<{ question?: string; tools?: string[]; cost?: number }>().catch(() => ({} as { question?: string; tools?: string[]; cost?: number }));
  const used = b.tools?.length ? ` · used ${b.tools.slice(0, 8).join(', ')}` : '';
  const cost = b.cost ? ` · $${Number(b.cost).toFixed(4)}` : '';
  await write(t, c.get('user'), { via: 'ai', method: 'POST', path: '/api/ask', status: 200, area: 'ask', record: '', summary: `Asked: ${String(b.question ?? '').slice(0, 300)}${used}${cost}`, ip: ipOf(c) });
  return c.json({ ok: true });
});

async function rows(c: Context<Ctx>) {
  const t = need(c, 'admin');
  const from = c.req.query('from') || new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const to = c.req.query('to') || '9999';
  const who = c.req.query('who') || '', area = c.req.query('area') || '';
  return (await t.db.prepare(`SELECT id,at,actor,role,viewing,via,method,path,status,area,record,summary FROM audit WHERE at >= ? AND at < ? AND (? = '' OR actor = ?) AND (? = '' OR area = ?) ORDER BY id DESC LIMIT 5000`)
    .bind(from, to + 'T99', who, who, area, area).all<any>()).results;
}
audit.get('/', async c => c.json({ rows: await rows(c) }));
audit.get('/csv', async c => {
  const list = await rows(c);
  const cell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['time', 'who', 'role', 'viewing as', 'by', 'action', 'area', 'record', 'status', 'path'];
  const body = list.map(r => [r.at, r.actor, r.role, r.viewing, r.via, r.summary, r.area, r.record, r.status, r.path].map(cell).join(',')).join('\n');
  return new Response(`${head.join(',')}\n${body}\n`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"` } });
});
