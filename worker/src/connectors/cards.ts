// Fuel and company cards → cost per job, per truck, per person, with anything odd flagged.
// Any provider (WEX, Corpay/Fleetcor, Petro-Pass, Shell Fleet, a bank's corporate card CSV, or the demo feed)
// hands over rows; this file normalizes them, matches each charge to the employee, the truck they were
// booked on that day and the job, and applies the rules a fleet manager would check by hand.
import type { Tenant } from '../ops/tenant';
import { parseCsv, parseDate } from '../ops/importer';
import { addDays, hoursOnDay } from '../ops/rules';
import { localToday } from '../ops/sample';
import { logEvents, type EventIn } from '../ops/timeline';

export interface TxIn { id?: string; provider: string; posted_at: string; card?: string; cardholder?: string; vehicle?: string; merchant: string; city?: string; category?: string; litres?: number | null; amount: number; odometer_km?: number | null; sample?: boolean }

// Usable fuel capacity by unit type (litres). Over this in one fill is physically impossible for that truck.
const TANK: Record<string, number> = { pickup: 140, vac: 400, hydrovac: 400, pressure: 300, flushby: 400, picker: 450, tractor: 900 };
const PERSONAL = /liquor|casino|lotto|lottery|cannabis|spa\b|salon|amazon|netflix|steam games|bar & grill|pub\b/i;
const FUELY = /petro|shell|esso|husky|co-?op|fas gas|ultramar|centex|mobil|chevron|gas bar|cardlock|fuel/i;
const toCat = (merchant: string, product = '') => {
  const s = `${merchant} ${product}`;
  if (/diesel|gas|fuel|def\b|unleaded/i.test(product) || FUELY.test(merchant)) return 'fuel';
  if (/napa|parts|kal.?tire|tire|lordco|fastenal|hydraulic|bearing/i.test(s)) return 'parts';
  if (/hotel|inn|motel|lodge|suites/i.test(s)) return 'lodging';
  if (/tim hortons|subway|restaurant|diner|a&w|mcdonald|pizza|grill|cafe/i.test(s)) return 'meals';
  if (/home depot|canadian tire|princess auto|safety|mark'?s/i.test(s)) return 'supplies';
  return 'other';
};

/** Match + flag, then store. Re-running is safe (same id = same charge). */
export async function ingestTransactions(t: Tenant, rows: TxIn[]) {
  const db = t.db;
  if (!rows.length) return { added: 0, flagged: 0 };
  const days = [...new Set(rows.map(r => r.posted_at.slice(0, 10)))].sort();
  const from = addDays(days[0], -1), to = addDays(days[days.length - 1], 2);
  const [people, units, assign, bookings] = await Promise.all([
    db.prepare('SELECT id, name FROM people').all<any>().then(r => r.results),
    db.prepare('SELECT id, unit_no, type, odometer_km FROM units').all<any>().then(r => r.results),
    db.prepare('SELECT * FROM card_assignments').all<any>().then(r => r.results),
    db.prepare(`SELECT b.id, b.unit_id, b.job_id, b.start_at, b.end_at, cr.person_id FROM bookings b JOIN crew cr ON cr.booking_id=b.id WHERE b.kind='job' AND b.start_at < ? AND b.end_at > ?`).bind(to + 'T00:00', from + 'T00:00').all<any>().then(r => r.results),
  ]);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  const unitKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const evs: EventIn[] = []; let flagged = 0;
  const sorted = [...rows].sort((a, b) => a.posted_at.localeCompare(b.posted_at));
  const lastFuel = new Map<string, string>();
  const st: D1PreparedStatement[] = [];
  for (const r of sorted) {
    const a = assign.find(x => x.card && x.card === r.card);
    const person = (a?.person_id ? people.find(p => p.id === a.person_id) : null) ?? people.find(p => r.cardholder && (norm(p.name) === norm(r.cardholder!) || norm(r.cardholder!).includes(norm(p.name.split(' ').slice(-1)[0])) && norm(r.cardholder!).startsWith(norm(p.name)[0])));
    const d = r.posted_at.slice(0, 10), hour = Number(r.posted_at.slice(11, 13));
    const theirs = bookings.filter(b => b.person_id === person?.id && hoursOnDay(b.start_at, b.end_at, d) > 0);
    // The truck: card assigned to a truck > vehicle field on the statement > what they were booked on that day.
    const unit = (a?.unit_id ? units.find(u => u.id === a.unit_id) : null) ?? (r.vehicle ? units.find(u => unitKey(u.unit_no) === unitKey(r.vehicle!)) : null) ?? units.find(u => u.id === theirs[0]?.unit_id);
    const near = theirs.filter(b => b.unit_id === unit?.id || !unit).sort((x, y) => Math.abs(Date.parse(x.start_at + ':00Z') - Date.parse(r.posted_at + ':00Z')) - Math.abs(Date.parse(y.start_at + ':00Z') - Date.parse(r.posted_at + ':00Z')))[0];
    const category = r.category && r.category !== 'other' ? r.category : toCat(r.merchant);
    const flags: string[] = [];
    if (!person) flags.push('card not matched to an employee');
    if (person && !theirs.length && ['fuel', 'meals', 'lodging'].includes(category)) flags.push('no work booked for this person that day');
    if (hour < 5 || hour >= 22) flags.push(`after hours (${r.posted_at.slice(11, 16)})`);
    if (category === 'fuel' && r.litres && unit && TANK[unit.type] && r.litres > TANK[unit.type] * 1.05) flags.push(`${Math.round(r.litres)} L is more than ${unit.unit_no}'s ${TANK[unit.type]} L tank`);
    if (category === 'fuel' && r.card) { const prev = lastFuel.get(r.card); if (prev && (Date.parse(r.posted_at + ':00Z') - Date.parse(prev + ':00Z')) < 3 * 3600_000) flags.push('second fuel purchase on this card within 3 hours'); lastFuel.set(r.card, r.posted_at); }
    if (PERSONAL.test(r.merchant)) flags.push('merchant looks personal');
    if (r.amount > 1500 && category !== 'parts') flags.push(`large charge ($${r.amount.toFixed(0)})`);
    const id = r.id ?? `tx-${r.provider}-${r.card ?? ''}-${r.posted_at}-${Math.round(r.amount * 100)}`.replace(/[^a-zA-Z0-9-]/g, '');
    if (flags.length) { flagged++; evs.push({ kind: 'spend', actor: r.provider, at: r.posted_at + ':00.000Z', sample: !!r.sample, title: `Card charge flagged: $${r.amount.toFixed(2)} at ${r.merchant}`, body: flags.join('; '), links: [['person', person?.id], ['unit', unit?.id], ['job', near?.job_id]] }); }
    st.push(db.prepare(`INSERT OR REPLACE INTO card_transactions (id,provider,posted_at,card,cardholder,person_id,unit_id,job_id,merchant,city,category,litres,amount,odometer_km,flags,review,review_note,sample) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, r.provider, r.posted_at, r.card ?? '', r.cardholder ?? '', person?.id ?? null, unit?.id ?? null, near?.job_id ?? null, r.merchant.slice(0, 120), (r.city ?? '').slice(0, 60), category, r.litres ?? null, Math.round(r.amount * 100) / 100, r.odometer_km ?? null, JSON.stringify(flags), 'open', '', r.sample ? 1 : 0));
  }
  for (let i = 0; i < st.length; i += 80) await db.batch(st.slice(i, i + 80));
  await logEvents(db, evs);
  return { added: rows.length, flagged };
}

// ---------------- file import (any provider's CSV) ----------------
const COLS: Record<string, string[]> = {
  date: ['transaction date', 'trans date', 'date', 'posted date', 'post date', 'purchase date'],
  time: ['time', 'transaction time', 'trans time'],
  card: ['card', 'card number', 'card #', 'card no', 'account', 'card last 4'],
  cardholder: ['driver', 'driver name', 'cardholder', 'card holder', 'employee', 'name'],
  vehicle: ['vehicle', 'unit', 'vehicle #', 'unit #', 'vehicle number', 'asset'],
  merchant: ['merchant', 'merchant name', 'site', 'station', 'location name', 'vendor', 'description'],
  city: ['city', 'merchant city', 'location city', 'town'],
  product: ['product', 'product description', 'fuel type', 'item'],
  litres: ['litres', 'liters', 'quantity', 'qty', 'volume', 'units'],
  amount: ['amount', 'total', 'gross amount', 'net amount', 'transaction amount', 'cost', 'billed amount'],
  odometer: ['odometer', 'odo', 'km', 'mileage'],
};
export function parseCardCsv(text: string, provider: string): { rows: TxIn[]; map: Record<string, string>; skipped: number } {
  const all = parseCsv(text); const hi = all.findIndex(r => r.filter(Boolean).length >= 3);
  const head = all[hi].map(h => h.toLowerCase().trim()); const body = all.slice(hi + 1);
  const idx: Record<string, number> = {}; const map: Record<string, string> = {};
  for (const [k, syn] of Object.entries(COLS)) { let i = head.findIndex(h => syn.includes(h)); if (i < 0) i = head.findIndex(h => syn.some(s => s.length > 3 && h.includes(s))); if (i >= 0 && !Object.values(idx).includes(i)) { idx[k] = i; map[k] = all[hi][i]; } }
  const get = (r: string[], k: string) => idx[k] != null ? (r[idx[k]] ?? '').trim() : '';
  const num = (s: string) => { const n = Number(s.replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return Number.isFinite(n) ? n : null; };
  let skipped = 0; const rows: TxIn[] = [];
  for (const r of body) {
    const rawDate = get(r, 'date'); const date = parseDate(rawDate.split(/[ T]/)[0]);
    const amount = num(get(r, 'amount'));
    if (!date || amount == null) { skipped++; continue; }
    const time = (get(r, 'time') || rawDate.split(/[ T]/)[1] || '12:00').slice(0, 5).padStart(5, '0');
    const product = get(r, 'product');
    rows.push({ provider, posted_at: `${date}T${/^\d{2}:\d{2}$/.test(time) ? time : '12:00'}`, card: get(r, 'card').replace(/\D/g, '').slice(-4), cardholder: get(r, 'cardholder'), vehicle: get(r, 'vehicle'), merchant: get(r, 'merchant') || 'Unknown merchant', city: get(r, 'city'), category: toCat(get(r, 'merchant'), product), litres: num(get(r, 'litres')), amount, odometer_km: num(get(r, 'odometer')) });
  }
  return { rows, map, skipped };
}

// ---------------- demo feed ----------------
// Two weeks of charges that line up with the sample board: fuel for each booked truck, meals, parts,
// plus five deliberate problems so the review queue has something real to show.
export async function demoTransactions(t: Tenant): Promise<{ rows: TxIn[]; assignments: { card: string; person_id: string }[] }> {
  const db = t.db; const today = localToday(t.company.timezone);
  const bookings = (await db.prepare(`SELECT b.unit_id, b.start_at, b.end_at, cr.person_id, u.type, u.unit_no, u.yard_id FROM bookings b JOIN crew cr ON cr.booking_id=b.id JOIN units u ON u.id=b.unit_id WHERE b.kind='job' AND cr.role='operator' AND b.start_at >= ? AND b.start_at < ? ORDER BY b.start_at`).bind(addDays(today, -14) + 'T00:00', today + 'T23:59').all<any>()).results;
  const people = (await db.prepare(`SELECT id, name FROM people WHERE status='active' ORDER BY name`).all<any>()).results;
  const card = (pid: string) => String(4100 + people.findIndex(p => p.id === pid) * 37).slice(-4);
  const STATIONS: Record<string, [string, string][]> = { dv: [['Petro-Canada cardlock', 'Drayton Valley'], ['Co-op Gas Bar', 'Drayton Valley']], wc: [['Shell Flying J', 'Whitecourt'], ['Esso cardlock', 'Whitecourt']], nk: [['Petro-Canada cardlock', 'Nisku'], ['Husky Travel Centre', 'Leduc']] };
  const price = 1.649;
  let seed = 7; const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rows: TxIn[] = [];
  for (const b of bookings) {
    const p = people.find(x => x.id === b.person_id); if (!p) continue;
    const [m, city] = (STATIONS[b.yard_id] ?? STATIONS.dv)[Math.floor(R() * 2)];
    const tank = TANK[b.type] ?? 300; const litres = Math.round(tank * (0.45 + R() * 0.4));
    const start = b.start_at;
    const hh = Math.max(5, Number(start.slice(11, 13)) - 1);
    rows.push({ provider: 'demo', posted_at: `${start.slice(0, 10)}T${String(hh).padStart(2, '0')}:${String(Math.floor(R() * 50) + 5).padStart(2, '0')}`, card: card(p.id), cardholder: p.name, vehicle: b.unit_no, merchant: m, city, category: 'fuel', litres, amount: +(litres * price).toFixed(2), sample: true });
    if (R() < 0.35) rows.push({ provider: 'demo', posted_at: `${start.slice(0, 10)}T12:${String(Math.floor(R() * 50) + 5).padStart(2, '0')}`, card: card(p.id), cardholder: p.name, merchant: R() < 0.5 ? 'Tim Hortons' : 'A&W', city, category: 'meals', amount: +(12 + R() * 18).toFixed(2), sample: true });
  }
  const pick = (n: number) => people[n % people.length];
  const d = (k: number) => addDays(today, -k);
  const weird: TxIn[] = [
    { provider: 'demo', posted_at: `${d(3)}T02:14`, card: card(pick(4).id), cardholder: pick(4).name, merchant: 'Petro-Canada cardlock', city: 'Drayton Valley', category: 'fuel', litres: 118, amount: +(118 * price).toFixed(2), sample: true },
    { provider: 'demo', posted_at: `${d(6)}T13:40`, card: card(pick(9).id), cardholder: pick(9).name, merchant: 'Shell Flying J', city: 'Whitecourt', category: 'fuel', litres: 612, amount: +(612 * price).toFixed(2), vehicle: 'PU-903', sample: true },
    { provider: 'demo', posted_at: `${d(2)}T18:05`, card: card(pick(12).id), cardholder: pick(12).name, merchant: 'Liquor Depot', city: 'Whitecourt', category: 'other', amount: 86.4, sample: true },
    { provider: 'demo', posted_at: `${d(5)}T10:22`, card: '9921', cardholder: 'J SMITH', merchant: 'Esso cardlock', city: 'Edson', category: 'fuel', litres: 95, amount: +(95 * price).toFixed(2), sample: true },
    { provider: 'demo', posted_at: `${d(1)}T09:31`, card: card(pick(2).id), cardholder: pick(2).name, merchant: 'NAPA Auto Parts', city: 'Drayton Valley', category: 'parts', amount: 412.18, sample: true },
  ];
  // A double fill: copy the first fuel row 50 minutes later.
  const first = rows.find(r => r.category === 'fuel');
  if (first) weird.push({ ...first, posted_at: first.posted_at.slice(0, 11) + String(Math.min(23, Number(first.posted_at.slice(11, 13)) + 1)).padStart(2, '0') + ':' + first.posted_at.slice(14, 16), litres: 74, amount: +(74 * price).toFixed(2) });
  return { rows: [...rows, ...weird], assignments: people.map(p => ({ card: card(p.id), person_id: p.id })) };
}
