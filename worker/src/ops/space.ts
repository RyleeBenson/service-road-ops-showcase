// The shared space: team channels (each visible to the roles that need it, with threads, photos and @mentions)
// and comment threads on every record (job, ticket, truck, customer, invoice, person). Each comment says which
// roles can read it; "customer" means the customer the record belongs to, through their portal.
import { Hono, type Context } from 'hono';
import type { Env, User } from '../env';
import { need, type Tenant } from './tenant';
import { pushToUser } from '../push';

type Ctx = { Bindings: Env; Variables: { user: User; tenant: Tenant } };
const T = (c: Context<Ctx>) => c.get('tenant');
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
export const ROLES = ['owner', 'dispatcher', 'office', 'field', 'sales'];
const ENTITIES = ['job', 'ticket', 'unit', 'customer', 'invoice', 'person', 'facility', 'site'];
const okPhoto = (p: unknown) => typeof p === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(p) && p.length < 900_000;

export const DEFAULT_CHANNELS: [string, string, string[]][] = [
  ['dispatch', 'Today’s work, changes, who’s where', ['owner', 'dispatcher', 'office', 'field']],
  ['shop', 'Trucks, repairs, parts, pre-trip defects', ['owner', 'dispatcher', 'field']],
  ['safety', 'Near misses, hazards, H2S, site alerts. Everyone sees this.', ['owner', 'dispatcher', 'office', 'field', 'sales']],
  ['office', 'Billing, payroll, customers, paperwork', ['owner', 'office', 'dispatcher']],
  ['sales', 'Leads, quotes, customer visits', ['owner', 'sales', 'office']],
  ['announcements', 'Company news from the owner and office', ['owner', 'dispatcher', 'office', 'field', 'sales']],
];
export async function ensureChannels(db: D1Database, sample = false) {
  if (((await db.prepare('SELECT COUNT(*) n FROM channels').first<{ n: number }>())?.n ?? 0) > 0) return;
  const now = nowIso();
  await db.batch(DEFAULT_CHANNELS.map(([name, d, roles], i) => db.prepare('INSERT INTO channels (id,name,description,roles,sort,sample,created_at) VALUES (?,?,?,?,?,?,?)').bind(`ch-${name}`, name, d, JSON.stringify(roles), i, sample ? 1 : 0, now)));
}

/** Company members who can be @mentioned, with their role. */
async function members(env: Env, t: Tenant) {
  return (await env.DB.prepare(`SELECT u.id, u.name, m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=? AND m.role<>'customer' AND u.name<>'' ORDER BY u.name`).bind(t.company.id).all<any>()).results;
}
/** Find @First Last / @First mentions; notify those people if they can see the place it was posted. */
async function mentions(env: Env, t: Tenant, body: string, canSee: (role: string) => boolean, title: string, url: string, fromUser: string) {
  if (!body.includes('@') || t.viewing) return [];
  const list = await members(env, t); const hit = new Set<string>();
  const low = body.toLowerCase();
  for (const m of list) {
    const full = m.name.toLowerCase(), first = full.split(' ')[0];
    if (low.includes('@' + full) || (new RegExp(`@${first.replace(/[^a-z]/g, '')}\\b`).test(low) && list.filter(x => x.name.toLowerCase().split(' ')[0] === first).length === 1)) hit.add(m.id);
  }
  if (low.includes('@everyone') && ['owner', 'office'].includes(t.role)) for (const m of list) hit.add(m.id);
  const out: string[] = [];
  for (const id of hit) { const m = list.find(x => x.id === id)!; if (id === fromUser || !canSee(m.role)) continue; await pushToUser(env, id, { title, body: body.slice(0, 120), url }).catch(() => 0); out.push(m.name); }
  return out;
}

export const space = new Hono<Ctx>();
space.use('*', async (c, next) => { const t = T(c); if (t.role === 'customer') return c.json({ error: 'Not available in the customer portal.' }, 403); await next(); });

space.get('/members', async c => c.json({ members: (await members(c.env, T(c))).map(m => ({ name: m.name, role: m.role })) }));

space.get('/channels', async c => {
  const t = T(c); const db = t.db; const u = c.get('user'); await ensureChannels(db);
  const rows = (await db.prepare('SELECT * FROM channels ORDER BY sort, name').all<any>()).results.filter(ch => t.role === 'owner' || JSON.parse(ch.roles).includes(t.role));
  const reads = new Map((await db.prepare('SELECT channel_id, last_at FROM space_reads WHERE user_id=?').bind(u.id).all<any>()).results.map(r => [r.channel_id, r.last_at]));
  const out = await Promise.all(rows.map(async ch => {
    const last = await db.prepare('SELECT author, body, created_at FROM posts WHERE channel_id=? ORDER BY created_at DESC LIMIT 1').bind(ch.id).first<any>();
    const unread = (await db.prepare('SELECT COUNT(*) n FROM posts WHERE channel_id=? AND created_at > ? AND user_id<>?').bind(ch.id, reads.get(ch.id) ?? '1970', u.id).first<{ n: number }>())?.n ?? 0;
    return { ...ch, roles: JSON.parse(ch.roles), last, unread };
  }));
  return c.json({ channels: out, can_manage: ['owner', 'office'].includes(t.role), roles: ROLES });
});
space.get('/unread', async c => {
  const t = T(c); const db = t.db; const u = c.get('user'); await ensureChannels(db);
  const chs = (await db.prepare('SELECT id, roles FROM channels').all<any>()).results.filter(ch => t.role === 'owner' || JSON.parse(ch.roles).includes(t.role)).map(x => x.id);
  if (!chs.length) return c.json({ unread: 0 });
  const r = await db.prepare(`SELECT COUNT(*) n FROM posts p LEFT JOIN space_reads r ON r.channel_id=p.channel_id AND r.user_id=? WHERE p.channel_id IN (${chs.map(() => '?').join(',')}) AND p.user_id<>? AND p.created_at > COALESCE(r.last_at, '1970')`).bind(u.id, ...chs, u.id).first<{ n: number }>();
  return c.json({ unread: r?.n ?? 0 });
});
space.post('/channels', async c => {
  const t = T(c); if (!['owner', 'office'].includes(t.role)) throw Object.assign(new Error('Only owners and office can add channels.'), { status: 403 });
  const b = await c.req.json<any>(); const name = str(b.name, 30).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  if (!name) throw new Error('Name the channel.');
  const roles = (b.roles ?? []).filter((r: string) => ROLES.includes(r)); if (!roles.includes('owner')) roles.unshift('owner');
  const id = b.id ?? `ch-${name}-${crypto.randomUUID().slice(0, 4)}`;
  if (b.id) await t.db.prepare('UPDATE channels SET name=?, description=?, roles=? WHERE id=?').bind(name, str(b.description, 160), JSON.stringify(roles), b.id).run();
  else await t.db.prepare('INSERT INTO channels (id,name,description,roles,sort,created_at) VALUES (?,?,?,?,99,?)').bind(id, name, str(b.description, 160), JSON.stringify(roles), nowIso()).run();
  return c.json({ id });
});
async function channelFor(t: Tenant, id: string) {
  const ch = await t.db.prepare('SELECT * FROM channels WHERE id=?').bind(id).first<any>();
  if (!ch || (t.role !== 'owner' && !JSON.parse(ch.roles).includes(t.role))) throw Object.assign(new Error('Channel not found'), { status: 404 });
  return { ...ch, roles: JSON.parse(ch.roles) as string[] };
}
const postOut = (p: any) => ({ ...p, photo: p.photo ? `/api/ops/space/posts/${p.id}/photo` : '' });
space.get('/channels/:id/posts', async c => {
  const t = T(c); const ch = await channelFor(t, c.req.param('id')); const before = c.req.query('before') ?? '9999';
  const rows = (await t.db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM posts r WHERE r.parent_id=p.id) replies, (SELECT MAX(created_at) FROM posts r WHERE r.parent_id=p.id) last_reply FROM posts p WHERE p.channel_id=? AND p.parent_id IS NULL AND p.created_at < ? ORDER BY p.created_at DESC LIMIT 60`).bind(ch.id, before).all<any>()).results;
  await t.db.prepare('INSERT OR REPLACE INTO space_reads (user_id,channel_id,last_at) VALUES (?,?,?)').bind(c.get('user').id, ch.id, nowIso()).run();
  return c.json({ channel: ch, posts: rows.reverse().map(postOut), me: c.get('user').id });
});
space.get('/posts/:id/thread', async c => {
  const t = T(c); const p = await t.db.prepare('SELECT * FROM posts WHERE id=?').bind(c.req.param('id')).first<any>(); if (!p) throw new Error('Not found');
  await channelFor(t, p.channel_id);
  const replies = (await t.db.prepare('SELECT * FROM posts WHERE parent_id=? ORDER BY created_at').bind(p.id).all<any>()).results;
  return c.json({ post: postOut(p), replies: replies.map(postOut) });
});
space.post('/channels/:id/posts', async c => {
  const t = T(c); const u = c.get('user'); const ch = await channelFor(t, c.req.param('id'));
  const b = await c.req.json<{ body?: string; parent_id?: string; photo?: string; link?: string }>();
  const body = str(b.body, 4000); if (!body && !okPhoto(b.photo)) throw new Error('Write something or add a photo.');
  if (ch.name === 'announcements' && !b.parent_id && !['owner', 'office'].includes(t.role)) throw Object.assign(new Error('Only the owner and office post announcements. Reply in the thread instead.'), { status: 403 });
  if (b.parent_id && !(await t.db.prepare('SELECT 1 FROM posts WHERE id=? AND channel_id=?').bind(b.parent_id, ch.id).first())) throw new Error('Thread not found');
  const id = nid('po');
  await t.db.prepare('INSERT INTO posts (id,channel_id,parent_id,user_id,author,author_role,body,photo,link,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(id, ch.id, b.parent_id || null, u.id, t.actor, t.role, body, okPhoto(b.photo) ? b.photo : '', str(b.link, 60), nowIso()).run();
  await t.db.prepare('INSERT OR REPLACE INTO space_reads (user_id,channel_id,last_at) VALUES (?,?,?)').bind(u.id, ch.id, nowIso()).run();
  const told = await mentions(c.env, t, body, r => r === 'owner' || ch.roles.includes(r), `${t.actor} in #${ch.name}`, `/team/${ch.id}${b.parent_id ? `?thread=${b.parent_id}` : ''}`, u.id);
  // Safety posts and announcements reach everyone in the channel straight away.
  if (!t.viewing && !b.parent_id && ['safety', 'announcements'].includes(ch.name)) {
    const all = (await c.env.DB.prepare(`SELECT user_id, role FROM memberships WHERE company_id=? AND role<>'customer'`).bind(t.company.id).all<any>()).results;
    for (const m of all) if (m.user_id !== u.id && ch.roles.includes(m.role)) await pushToUser(c.env, m.user_id, { title: `#${ch.name}: ${t.actor}`, body: body.slice(0, 120) || 'Photo', url: `/team/${ch.id}` }).catch(() => 0);
  }
  return c.json({ id, told });
});
space.delete('/posts/:id', async c => {
  const t = T(c); const p = await t.db.prepare('SELECT * FROM posts WHERE id=?').bind(c.req.param('id')).first<any>(); if (!p) throw new Error('Not found');
  if (p.user_id !== c.get('user').id && t.role !== 'owner') throw Object.assign(new Error('You can only remove your own posts.'), { status: 403 });
  await t.db.batch([t.db.prepare('DELETE FROM posts WHERE id=? OR parent_id=?').bind(p.id, p.id)]); return c.json({ ok: true });
});
space.get('/posts/:id/photo', async c => {
  const t = T(c); const p = await t.db.prepare('SELECT channel_id, photo FROM posts WHERE id=?').bind(c.req.param('id')).first<any>(); if (!p?.photo) return c.text('Not found', 404);
  await channelFor(t, p.channel_id); return img(p.photo);
});

// ---------- comments on records ----------
/** Can this person open the record at all? (Field: jobs/tickets they're crewed on, any truck. Sales: customers, jobs.) */
async function mayOpen(t: Tenant, entity: string, id: string) {
  if (['owner', 'dispatcher', 'office'].includes(t.role)) return true;
  // Crew notes on a facility or site (gate codes, road, hazards) are for everyone who drives there.
  if (entity === 'facility' || entity === 'site') return t.role === 'field' || t.role === 'sales';
  const db = t.db;
  if (t.role === 'customer') {
    if (entity === 'job') return !!(await db.prepare('SELECT 1 FROM jobs WHERE id=? AND customer_id=?').bind(id, t.customerId).first());
    if (entity === 'ticket') return !!(await db.prepare(`SELECT 1 FROM field_tickets WHERE id=? AND customer_id=? AND status NOT IN ('draft','void')`).bind(id, t.customerId).first());
    if (entity === 'invoice') return !!(await db.prepare(`SELECT 1 FROM invoices WHERE id=? AND customer_id=? AND status IN ('sent','paid')`).bind(id, t.customerId).first());
    return false;
  }
  if (t.role === 'field') {
    if (entity === 'unit') return true;
    if (entity === 'person') return id === t.personId;
    const jobId = entity === 'job' ? id : entity === 'ticket' ? (await db.prepare('SELECT job_id, crew FROM field_tickets WHERE id=?').bind(id).first<any>())?.job_id : null;
    if (entity === 'ticket') { const tk = await db.prepare('SELECT crew, created_by FROM field_tickets WHERE id=?').bind(id).first<any>(); if (tk && (tk.created_by === t.actor || String(tk.crew).includes(t.personId ?? '~'))) return true; }
    return !!(jobId && await db.prepare('SELECT 1 FROM crew cr JOIN bookings b ON b.id=cr.booking_id WHERE b.job_id=? AND cr.person_id=?').bind(jobId, t.personId).first());
  }
  if (t.role === 'sales') return ['customer', 'job', 'unit'].includes(entity);
  return false;
}
export const comments = new Hono<Ctx>();
const commentOut = (x: any, me: string) => ({ id: x.id, author: x.author, author_role: x.author_role, body: x.body, photo: x.photo ? `/api/ops/comments/photo/${x.id}` : '', visibility: JSON.parse(x.visibility), created_at: x.created_at, mine: x.user_id === me });
comments.get('/photo/:id', async c => {
  const t = T(c); const x = await t.db.prepare('SELECT * FROM comments WHERE id=? AND deleted=0').bind(c.req.param('id')).first<any>();
  if (!x?.photo || !(await mayOpen(t, x.entity, x.entity_id)) || !(t.role === 'owner' || JSON.parse(x.visibility).includes(t.role))) return c.text('Not found', 404);
  return img(x.photo);
});
comments.get('/:entity/:id', async c => {
  const t = T(c); const { entity, id } = c.req.param();
  if (!ENTITIES.includes(entity) || !(await mayOpen(t, entity, id))) throw Object.assign(new Error('Not found'), { status: 404 });
  const rows = (await t.db.prepare('SELECT * FROM comments WHERE entity=? AND entity_id=? AND deleted=0 ORDER BY created_at').bind(entity, id).all<any>()).results;
  const visible = rows.filter(x => t.role === 'owner' || JSON.parse(x.visibility).includes(t.role));
  return c.json({ comments: visible.map(x => commentOut(x, c.get('user').id)), role: t.role, customerCan: ['job', 'ticket', 'invoice'].includes(entity) });
});
comments.post('/:entity/:id', async c => {
  const t = T(c); const u = c.get('user'); const { entity, id } = c.req.param();
  if (!ENTITIES.includes(entity) || !(await mayOpen(t, entity, id))) throw Object.assign(new Error('Not found'), { status: 404 });
  const b = await c.req.json<{ body?: string; photo?: string; visibility?: string[] }>();
  const body = str(b.body, 3000); if (!body && !okPhoto(b.photo)) throw new Error('Write something or add a photo.');
  let vis: string[];
  if (t.role === 'customer') vis = ['owner', 'dispatcher', 'office', 'field', 'customer'];
  else {
    vis = (b.visibility ?? ['owner', 'dispatcher', 'office', 'field', 'sales']).filter(r => [...ROLES, 'customer'].includes(r));
    if (!vis.includes('owner')) vis.unshift('owner'); if (!vis.includes(t.role)) vis.push(t.role);
    if (vis.includes('customer') && !['job', 'ticket', 'invoice'].includes(entity)) vis = vis.filter(r => r !== 'customer');
  }
  const cid = nid('cm');
  await t.db.prepare('INSERT INTO comments (id,entity,entity_id,user_id,author,author_role,body,photo,visibility,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(cid, entity, id, u.id, t.actor, t.role, body, okPhoto(b.photo) ? b.photo : '', JSON.stringify(vis), nowIso()).run();
  const url = entity === 'facility' ? `/map?facility=${id}` : entity === 'site' ? `/customers` : entity === 'job' ? `/jobs/${id}` : entity === 'ticket' ? `/tickets/${id}` : entity === 'unit' ? `/fleet/${id}` : entity === 'customer' ? `/customers/${id}` : entity === 'invoice' ? `/invoices/${id}` : `/people/${id}`;
  const told = await mentions(c.env, t, body, r => vis.includes(r), `${t.actor} mentioned you`, url, u.id);
  // A customer's comment always reaches dispatch and the office.
  if (t.role === 'customer' && !t.viewing) {
    const staff = (await c.env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','dispatcher','office')`).bind(t.company.id).all<any>()).results;
    for (const s of staff) await pushToUser(c.env, s.user_id, { title: `${t.actor} commented`, body: body.slice(0, 120), url }).catch(() => 0);
  }
  return c.json({ id: cid, told });
});
comments.delete('/:id', async c => {
  const t = T(c); const x = await t.db.prepare('SELECT * FROM comments WHERE id=?').bind(c.req.param('id')).first<any>(); if (!x) throw new Error('Not found');
  if (x.user_id !== c.get('user').id && t.role !== 'owner') throw Object.assign(new Error('You can only remove your own comments.'), { status: 403 });
  await t.db.prepare('UPDATE comments SET deleted=1 WHERE id=?').bind(x.id).run(); return c.json({ ok: true });
});

function img(data: string) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(data)!;
  return new Response(Uint8Array.from(atob(m[2]), ch => ch.charCodeAt(0)), { headers: { 'content-type': m[1], 'cache-control': 'private, max-age=86400' } });
}

/** Sample conversation for the demo company. */
export async function seedSampleSpace(t: Tenant, env: Env) {
  const db = t.db; await ensureChannels(db, true);
  if (((await db.prepare('SELECT COUNT(*) n FROM posts').first<{ n: number }>())?.n ?? 0) > 0) return;
  const people = (await db.prepare(`SELECT name FROM people WHERE status<>'inactive' ORDER BY name LIMIT 6`).all<any>()).results.map(p => p.name);
  const [a, b2, c2, d] = [people[0] ?? 'Dale', people[1] ?? 'Jordan', people[2] ?? 'Garrett', people[3] ?? 'Ryan'];
  const job = await db.prepare(`SELECT id, number FROM jobs WHERE status IN ('scheduled','dispatched','on_site') ORDER BY req_date LIMIT 1`).first<any>();
  const unit = await db.prepare(`SELECT id, unit_no FROM units WHERE status='out_of_service' LIMIT 1`).first<any>() ?? await db.prepare('SELECT id, unit_no FROM units LIMIT 1').first<any>();
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const P = (ch: string, author: string, role: string, body: string, h: number, parent: string | null = null, link = '') => { const id = nid('po'); return { id, st: db.prepare('INSERT INTO posts (id,channel_id,parent_id,user_id,author,author_role,body,photo,link,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)').bind(id, `ch-${ch}`, parent, 'sample', author, role, body, '', link, ago(h)) }; };
  const s1 = P('dispatch', 'Dispatch', 'dispatcher', `Morning all. ${job ? `${job.number} moved up to 06:30, ` : ''}lease road on the 10-09 battery is soft past the cattle guard, chain up before you go in.`, 20);
  const s2 = P('dispatch', a, 'field', 'Copy. Chains on, at the gate now.', 19.5, s1.id);
  const s3 = P('dispatch', b2, 'field', 'Second load hauled, foreman wants one more after lunch. Can we stretch the booking 2 h?', 6, null, job ? `job:${job.id}` : '');
  const s4 = P('dispatch', 'Dispatch', 'dispatcher', 'Done, extended to 16:30 on the board. Put the extra hours on the ticket.', 5.6, s3.id);
  const s5 = P('shop', c2, 'field', `${unit?.unit_no ?? 'PU-903'} windshield crack is across the driver side now. Failed pre-trip, parked at the yard.`, 26, null, unit ? `unit:${unit.id}` : '');
  const s6 = P('shop', 'Shop', 'dispatcher', 'Glass booked for Monday 8am. It stays out of service until then.', 25, s5.id);
  const s7 = P('safety', d, 'field', 'Near miss: pickup came around the blind corner on the lease road at Magpie 03-22 doing about 60. Asked the foreman for a sign.', 30);
  const s8 = P('safety', 'Owner', 'owner', 'Thanks for reporting it. Everyone: 30 km/h on lease roads, no exceptions. Logged with the customer.', 29, s7.id);
  const s9 = P('office', 'Office', 'office', 'Month end Friday. Any tickets still in draft, please get them signed today.', 8);
  const s10 = P('announcements', 'Owner', 'owner', 'Welcome to the team space. Use #dispatch for the day’s work, #shop for trucks, #safety for anything that could hurt someone. @mention people to ping their phone.', 72);
  await db.batch([s1, s2, s3, s4, s5, s6, s7, s8, s9, s10].map(x => x.st));
  // A few comments on records, one visible to the customer.
  if (job) await db.batch([
    db.prepare('INSERT INTO comments (id,entity,entity_id,user_id,author,author_role,body,photo,visibility,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)').bind(nid('cm'), 'job', job.id, 'sample', 'Dispatch', 'dispatcher', 'Gate code 4417. Foreman is Rick, radio channel 3.', '', JSON.stringify(['owner', 'dispatcher', 'office', 'field']), ago(22)),
    db.prepare('INSERT INTO comments (id,entity,entity_id,user_id,author,author_role,body,photo,visibility,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)').bind(nid('cm'), 'job', job.id, 'sample', 'Dispatch', 'dispatcher', 'Crew is on the way, ETA 06:45. We’ll call when we’re at the gate.', '', JSON.stringify(['owner', 'dispatcher', 'office', 'field', 'customer']), ago(21)),
  ]);
  void env;
}
export async function clearSampleSpace(db: D1Database) {
  await db.batch([db.prepare('DELETE FROM posts WHERE sample=1'), db.prepare('DELETE FROM comments WHERE sample=1')]);
}

/** Demo: crew notes on the facilities our customers' sites sit on, so a facility page shows what drivers know. */
export async function seedSampleSiteNotes(t: Tenant) {
  const db = t.db;
  if (((await db.prepare(`SELECT COUNT(*) n FROM comments WHERE entity='facility' AND sample=1`).first<{ n: number }>())?.n ?? 0) > 0) return;
  const sites = (await db.prepare(`SELECT facility_id FROM sites WHERE facility_id IS NOT NULL AND facility_id<>'' ORDER BY name LIMIT 8`).all<any>()).results;
  if (!sites.length) return;
  const people = (await db.prepare(`SELECT name FROM people WHERE status<>'inactive' ORDER BY name LIMIT 6`).all<any>()).results.map(p => p.name);
  const who = (i: number) => people[i % Math.max(people.length, 1)] ?? 'Crew';
  const notes: [string, string, number][] = [
    ['Access: gate code 4417. Chain on the second gate, combo is on the job card.', 'field', 30],
    ['Road: soft past the cattle guard after rain. Chain up or wait for the grader.', 'field', 52],
    ['Hazard: H2S monitor by the tank farm alarms on a south wind. Muster at the lease entrance, wind sock is on the flare stack.', 'field', 75],
    ['Tip: call the operator field office before entering. They want plate and unit number.', 'dispatcher', 120],
    ['Turnaround is tight for a tandem. Back in from the east side, the west approach has a culvert.', 'field', 200],
  ];
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const vis = JSON.stringify(['owner', 'dispatcher', 'office', 'field', 'sales']);
  const st: D1PreparedStatement[] = [];
  sites.slice(0, 4).forEach((s: any, i: number) => {
    notes.slice(0, 3 + (i % 3)).forEach(([body, role, h], j) => {
      st.push(db.prepare('INSERT INTO comments (id,entity,entity_id,user_id,author,author_role,body,photo,visibility,sample,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)')
        .bind(nid('cm'), 'facility', s.facility_id, 'sample', role === 'dispatcher' ? 'Dispatch' : who(i + j), role, body, '', vis, ago(h + i * 7)));
    });
  });
  if (st.length) await db.batch(st);
}
