// Load lists and the accept flow. Dispatch books a truck and crew; the load list fills in from each person's usual kit
// and dispatch adds more (another truck or trailer, tagged equipment, parts). Each crew member gets the job and the
// list by text and push. When they accept (in the app, or by replying YES), the extra trucks are booked onto the job,
// the equipment is checked out to them for the job, parts move from the shelf onto the truck, the job timeline records
// it, and a confirmation goes out: "Going out: … Reply to make changes, no reply needed if this is right." A reply with
// changes lands on the job thread and reaches dispatch.
import { Hono } from 'hono';
import type { Env } from '../env';
import { need, can, type Tenant } from './tenant';
import { logEvent } from './timeline';
import { sendSms, onSmsReply, notifyDispatch } from '../sms';
import { pushToUser } from '../push';
import { localToday } from './sample';
import { companyDb } from '../db/companies';

type Ctx = { Bindings: Env; Variables: any };
export const loadout = new Hono<Ctx>();
const nid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const fail = (m: string, status = 400) => Object.assign(new Error(m), { status });
const KINDS = ['unit', 'asset', 'item'];

const day = (s: string) => { const d = new Date(s.slice(0, 10) + 'T12:00:00Z'); return d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); };
const hm = (s: string) => s.slice(11, 16);
const qtyText = (q: number, _uom: string) => q === 1 ? '' : `${q % 1 ? q : Math.round(q)} x `;

/** The booking with its job, crew (and each person's offer), and the load list with names. */
export async function loadoutFor(db: D1Database, bookingId: string) {
  const b = await db.prepare(`SELECT b.*, u.unit_no, u.type unit_type, j.number, j.title, j.id job_id, j.customer_id, c.name customer, s.name site_name, s.lsd, s.lat, s.lon
    FROM bookings b JOIN units u ON u.id=b.unit_id LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN sites s ON s.id=j.site_id WHERE b.id=?`).bind(bookingId).first<any>();
  if (!b) throw fail('Booking not found', 404);
  const [crew, items, offers] = await Promise.all([
    db.prepare('SELECT cr.person_id, cr.role, p.name, p.phone FROM crew cr JOIN people p ON p.id=cr.person_id WHERE cr.booking_id=? ORDER BY CASE cr.role WHEN \'operator\' THEN 0 ELSE 1 END, p.name').bind(bookingId).all<any>().then(r => r.results),
    db.prepare(`SELECT l.*, CASE l.kind WHEN 'unit' THEN u.unit_no WHEN 'asset' THEN a.name ELSE i.name END name, a.code, a.status asset_status, i.uom, pl.name from_name
      FROM loadout_items l LEFT JOIN units u ON l.kind='unit' AND u.id=l.ref_id LEFT JOIN assets a ON l.kind='asset' AND a.id=l.ref_id LEFT JOIN items i ON l.kind='item' AND i.id=l.ref_id LEFT JOIN assets pl ON pl.id=l.from_place
      WHERE l.booking_id=? ORDER BY CASE l.kind WHEN 'unit' THEN 0 WHEN 'asset' THEN 1 ELSE 2 END, l.created_at`).bind(bookingId).all<any>().then(r => r.results),
    db.prepare('SELECT * FROM dispatch_offers WHERE booking_id=? ORDER BY created_at DESC').bind(bookingId).all<any>().then(r => r.results),
  ]);
  return {
    booking: { id: b.id, unit_id: b.unit_id, unit_no: b.unit_no, unit_type: b.unit_type, start_at: b.start_at, end_at: b.end_at, job_id: b.job_id, number: b.number, title: b.title, customer: b.customer, site: b.site_name, lsd: b.lsd },
    crew: crew.map(c => ({ ...c, offer: offers.find(o => o.person_id === c.person_id) ?? null })),
    items: items.map(i => ({ ...i, uom: i.uom ?? 'each' })),
  };
}

/** "HV-201, Steam trailer ST-02, Gas monitor GM-14, 2 x 2" suction hose" */
function goingOut(l: Awaited<ReturnType<typeof loadoutFor>>) {
  return [l.booking.unit_no, ...l.items.filter(i => i.status !== 'returned').map(i => i.kind === 'item' ? `${qtyText(i.qty, i.uom)}${i.name}` : i.name)].join(', ');
}
function offerText(l: Awaited<ReturnType<typeof loadoutFor>>) {
  const b = l.booking;
  return `Service Road: ${b.number ?? 'Job'} ${day(b.start_at)} ${hm(b.start_at)}${b.lsd ? ` at ${b.lsd}` : ''}${b.customer ? ` (${b.customer})` : ''}. Going out: ${goingOut(l)}. Reply YES to accept, or reply with changes. Reply STOP to stop texts.`;
}
function confirmText(l: Awaited<ReturnType<typeof loadoutFor>>) {
  const b = l.booking;
  return `Locked in: ${b.number ?? 'Job'} ${day(b.start_at)} ${hm(b.start_at)}. Going out: ${goingOut(l)}. Reply to make changes, no reply needed if this is right.`;
}

/** Each crew member's usual kit goes on the list once, unless it's already there. */
async function addKit(db: D1Database, bookingId: string, actor: string) {
  const l = await loadoutFor(db, bookingId);
  const kit = l.crew.length ? (await db.prepare(`SELECT * FROM person_kit WHERE person_id IN (${l.crew.map(() => '?').join(',')})`).bind(...l.crew.map(c => c.person_id)).all<any>()).results : [];
  const now = nowIso(); const st: D1PreparedStatement[] = [];
  for (const k of kit) if (!l.items.some(i => i.kind === k.kind && i.ref_id === k.ref_id))
    st.push(db.prepare('INSERT INTO loadout_items (id,booking_id,job_id,kind,ref_id,qty,from_place,status,note,added_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(nid('lo'), bookingId, l.booking.job_id, k.kind, k.ref_id, k.qty, k.from_place ?? null, 'planned', 'usual kit', actor, now, now));
  if (st.length) await db.batch(st);
  return st.length;
}

async function addStock(db: D1Database, item: string, place: string, delta: number) {
  const id = `${item}|${place}`;
  const cur = await db.prepare('SELECT qty FROM stock WHERE id=?').bind(id).first<any>();
  if (cur) await db.prepare('UPDATE stock SET qty=? WHERE id=?').bind(Math.round((cur.qty + delta) * 100) / 100, id).run();
  else await db.prepare('INSERT INTO stock (id,item_id,place_id,qty,counted_at) VALUES (?,?,?,?,?)').bind(id, item, place, delta, '').run();
}

/** Accept: the first acceptance moves everything; later ones just record the person's yes. */
export async function acceptOffer(db: D1Database, bookingId: string, personId: string, via: 'app' | 'text' | 'dispatch', actor: string) {
  const l = await loadoutFor(db, bookingId);
  const me = l.crew.find(c => c.person_id === personId); if (!me) throw fail('That person isn’t on this booking.', 403);
  const now = nowIso();
  if (me.offer) await db.prepare(`UPDATE dispatch_offers SET status='accepted', responded_at=?, via=? WHERE id=?`).bind(now, via, me.offer.id).run();
  else await db.prepare('INSERT INTO dispatch_offers (id,booking_id,person_id,status,sent_at,responded_at,via,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(nid('of'), bookingId, personId, 'accepted', now, now, via, now).run();
  const moved: string[] = []; const skipped: string[] = [];
  for (const i of l.items.filter(x => x.status === 'planned')) {
    if (i.kind === 'asset') {
      if (i.asset_status === 'out' || i.asset_status === 'problem') { skipped.push(`${i.name} (${i.asset_status === 'out' ? 'already out' : 'reported broken'})`); continue; }
      await db.prepare(`UPDATE assets SET status='out', holder_person_id=?, job_id=?, out_at=?, updated_at=? WHERE id=?`).bind(personId, l.booking.job_id, now, now, i.ref_id).run();
    } else if (i.kind === 'item') {
      const from = i.from_place ?? (await db.prepare(`SELECT place_id FROM stock WHERE item_id=? AND qty >= ? ORDER BY qty DESC LIMIT 1`).bind(i.ref_id, i.qty).first<any>())?.place_id;
      if (!from) { skipped.push(`${i.name} (none in stock)`); continue; }
      await addStock(db, i.ref_id, from, -i.qty); await addStock(db, i.ref_id, l.booking.unit_id, i.qty);
      await db.prepare('INSERT INTO stock_moves (id,item_id,from_place,to_place,qty,job_id,person_id,kind,actor,note,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(nid('sm'), i.ref_id, from, l.booking.unit_id, i.qty, l.booking.job_id, personId, 'move', actor, `Loaded onto ${l.booking.unit_no} for ${l.booking.number ?? 'the job'}`, now).run();
    } else if (i.kind === 'unit') {
      const clash = await db.prepare(`SELECT 1 FROM bookings WHERE unit_id=? AND start_at < ? AND end_at > ?`).bind(i.ref_id, l.booking.end_at, l.booking.start_at).first();
      if (clash) { skipped.push(`${i.name} (already booked then)`); continue; }
      const bid = nid('bk');
      await db.prepare('INSERT INTO bookings (id,unit_id,job_id,kind,start_at,end_at,note,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(bid, i.ref_id, l.booking.job_id, 'job', l.booking.start_at, l.booking.end_at, `Goes out with ${l.booking.unit_no}`, actor, now).run();
      await db.prepare('UPDATE loadout_items SET booking_ref=? WHERE id=?').bind(bid, i.id).run();
    }
    await db.prepare(`UPDATE loadout_items SET status='out', updated_at=? WHERE id=?`).bind(now, i.id).run();
    moved.push(i.kind === 'item' ? `${qtyText(i.qty, i.uom)}${i.name}` : i.name);
  }
  if (skipped.length) await db.prepare(`UPDATE loadout_items SET note=?, updated_at=? WHERE booking_id=? AND status='planned'`).bind('Not moved: check it', now, bookingId).run();
  await logEvent(db, {
    kind: 'dispatch', actor,
    title: `${me.name} accepted ${l.booking.number ?? 'the job'}${via === 'text' ? ' by text' : ''}${moved.length ? `: ${moved.join(', ')} assigned to the job` : ''}`,
    body: skipped.length ? `Not moved: ${skipped.join('; ')}` : '',
    links: [['job', l.booking.job_id], ['unit', l.booking.unit_id], ['person', personId], ...l.items.filter(i => i.kind === 'unit').map(i => ['unit', i.ref_id] as any)],
  });
  return { loadout: await loadoutFor(db, bookingId), moved, skipped };
}

/** Back from the job: equipment checked back in. Parts stay recorded as loaded on the truck (used or restocked later). */
async function returnLoad(db: D1Database, bookingId: string, actor: string) {
  const l = await loadoutFor(db, bookingId); const now = nowIso(); let n = 0;
  for (const i of l.items.filter(x => x.status === 'out')) {
    if (i.kind === 'asset') await db.prepare(`UPDATE assets SET status=CASE WHEN status='problem' THEN 'problem' ELSE 'in' END, holder_person_id=NULL, job_id=NULL, out_at='', updated_at=? WHERE id=?`).bind(now, i.ref_id).run();
    await db.prepare(`UPDATE loadout_items SET status='returned', updated_at=? WHERE id=?`).bind(now, i.id).run(); n++;
  }
  if (n) await logEvent(db, { kind: 'dispatch', actor, title: `Equipment back from ${l.booking.number ?? 'the job'} (${n} item${n === 1 ? '' : 's'})`, links: [['job', l.booking.job_id], ['unit', l.booking.unit_id]] });
  return n;
}

/** The load list as a screen needs it: with whether this person may edit it, and who they are. */
const view = async (t: Tenant, bookingId: string) => ({ ...(await loadoutFor(t.db, bookingId)), canEdit: can(t.role, 'book'), me: t.personId });

async function mayOpenBooking(t: Tenant, bookingId: string) {
  if (can(t.role, 'book') || t.role === 'office') return;
  if (t.role === 'field' && await t.db.prepare('SELECT 1 FROM crew WHERE booking_id=? AND person_id=?').bind(bookingId, t.personId ?? '~').first()) return;
  throw fail('Not found', 404);
}

// ---------------- API ----------------

loadout.get('/booking/:id', async c => {
  const t = need(c, 'ops.read'); await mayOpenBooking(t, c.req.param('id'));
  if (t.settings.presentation) await seedSampleLoadout(t).catch(() => 0);
  return c.json(await view(t, c.req.param('id')));
});

/** What can be added: other trucks and trailers, tagged equipment that's in, parts with where they're stocked. */
loadout.get('/options', async c => {
  const t = need(c, 'book');
  const [units, assets, items] = await Promise.all([
    t.db.prepare(`SELECT id, unit_no name, type FROM units WHERE status='active' ORDER BY unit_no`).all<any>().then(r => r.results),
    t.db.prepare(`SELECT id, name, code, kind, status FROM assets WHERE kind IN ('tool','trailer') AND status<>'retired' ORDER BY status, name`).all<any>().then(r => r.results),
    t.db.prepare(`SELECT i.id, i.name, i.uom, s.place_id, s.qty, p.name place FROM items i JOIN stock s ON s.item_id=i.id JOIN assets p ON p.id=s.place_id WHERE s.qty > 0 ORDER BY i.name`).all<any>().then(r => r.results),
  ]);
  return c.json({ units, assets, items });
});

loadout.post('/booking/:id/items', async c => {
  const t = need(c, 'book'); const l = await loadoutFor(t.db, c.req.param('id'));
  const b = await c.req.json<{ kind?: string; ref_id?: string; qty?: number; from_place?: string; kit?: boolean }>();
  if (!KINDS.includes(b.kind ?? '') || !b.ref_id) throw fail('Pick a truck, a piece of equipment or a part.');
  if (b.kind === 'unit' && b.ref_id === l.booking.unit_id) throw fail(`${l.booking.unit_no} is already the booked truck.`);
  const table = b.kind === 'unit' ? 'units' : b.kind === 'asset' ? 'assets' : 'items';
  if (!(await t.db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).bind(b.ref_id).first())) throw fail('That isn’t in the system any more.', 404);
  if (b.kind === 'item' && b.from_place && !(await t.db.prepare('SELECT 1 FROM stock WHERE item_id=? AND place_id=?').bind(b.ref_id, b.from_place).first())) throw fail('That part isn’t stocked there.');
  if (l.items.some(i => i.kind === b.kind && i.ref_id === b.ref_id && i.status !== 'returned')) throw fail('That’s already on the list.');
  const qty = b.kind === 'item' ? Math.max(0.5, Number(b.qty) || 1) : 1; const now = nowIso();
  await t.db.prepare('INSERT INTO loadout_items (id,booking_id,job_id,kind,ref_id,qty,from_place,status,added_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(nid('lo'), l.booking.id, l.booking.job_id, b.kind, b.ref_id, qty, b.kind === 'item' ? b.from_place ?? null : null, 'planned', t.actor, now, now).run();
  return c.json(await view(t, l.booking.id));
});

loadout.delete('/items/:id', async c => {
  const t = need(c, 'book');
  const i = await t.db.prepare('SELECT * FROM loadout_items WHERE id=?').bind(c.req.param('id')).first<any>(); if (!i) throw fail('Not found', 404);
  if (i.status !== 'planned') throw fail('It’s already out. Check it back in from the equipment page instead.');
  await t.db.prepare('DELETE FROM loadout_items WHERE id=?').bind(i.id).run();
  return c.json(await view(t, i.booking_id));
});

/** Send the job and load list to everyone on the booking, by text and push. Their usual kit is added first. */
loadout.post('/booking/:id/offer', async c => {
  const t = need(c, 'book'); if (t.viewing) throw fail('Previewing another role: switch back to send.', 403);
  const id = c.req.param('id'); const added = await addKit(t.db, id, t.actor);
  const l = await loadoutFor(t.db, id); if (!l.crew.length) throw fail('Add crew to the booking first.');
  const text = offerText(l); const now = nowIso(); const sent: any[] = [];
  for (const p of l.crew) {
    if (p.offer?.status === 'accepted') { sent.push({ name: p.name, status: 'already accepted' }); continue; }
    if (p.offer) await t.db.prepare(`UPDATE dispatch_offers SET status='sent', sent_at=?, responded_at='', note='' WHERE id=?`).bind(now, p.offer.id).run();
    else await t.db.prepare('INSERT INTO dispatch_offers (id,booking_id,person_id,status,sent_at,created_at) VALUES (?,?,?,?,?,?)').bind(nid('of'), id, p.person_id, 'sent', now, now).run();
    const r = p.phone ? await sendSms(c.env, { companyId: t.company.id, to: p.phone, body: text, actor: t.actor, context: { kind: 'gear', booking_id: id, person_id: p.person_id, job_id: l.booking.job_id } }) : { status: 'no phone' };
    const u = await c.env.DB.prepare('SELECT user_id FROM memberships WHERE company_id=? AND person_id=?').bind(t.company.id, p.person_id).first<any>();
    if (u) await pushToUser(c.env, u.user_id, { title: `${l.booking.number ?? 'New job'}: accept?`, body: text.replace(/^Service Road: /, '').replace(/ Reply STOP.*$/, ''), url: '/sheets' }).catch(() => 0);
    sent.push({ name: p.name, status: r.status });
  }
  await logEvent(t.db, { kind: 'dispatch', actor: t.actor, title: `Load list sent to ${l.crew.map(p => p.name).join(', ')} for ${l.booking.number ?? 'the job'}`, body: `Going out: ${goingOut(l)}`, links: [['job', l.booking.job_id], ['unit', l.booking.unit_id]] });
  return c.json({ sent, kitAdded: added, loadout: await view(t, id) });
});

/** Accept in the app (crew: themselves; dispatch: on someone's behalf after a call). A confirmation text follows. */
loadout.post('/booking/:id/accept', async c => {
  const t = need(c, 'ops.read'); const id = c.req.param('id'); await mayOpenBooking(t, id);
  const b = await c.req.json<{ person_id?: string }>().catch(() => ({} as any));
  const personId = t.role === 'field' ? t.personId : (b.person_id ?? null);
  if (!personId) throw fail('Who is accepting?');
  if (t.role !== 'field' && !can(t.role, 'book')) throw fail('Only the crew or dispatch can accept.', 403);
  const r = await acceptOffer(t.db, id, personId, t.role === 'field' ? 'app' : 'dispatch', t.actor);
  const p = r.loadout.crew.find(x => x.person_id === personId);
  if (p?.phone && !t.viewing) await sendSms(c.env, { companyId: t.company.id, to: p.phone, body: confirmText(r.loadout), actor: t.actor, context: { kind: 'gear', booking_id: id, person_id: personId, job_id: r.loadout.booking.job_id } });
  if (t.role === 'field') await notifyDispatch(c.env, t.company.id, `${p?.name} accepted ${r.loadout.booking.number ?? 'the job'}`, `Going out: ${goingOut(r.loadout)}`, `/jobs/${r.loadout.booking.job_id}`);
  return c.json({ ...r, loadout: await view(t, id) });
});

/** Crew: "swap the steamer for the jetter". Lands on the job thread and reaches dispatch. */
loadout.post('/booking/:id/changes', async c => {
  const t = need(c, 'ops.read'); const id = c.req.param('id'); await mayOpenBooking(t, id);
  const b = await c.req.json<{ note?: string; decline?: boolean }>(); const note = String(b.note ?? '').trim().slice(0, 600);
  if (!note && !b.decline) throw fail('Say what should change.');
  if (!t.personId) throw fail('Only crew on the booking can ask for changes.', 403);
  const r = await requestChange(c.env, t.db, t.company.id, id, t.personId, note, !!b.decline, 'app');
  return c.json({ ...r, loadout: await view(t, id) });
});

loadout.post('/booking/:id/return', async c => {
  const t = need(c, 'book');
  return c.json({ returned: await returnLoad(t.db, c.req.param('id'), t.actor), loadout: await view(t, c.req.param('id')) });
});

/** Crew: my bookings from today on, with the load list and my offer. */
loadout.get('/mine', async c => {
  const t = need(c, 'ops.read'); if (!t.personId) return c.json({ bookings: [] });
  if (t.settings.presentation) { await seedSampleLoadout(t).catch(() => 0); await seedMine(t).catch(() => 0); }
  const today = localToday(t.company.timezone);
  const ids = (await t.db.prepare(`SELECT b.id FROM bookings b JOIN crew cr ON cr.booking_id=b.id WHERE cr.person_id=? AND b.kind='job' AND b.end_at >= ? ORDER BY b.start_at LIMIT 8`).bind(t.personId, today).all<any>()).results;
  const out = []; for (const r of ids) out.push(await view(t, r.id));
  return c.json({ bookings: out.map(l => ({ ...l, mine: l.crew.find(x => x.person_id === t.personId) })) });
});

/** Change request or decline: on the job thread, offer marked, dispatch told. */
async function requestChange(env: Env, db: D1Database, companyId: string, bookingId: string, personId: string, note: string, decline: boolean, via: 'app' | 'text') {
  const l = await loadoutFor(db, bookingId); const me = l.crew.find(c => c.person_id === personId); if (!me) throw fail('Not on this booking.', 403);
  const now = nowIso(); const status = decline ? 'declined' : (me.offer?.status === 'accepted' ? 'accepted' : 'changes');
  if (me.offer) await db.prepare('UPDATE dispatch_offers SET status=?, note=?, responded_at=?, via=? WHERE id=?').bind(status, note, now, via, me.offer.id).run();
  else await db.prepare('INSERT INTO dispatch_offers (id,booking_id,person_id,status,note,sent_at,responded_at,via,created_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(nid('of'), bookingId, personId, status, note, now, now, via, now).run();
  const body = decline ? `Can't do ${l.booking.number ?? 'this job'}${note ? `: ${note}` : '.'}` : `Change to the load list: ${note}`;
  if (l.booking.job_id) await db.prepare('INSERT INTO comments (id,entity,entity_id,user_id,author,author_role,body,photo,visibility,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(nid('cm'), 'job', l.booking.job_id, '', me.name, 'field', body, '', JSON.stringify(['owner', 'dispatcher', 'office', 'field']), now).run();
  await logEvent(db, { kind: 'dispatch', actor: me.name, title: `${me.name} ${decline ? 'declined' : 'asked for a change on'} ${l.booking.number ?? 'the job'}${via === 'text' ? ' by text' : ''}`, body: note, links: [['job', l.booking.job_id], ['person', personId]] });
  await notifyDispatch(env, companyId, `${me.name} ${decline ? 'can’t do' : 'wants a change on'} ${l.booking.number ?? 'a job'}`, note || body, `/jobs/${l.booking.job_id}`);
  return { status, loadout: await loadoutFor(db, bookingId) };
}

/** Texts: YES accepts, NO declines, anything else is a change request (or, after accepting, a note for dispatch). */
async function loadoutCompanyDb(env: Env, companyId: string) {
  const co = await env.DB.prepare('SELECT id, name, timezone, db_binding FROM companies WHERE id=?').bind(companyId).first<any>();
  const db = co ? companyDb(env, co.db_binding) : undefined;
  if (!co || !db) throw fail('Company not found', 404);
  return db;
}
onSmsReply('gear', async (env, r) => {
  const db = await loadoutCompanyDb(env, r.companyId);
  const bookingId = String(r.context.booking_id ?? ''); const personId = String(r.context.person_id ?? '');
  const word = r.body.trim().toLowerCase().replace(/[.!]+$/, '');
  const l = await loadoutFor(db, bookingId).catch(() => null); if (!l) return 'Thanks. That job has changed; dispatch will be in touch.';
  const me = l.crew.find(c => c.person_id === personId); if (!me) return 'Thanks. You’re no longer on that job; dispatch will be in touch.';
  if (['y', 'yes', 'yep', 'yeah', 'ok', 'okay', 'k', 'accept', 'accepted', 'confirm', 'confirmed', 'sounds good', 'good', 'copy'].includes(word)) {
    if (me.offer?.status === 'accepted') return '';
    const a = await acceptOffer(db, bookingId, personId, 'text', me.name);
    await notifyDispatch(env, r.companyId, `${me.name} accepted ${l.booking.number ?? 'the job'} by text`, `Going out: ${goingOut(a.loadout)}`, `/jobs/${l.booking.job_id}`);
    return confirmText(a.loadout) + (a.skipped.length ? ` Not moved, dispatch will check: ${a.skipped.join('; ')}.` : '');
  }
  if (['n', 'no', 'nope', 'decline', 'can\'t', 'cant', 'cannot'].includes(word)) { await requestChange(env, db, r.companyId, bookingId, personId, '', true, 'text'); return 'Got it. Dispatch has been told you can’t make it.'; }
  await requestChange(env, db, r.companyId, bookingId, personId, r.body.trim(), false, 'text');
  return 'Got it. Dispatch has your change and will text you the updated list.';
});

/** Demo: usual kit for a few crew and load lists on the next couple of days' bookings, some already accepted. */
export async function seedSampleLoadout(t: Tenant) {
  const db = t.db;
  if (((await db.prepare('SELECT COUNT(*) n FROM loadout_items WHERE sample=1').first<{ n: number }>())?.n ?? 0) > 0) return;
  const today = localToday(t.company.timezone);
  const bks = (await db.prepare(`SELECT b.id, b.unit_id, b.job_id, u.type FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.kind='job' AND b.start_at >= ? AND EXISTS (SELECT 1 FROM crew cr WHERE cr.booking_id=b.id) ORDER BY b.start_at LIMIT 6`).bind(today).all<any>()).results;
  const assets = (await db.prepare(`SELECT id, name FROM assets WHERE kind IN ('tool','trailer') AND status='in' ORDER BY name`).all<any>()).results;
  const items = (await db.prepare(`SELECT i.id, s.place_id FROM items i JOIN stock s ON s.item_id=i.id WHERE s.qty >= 4 ORDER BY i.name LIMIT 4`).all<any>()).results;
  const trailers = (await db.prepare(`SELECT id FROM units WHERE type IN ('tank','lighttower') AND status='active' ORDER BY unit_no`).all<any>()).results;
  if (!bks.length) return;
  const now = nowIso(); const st: D1PreparedStatement[] = [];
  const L = (bk: any, kind: string, ref: string, qty: number, from: string | null, note = '') => st.push(db.prepare('INSERT INTO loadout_items (id,booking_id,job_id,kind,ref_id,qty,from_place,status,note,added_by,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)')
    .bind(nid('lo'), bk.id, bk.job_id, kind, ref, qty, from, 'planned', note, 'Dispatch', now, now));
  bks.forEach((bk, n) => {
    if (assets[n % Math.max(assets.length, 1)]) L(bk, 'asset', assets[n % assets.length].id, 1, null);
    if (items[n % Math.max(items.length, 1)]) L(bk, 'item', items[n % items.length].id, 2, items[n % items.length].place_id);
    if (n === 0 && trailers[0]) L(bk, 'unit', trailers[0].id, 1, null);
  });
  // Usual kit: a gas monitor for the first operators.
  const ops = (await db.prepare(`SELECT DISTINCT cr.person_id FROM crew cr WHERE cr.booking_id IN (${bks.map(() => '?').join(',')}) AND cr.role='operator' LIMIT 2`).bind(...bks.map(b => b.id)).all<any>()).results;
  const monitor = assets.find(a => /gas monitor/i.test(a.name));
  if (monitor) for (const p of ops) st.push(db.prepare('INSERT INTO person_kit (id,person_id,kind,ref_id,qty,sample,created_at) VALUES (?,?,?,?,?,1,?)').bind(nid('kt'), p.person_id, 'asset', monitor.id, 1, now));
  // Offers: the first booking's crew already asked; one has accepted.
  const crew0 = (await db.prepare('SELECT person_id FROM crew WHERE booking_id=?').bind(bks[0].id).all<any>()).results;
  crew0.forEach((p, i) => st.push(db.prepare('INSERT INTO dispatch_offers (id,booking_id,person_id,status,sent_at,responded_at,via,sample,created_at) VALUES (?,?,?,?,?,?,?,1,?)')
    .bind(nid('of'), bks[0].id, p.person_id, i === 0 ? 'sent' : 'accepted', now, i === 0 ? '' : now, i === 0 ? '' : 'text', now)));
  if (st.length) await db.batch(st);
}
/** Demo: the signed-in crew member's next job has a list waiting for their yes. */
async function seedMine(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  if (await db.prepare('SELECT 1 FROM dispatch_offers WHERE person_id=?').bind(t.personId).first()) return;
  const bk = await db.prepare(`SELECT b.id, b.job_id FROM bookings b JOIN crew cr ON cr.booking_id=b.id WHERE cr.person_id=? AND b.kind='job' AND b.start_at > ? ORDER BY b.start_at LIMIT 1`).bind(t.personId, today + 'T12:00').first<any>();
  if (!bk) return;
  const asset = await db.prepare(`SELECT id FROM assets WHERE kind='tool' AND status='in' ORDER BY name LIMIT 1`).first<any>();
  const item = await db.prepare(`SELECT item_id, place_id FROM stock WHERE qty >= 4 ORDER BY item_id LIMIT 1`).first<any>();
  const now = nowIso(); const st: D1PreparedStatement[] = [];
  if (asset) st.push(db.prepare('INSERT INTO loadout_items (id,booking_id,job_id,kind,ref_id,qty,status,added_by,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,1,?,?)').bind(nid('lo'), bk.id, bk.job_id, 'asset', asset.id, 1, 'planned', 'Dispatch', now, now));
  if (item) st.push(db.prepare('INSERT INTO loadout_items (id,booking_id,job_id,kind,ref_id,qty,from_place,status,added_by,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)').bind(nid('lo'), bk.id, bk.job_id, 'item', item.item_id, 2, item.place_id, 'planned', 'Dispatch', now, now));
  st.push(db.prepare('INSERT INTO dispatch_offers (id,booking_id,person_id,status,sent_at,sample,created_at) VALUES (?,?,?,?,?,1,?)').bind(nid('of'), bk.id, t.personId, 'sent', now, now));
  await db.batch(st);
}
export async function clearSampleLoadout(db: D1Database) {
  await db.batch([db.prepare('DELETE FROM loadout_items WHERE sample=1'), db.prepare('DELETE FROM dispatch_offers WHERE sample=1'), db.prepare('DELETE FROM person_kit WHERE sample=1')]);
}
