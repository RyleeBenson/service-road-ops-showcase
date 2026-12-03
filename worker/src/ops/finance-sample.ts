// A year of history for the demo company, so Finance, profit and the forecast have something real to work from:
// jobs, field tickets with lines and crew, invoices that customers paid on their own habits, fuel on the cards,
// supplier costs and a truck daily cost. The oldest month arrives as a FieldCap export through the real importer,
// with a few FieldCap rows that repeat app tickets (so the dedupe shows). Fictional names only; sample=1 throughout.
// Built to tell a few stories: HV-203 lost money last month (engine repair), P-302 barely works, Magpie Lake pays late.
import type { Tenant } from './tenant';
import { localToday } from './sample';
import { addDays, daysBetween } from './finance';
import { importFieldcap } from './fieldcap';

const DAILY: Record<string, number> = { vac: 380, hydrovac: 560, pressure: 420, flushby: 400, picker: 520, tractor: 300, pickup: 60 };
const UTIL: Record<string, number> = { 'P-302': 0.18, 'HV-204': 0.5, 'T-602': 0.35, 'PK-502': 0.4 };
const LATE: Record<string, number> = { 'cu-magpie-lake-resources': 44, 'cu-coldwater-ridge-energy': 21, 'cu-larch-hill-energy': 14, 'cu-bluestem-petroleum': 10, 'cu-fireweed-oil-gas': 7, 'cu-wolf-willow-energy': 4, 'cu-silverberry-resources': 2, 'cu-kestrel-point-oil': 0 };
const OPERATOR: Record<string, RegExp> = { vac: /vac operator/i, hydrovac: /hydrovac/i, pressure: /pressure/i, flushby: /flush/i, picker: /picker/i, tractor: /truck driver/i, pickup: /supervisor/i };

function season(d: string) {
  const m = Number(d.slice(5, 7)), md = d.slice(5);
  if (md >= '03-20' && md <= '05-25') return 0.5;      // spring breakup
  if (m === 12 || m <= 2) return 1.12;                  // winter: frozen lease roads, busiest
  if (m >= 6 && m <= 8) return 0.92;
  return 1.0;
}

export async function seedSampleFinance(t: Tenant) {
  const db = t.db; const today = localToday(t.company.timezone);
  if (((await db.prepare(`SELECT COUNT(*) n FROM field_tickets WHERE sample=1 AND number LIKE 'FT-0%'`).first<{ n: number }>())?.n ?? 0) > 0) return;
  let seed = 7; const R = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const [units, people, custs, sites, prices] = await Promise.all([
    db.prepare(`SELECT u.id, u.unit_no, u.type, u.yard_id FROM units u JOIN unit_types ut ON ut.code=u.type WHERE ut.powered=1 AND u.status<>'retired' AND u.sample=1 ORDER BY u.unit_no`).all<any>().then(r => r.results),
    db.prepare(`SELECT id, name, position FROM people WHERE sample=1 AND status<>'inactive'`).all<any>().then(r => r.results),
    db.prepare(`SELECT id, name, terms_days FROM customers WHERE sample=1 ORDER BY name`).all<any>().then(r => r.results),
    db.prepare(`SELECT id, customer_id FROM sites`).all<any>().then(r => r.results),
    db.prepare(`SELECT code, customer_id, unit_type, uom, rate FROM price_items WHERE active=1`).all<any>().then(r => r.results),
  ]);
  if (!units.length || !custs.length) return;
  const rate = (code: string, cid: string) => (prices.find((p: any) => p.code === code && p.customer_id === cid) ?? prices.find((p: any) => p.code === code && !p.customer_id))?.rate ?? 0;
  const weight = custs.map((c: any, i: number) => ({ c, w: [5, 4, 3.5, 3, 2.5, 2, 1.5, 1][i % 8] }));
  const pickCust = () => { let x = R() * weight.reduce((n, w) => n + w.w, 0); for (const w of weight) { x -= w.w; if (x <= 0) return w.c; } return weight[0].c; };
  const ops = (type: string) => people.filter((p: any) => (OPERATOR[type] ?? /operator/i).test(p.position));
  const swampers = people.filter((p: any) => /swamper/i.test(p.position));
  const now = new Date().toISOString();

  // Truck daily ownership costs.
  await db.batch(units.map((u: any) => db.prepare('UPDATE units SET daily_cost=? WHERE id=? AND daily_cost IS NULL').bind(DAILY[u.type] ?? 300, u.id)));

  const appFrom = addDays(today, -335), appTo = addDays(today, -4);
  const st: D1PreparedStatement[] = [];
  const jobs = new Map<string, { id: string; number: string }>();
  let jn = 20000, tn = 8000, k = 0;
  const made: { id: string; number: string; customer_id: string; unit_id: string; date: string; subtotal: number; total: number; age: number }[] = [];
  for (let d = appFrom; d <= appTo; d = addDays(d, 1)) {
    const wd = new Date(d + 'T12:00:00Z').getUTCDay(); if (wd === 0) continue;
    for (const u of units) {
      const base = (UTIL[u.unit_no] ?? (u.type === 'pickup' ? 0.25 : 0.68)) * season(d) * (wd === 6 ? 0.45 : 1);
      if (R() > base) continue;
      const cu = pickCust(); const week = Math.floor(daysBetween('2025-01-05', d) / 7);
      const jk = `${cu.id}|${week}|${u.type}`;
      if (!jobs.has(jk)) {
        const id = `j-h${++jn}`, number = `J-${jn}`; jobs.set(jk, { id, number });
        const cs = sites.filter((s: any) => s.customer_id === cu.id); const site = cs.length ? cs[Math.floor(R() * cs.length)].id : null;
        const title = ({ vac: 'Tank and sump cleanout', hydrovac: 'Daylighting for pipeline tie-in', pressure: 'Pressure test and flowline flush', flushby: 'Well service flush-by', picker: 'Equipment moves', tractor: 'Fluid hauling', pickup: 'Supervision and hot shots' } as any)[u.type] ?? 'Field service';
        st.push(db.prepare(`INSERT INTO jobs (id,number,customer_id,site_id,title,scope,status,priority,req_date,req_start,hours,needs,crew_size,contact_id,po,notes,sample,created_by,created_at,updated_at) VALUES (?,?,?,?,?,'','invoiced','normal',?,'07:00',10,?,1,NULL,?,'',1,'Office',?,?)`)
          .bind(id, number, cu.id, site, title, d, JSON.stringify([{ type: u.type, qty: 1 }]), `PO-${3000 + (jn % 900)}`, d + 'T14:00:00.000Z', d + 'T14:00:00.000Z'));
      }
      const job = jobs.get(jk)!;
      const hours = Math.round((7 + R() * 5) * 4) / 4; const startH = 6 + Math.floor(R() * 3);
      const start = `${d}T${String(startH).padStart(2, '0')}:00`, end = new Date(Date.parse(start + ':00Z') + hours * 3600_000).toISOString().slice(0, 16);
      const op = ops(u.type); const o = op.length ? op[k % op.length] : people[k % people.length];
      const crew = [{ person_id: o.id, name: o.name, role: 'operator' }];
      if (['hydrovac', 'vac'].includes(u.type) && R() < 0.45 && swampers.length) { const s = swampers[k % swampers.length]; crew.push({ person_id: s.id, name: s.name, role: 'swamper' }); }
      const code = u.type.toUpperCase(); const lines: [string, string, string, string, number, number][] = [];
      lines.push([code, `${u.type === 'pickup' ? 'Pickup' : code[0] + code.slice(1).toLowerCase()} truck`, 'equipment', 'hr', hours, rate(code, cu.id)]);
      if (crew.length > 1) lines.push(['SWAMPER', 'Swamper', 'labour', 'hr', hours, rate('SWAMPER', cu.id)]);
      lines.push(['KM', 'Mileage', 'mileage', 'km', Math.round(60 + R() * 180), rate('KM', cu.id)]);
      if (u.type === 'vac' && R() < 0.6) lines.push(['DISPOSAL', 'Disposal', 'material', 'm3', Math.round(8 + R() * 22), rate('DISPOSAL', cu.id)]);
      const sub = Math.round(lines.reduce((n, l) => n + l[4] * l[5], 0) * 100) / 100, gst = Math.round(sub * 5) / 100, total = Math.round((sub + gst) * 100) / 100;
      const id = `ft-h${++tn}`, number = `FT-0${tn}`;
      const age = daysBetween(d, today);
      st.push(db.prepare(`INSERT INTO field_tickets (id,number,client_id,job_id,booking_id,customer_id,site_id,unit_id,work_date,start_at,end_at,km,crew,po,afe,cost_code,description,status,subtotal,gst,total,signed_name,signature,signed_at,signed_via,approval_token,approval_email,dispute_reason,approved_by,approved_at,invoice_id,sample,created_by,created_at,updated_at) VALUES (?,?,NULL,?,NULL,?,NULL,?,?,?,?,?,?,?,'','','',?,?,?,?,?,'',?,'onsite',NULL,'','','Office',?,NULL,1,'Field crew',?,?)`)
        .bind(id, number, job.id, cu.id, u.id, d, start, end, lines.find(l => l[0] === 'KM')?.[4] ?? 0, JSON.stringify(crew), `PO-${3000 + (jn % 900)}`, 'approved', sub, gst, total, ['R. Okafor', 'D. Lavoie', 'M. Chen', 'J. Whitford', 'S. Bains'][k % 5], end + ':00.000Z', addDays(d, 2) + 'T17:00:00.000Z', end + ':00.000Z', end + ':00.000Z'));
      lines.forEach((l, i) => st.push(db.prepare('INSERT INTO ticket_lines (id,ticket_id,price_item_id,code,label,kind,uom,qty,rate,amount,book_rate,sort) VALUES (?,?,NULL,?,?,?,?,?,?,?,?,?)').bind(`tl-h${tn}-${i}`, id, l[0], l[1], l[2], l[3], l[4], l[5], Math.round(l[4] * l[5] * 100) / 100, l[5], i)));
      made.push({ id, number, customer_id: cu.id, unit_id: u.id, date: d, subtotal: sub, total, age });
      // Fuel on the card (the demo's own card feed covers the last two weeks).
      if (u.type !== 'pickup' || R() < 0.5) {
        const litres = u.type === 'pickup' ? Math.round(55 + R() * 30) : Math.round(150 + hours * 14 + R() * 60); const price = 1.52 + R() * 0.12;
        const amt = Math.round(litres * price * 105) / 100;
        st.push(db.prepare(`INSERT INTO card_transactions (id,provider,posted_at,card,cardholder,person_id,unit_id,job_id,merchant,city,category,litres,amount,odometer_km,flags,review,review_note,sample) VALUES (?,'demo',?,?,?,?,?,?,?,?,'fuel',?,?,NULL,'[]','ok','',1)`)
          .bind(`cx-h${tn}`, `${d}T${String(Math.max(5, startH - 1)).padStart(2, '0')}:${String(10 + (k % 40)).padStart(2, '0')}`, String(4100 + (k % 23)), o.name, o.id, u.id, job.id, ['Petro-Canada cardlock', 'Esso cardlock', 'Shell Flying J', 'Co-op cardlock'][k % 4], ['Drayton Valley', 'Whitecourt', 'Edson', 'Fox Creek'][k % 4], litres, amt));
      }
      k++;
    }
  }
  // Story: HV-203 earned well until an engine failure last month; P-302 barely works.
  const costRows: [string, string, string, string, number, string | null, string | null, string][] = [];
  for (let m = 1; m <= 11; m++) for (const u of units) {
    if (u.type === 'pickup' && R() < 0.6) continue;
    const d = addDays(today, -27 - Math.floor((m - 1) * 30.4 + R() * 25)); if (d < appFrom) continue;
    const pick = R();
    if (pick < 0.45) costRows.push([d, 'parts', ['Kenworth Edmonton', 'NAPA Whitecourt', 'Peterbilt Nisku'][k++ % 3], `INV-${40000 + k}`, Math.round(180 + R() * 1400), u.id, null, 'Filters, belts and hoses']);
    else if (pick < 0.75) costRows.push([d, 'repairs', ['Westcan Hydraulics', 'Drayton Valley Truck Repair', 'Whitecourt Diesel'][k++ % 3], `WO-${7100 + k}`, Math.round(600 + R() * 2600), u.id, null, ['Vac pump service', 'Air system repair', 'Hydraulic leak, replaced lines', 'Brake job'][k % 4]]);
    else if (pick < 0.85) costRows.push([d, 'tires', 'Kal Tire Drayton Valley', `KT-${5500 + k++}`, Math.round(1800 + R() * 2600), u.id, null, 'Drive tires, mount and balance']);
  }
  const hv203 = units.find((u: any) => u.unit_no === 'HV-203');
  if (hv203) { costRows.push([addDays(today, -38), 'repairs', 'Whitecourt Diesel', 'WO-7999', 16840, hv203.id, null, 'Engine rebuild after coolant failure; 9 days down']); costRows.push([addDays(today, -31), 'rental', 'United Rentals Nisku', 'UR-22811', 3150, hv203.id, null, 'Rental hydrovac while HV-203 was down']); }
  // Disposal billed to jobs (vac work).
  for (const [jk, j] of [...jobs.entries()].filter(([jk]) => jk.endsWith('|vac')).filter((_, i) => i % 4 === 0)) {
    const jd = made.find(m2 => m2.customer_id === jk.split('|')[0] && Math.floor(daysBetween('2025-01-05', m2.date) / 7) === Number(jk.split('|')[1]));
    if (jd && jd.date < addDays(today, -27)) costRows.push([jd.date, 'disposal', ['Secure Energy Drayton Valley', 'Tervita Whitecourt'][k++ % 2], `DS-${88000 + k}`, Math.round(300 + R() * 900), null, j.id, 'Produced water and sludge disposal']);
  }
  for (const c of costRows) st.push(db.prepare('INSERT INTO costs (id,vendor,ref,cost_date,category,subtotal,gst,total,unit_id,job_id,description,capture_id,sample,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,1,?,?)')
    .bind(`cost-h${k++}`, c[2], c[3], c[0], c[1], c[4], Math.round(c[4] * 5) / 100, Math.round(c[4] * 105) / 100, c[5], c[6], c[7], 'Capture', c[0] + 'T16:00:00.000Z'));
  // HV-203 sat in the shop for the repair: remove its tickets in those 9 days.
  const down = hv203 ? made.filter(m2 => m2.unit_id === hv203.id && m2.date >= addDays(today, -46) && m2.date <= addDays(today, -37)) : [];
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  if (down.length) await db.batch(down.flatMap(m2 => [db.prepare('DELETE FROM ticket_lines WHERE ticket_id=?').bind(m2.id), db.prepare('DELETE FROM field_tickets WHERE id=?').bind(m2.id), db.prepare('DELETE FROM card_transactions WHERE id=?').bind(m2.id.replace('ft-h', 'cx-h'))]));
  const kept = made.filter(m2 => !down.includes(m2));

  // Invoices: per customer, twice a month; paid on each customer's habits.
  const inv: D1PreparedStatement[] = []; let inN = 4000;
  const groups = new Map<string, typeof kept>();
  for (const m2 of kept) { if (m2.age < 12) continue; const half = m2.date.slice(0, 8) + (Number(m2.date.slice(8)) <= 15 ? '15' : 'end'); const g = `${m2.customer_id}|${half}`; groups.set(g, [...(groups.get(g) ?? []), m2]); }
  for (const [g, list] of groups) {
    const [cid, half] = g.split('|'); const cu = custs.find((c: any) => c.id === cid);
    const last = list.reduce((a, b) => a.date > b.date ? a : b).date;
    const issue = half.endsWith('15') ? addDays(half.slice(0, 8) + '15', 3) : addDays(addDays(last.slice(0, 8) + '28', 4).slice(0, 8) + '01', 2);
    if (issue > addDays(today, -1)) continue;
    const due = addDays(issue, cu?.terms_days ?? 30);
    const late = (LATE[cid] ?? 7) + Math.round((R() - 0.5) * 10);
    const paidOn = addDays(due, Math.max(-5, late));
    const paid = paidOn < today;
    const id = `inv-h${++inN}`;
    const sub = Math.round(list.reduce((n, x) => n + x.subtotal, 0) * 100) / 100, total = Math.round(list.reduce((n, x) => n + x.total, 0) * 100) / 100;
    inv.push(db.prepare(`INSERT INTO invoices (id,number,customer_id,status,issue_date,due_date,po,afe,subtotal,gst,total,notes,exported_at,sample,created_by,created_at,updated_at,paid_at) VALUES (?,?,?,?,?,?,'','',?,?,?,'',?,1,'Office',?,?,?)`)
      .bind(id, `INV-${inN}`, cid, paid ? 'paid' : 'sent', issue, due, sub, Math.round((total - sub) * 100) / 100, total, issue + 'T18:00:00.000Z', issue + 'T18:00:00.000Z', (paid ? paidOn : issue) + 'T18:00:00.000Z', paid ? paidOn + 'T18:00:00.000Z' : ''));
    for (const x of list) inv.push(db.prepare(`UPDATE field_tickets SET status='invoiced', invoice_id=? WHERE id=?`).bind(id, x.id));
  }
  for (let i = 0; i < inv.length; i += 100) await db.batch(inv.slice(i, i + 100));
  await db.prepare(`UPDATE invoices SET paid_at=updated_at WHERE status='paid' AND paid_at=''`).run();

  // The month before the app: a FieldCap export through the real importer, plus a few rows the app already has.
  const fcRows: string[] = ['Ticket #,Date,Customer,Unit,Service,Hours,Subtotal,Status,Location'];
  let fn = 51200;
  for (let d = addDays(today, -365); d < appFrom; d = addDays(d, 1)) {
    const wd = new Date(d + 'T12:00:00Z').getUTCDay(); if (wd === 0) continue;
    for (const u of units) {
      if (R() > (UTIL[u.unit_no] ?? 0.62) * season(d) * (wd === 6 ? 0.45 : 1)) continue;
      const cu = pickCust(); const h = Math.round((7 + R() * 5) * 4) / 4; const amt = Math.round((h * rate(u.type.toUpperCase(), cu.id) + 120 * 2.4) * 100) / 100;
      fcRows.push(`FC-${++fn},${d},"${cu.name}",${u.unit_no},${u.type},${h},${amt},Approved,`);
    }
  }
  for (const m2 of kept.filter((_, i) => i % 97 === 5).slice(0, 5)) { const cu = custs.find((c: any) => c.id === m2.customer_id); const u = units.find((x: any) => x.id === m2.unit_id); fcRows.push(`FC-${++fn},${m2.date},"${cu?.name}",${u?.unit_no},${u?.type},10,${m2.subtotal},Approved,`); }
  await importFieldcap(t, fcRows.join('\n'), { source: 'email', file: 'fieldcap-tickets-export.csv', from: 'reports@fieldcap.example', subject: 'Scheduled export: Tickets', actor: 'FieldCap email', sample: true });
  void now;
}

export async function clearSampleFinance(db: D1Database) {
  await db.batch([
    db.prepare(`DELETE FROM ticket_lines WHERE ticket_id IN (SELECT id FROM field_tickets WHERE sample=1 AND number LIKE 'FT-0%')`),
    db.prepare(`DELETE FROM field_tickets WHERE sample=1 AND number LIKE 'FT-0%'`),
    db.prepare(`DELETE FROM invoices WHERE sample=1 AND id LIKE 'inv-h%'`),
    db.prepare(`DELETE FROM jobs WHERE sample=1 AND id LIKE 'j-h%'`),
    db.prepare(`DELETE FROM card_transactions WHERE sample=1 AND id LIKE 'cx-h%'`),
    db.prepare(`DELETE FROM costs WHERE sample=1 AND id LIKE 'cost-h%'`),
    db.prepare('DELETE FROM tickets WHERE sample=1'), db.prepare('DELETE FROM import_batches WHERE sample=1'),
  ]);
}
