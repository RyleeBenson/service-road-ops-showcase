// SAMPLE DATA. A realistic Alberta vac/hydrovac fleet, crew and week of work so the board can be shown
// before Pilot Field Co sends its real lists. Every row is flagged sample=1 and can be removed in one go.
// Customers are real operators with real Petrinex facilities as sites; the jobs, contacts and people are invented.
import { addDays, qualify, serviceState, type Cert, type Person, type UnitType } from './rules';
import { logEvents, type EventIn } from './timeline';

export const localToday = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const YARDS = [
  { id: 'dv', name: 'Drayton Valley yard', address: 'Industrial Park, Drayton Valley, AB', lat: 53.2227, lon: -114.9772 },
  { id: 'wc', name: 'Whitecourt yard', address: 'Hwy 43 service road, Whitecourt, AB', lat: 54.1430, lon: -115.6850 },
  { id: 'nk', name: 'Nisku yard', address: 'Nisku Industrial Park, Leduc County, AB', lat: 53.3370, lon: -113.5270 },
];

export const UNIT_TYPES: (UnitType & { sort: number })[] = [
  { code: 'vac', label: 'Vac truck', licence_class: 3, air_brake: 1, tickets: '["H2S Alive","Standard First Aid","TDG","WHMIS"]', crew_size: 1, powered: 1, sort: 10 },
  { code: 'hydrovac', label: 'Hydrovac', licence_class: 3, air_brake: 1, tickets: '["H2S Alive","Standard First Aid","Ground Disturbance 201","WHMIS"]', crew_size: 2, powered: 1, sort: 20 },
  { code: 'pressure', label: 'Pressure truck', licence_class: 3, air_brake: 1, tickets: '["H2S Alive","Standard First Aid","TDG"]', crew_size: 1, powered: 1, sort: 30 },
  { code: 'flushby', label: 'Flush-by unit', licence_class: 3, air_brake: 1, tickets: '["H2S Alive","Standard First Aid","WHMIS"]', crew_size: 2, powered: 1, sort: 40 },
  { code: 'picker', label: 'Picker truck', licence_class: 1, air_brake: 1, tickets: '["H2S Alive","Standard First Aid","Rigging & Signalling"]', crew_size: 2, powered: 1, sort: 50 },
  { code: 'tractor', label: 'Tractor', licence_class: 1, air_brake: 1, tickets: '["H2S Alive","Standard First Aid","TDG"]', crew_size: 1, powered: 1, sort: 60 },
  { code: 'pickup', label: 'Pickup', licence_class: 5, air_brake: 0, tickets: '["H2S Alive","Standard First Aid"]', crew_size: 1, powered: 1, sort: 80 },
  { code: 'tank', label: 'Tank (400 bbl)', licence_class: 5, air_brake: 0, tickets: '[]', crew_size: 0, powered: 0, sort: 90 },
  { code: 'lighttower', label: 'Light tower', licence_class: 5, air_brake: 0, tickets: '[]', crew_size: 0, powered: 0, sort: 95 },
];

// unit_no, type, yard, make, model, year, capacity
const UNITS: [string, string, string, string, string, number, string][] = [
  ['V-101', 'vac', 'dv', 'Kenworth', 'T880', 2022, '16 m³'], ['V-102', 'vac', 'dv', 'Kenworth', 'T880', 2021, '16 m³'],
  ['V-103', 'vac', 'dv', 'Western Star', '49X', 2023, '18 m³'], ['V-104', 'vac', 'dv', 'Peterbilt', '567', 2019, '14 m³'],
  ['HV-201', 'hydrovac', 'dv', 'Kenworth', 'T880 · Tornado F4', 2023, '12 m³ debris'], ['HV-202', 'hydrovac', 'dv', 'Kenworth', 'T880 · Tornado F4', 2020, '12 m³ debris'],
  ['P-301', 'pressure', 'dv', 'Freightliner', 'M2 106', 2021, '70 MPa triplex'], ['FB-401', 'flushby', 'dv', 'Western Star', '4700', 2018, '10 m³'],
  ['PK-501', 'picker', 'dv', 'Peterbilt', '567 · Manitex 40124', 2020, '36 t'], ['T-601', 'tractor', 'dv', 'Kenworth', 'W990', 2022, 'Tri-axle'],
  ['PU-901', 'pickup', 'dv', 'Ford', 'F-350', 2024, ''], ['PU-902', 'pickup', 'dv', 'Ram', '3500', 2023, ''],
  ['TK-801', 'tank', 'dv', 'Bandit', '400 bbl', 2016, '400 bbl'], ['LT-851', 'lighttower', 'dv', 'Magnum', 'MLT6S', 2021, ''],
  ['V-105', 'vac', 'wc', 'Kenworth', 'T880', 2022, '16 m³'], ['V-106', 'vac', 'wc', 'Mack', 'Granite', 2020, '14 m³'],
  ['HV-203', 'hydrovac', 'wc', 'Peterbilt', '567 · Vactor HXX', 2022, '10 m³ debris'], ['P-302', 'pressure', 'wc', 'Freightliner', 'M2 106', 2019, '70 MPa triplex'],
  ['T-602', 'tractor', 'wc', 'Peterbilt', '389', 2021, 'Tandem'], ['PU-903', 'pickup', 'wc', 'Ford', 'F-250', 2022, ''],
  ['V-107', 'vac', 'nk', 'Western Star', '49X', 2024, '18 m³'], ['HV-204', 'hydrovac', 'nk', 'Kenworth', 'T880 · Tornado F4', 2024, '12 m³ debris'],
  ['PK-502', 'picker', 'nk', 'Kenworth', 'T880 · National 1300H', 2021, '30 t'], ['PU-904', 'pickup', 'nk', 'Chevrolet', 'Silverado 3500', 2023, ''],
  ['TK-802', 'tank', 'nk', 'Bandit', '400 bbl', 2017, '400 bbl'],
];

// name, position, yard, class, air brake, extra tickets
const PEOPLE: [string, string, string, number, number, string[]][] = [
  ['Dale Kowalchuk', 'Vac operator', 'dv', 1, 1, ['TDG', 'WHMIS']], ['Brent Lefebvre', 'Vac operator', 'dv', 3, 1, ['TDG', 'WHMIS']],
  ['Kyle Sawchuk', 'Vac operator', 'dv', 3, 1, ['TDG', 'WHMIS']], ['Travis Nguyen', 'Hydrovac operator', 'dv', 3, 1, ['Ground Disturbance 201', 'WHMIS', 'TDG']],
  ['Jordan McAllister', 'Hydrovac operator', 'dv', 1, 1, ['Ground Disturbance 201', 'WHMIS', 'TDG']], ['Cody Hryniuk', 'Swamper', 'dv', 5, 0, ['Ground Disturbance 201', 'WHMIS']],
  ['Ashley Fournier', 'Swamper', 'dv', 5, 0, ['Ground Disturbance 201', 'WHMIS', 'TDG']], ['Ryan Olsen', 'Pressure truck operator', 'dv', 3, 1, ['TDG', 'WHMIS']],
  ['Mike Bouchard', 'Flush-by operator', 'dv', 3, 1, ['WHMIS', 'TDG']], ['Darren Pelletier', 'Picker operator', 'dv', 1, 1, ['Rigging & Signalling', 'TDG']],
  ['Shane Wiebe', 'Truck driver', 'dv', 1, 1, ['TDG', 'WHMIS']], ['Colton Bergstrom', 'Field supervisor', 'dv', 5, 0, ['Ground Disturbance 201', 'TDG', 'WHMIS', 'Rigging & Signalling']],
  ['Tyler Moen', 'Vac operator', 'wc', 3, 1, ['TDG', 'WHMIS']], ['Garrett Chalifoux', 'Vac operator', 'wc', 1, 1, ['TDG', 'WHMIS']],
  ['Josh Arcand', 'Hydrovac operator', 'wc', 3, 1, ['Ground Disturbance 201', 'WHMIS']], ['Kayla Roy', 'Swamper', 'wc', 5, 0, ['Ground Disturbance 201', 'WHMIS']],
  ['Derek Thibault', 'Pressure truck operator', 'wc', 3, 1, ['TDG', 'WHMIS']], ['Wade Lindgren', 'Truck driver', 'wc', 1, 1, ['TDG', 'WHMIS']],
  ['Nolan Fehr', 'Vac operator', 'nk', 3, 1, ['TDG', 'WHMIS']], ['Evan Kaminski', 'Hydrovac operator', 'nk', 3, 1, ['Ground Disturbance 201', 'WHMIS', 'TDG']],
  ['Brianna Dumont', 'Swamper', 'nk', 5, 0, ['Ground Disturbance 201', 'WHMIS']], ['Curtis Halvorson', 'Picker operator', 'nk', 1, 1, ['Rigging & Signalling', 'TDG']],
  ['Logan Petrie', 'Swamper', 'nk', 5, 0, ['WHMIS']],
];

export const CUSTOMERS: [string, string, string][] = [
  ['VERMILION ENERGY INC.', 'Vermilion Energy', 'signed'], ['CENOVUS ENERGY INC.', 'Cenovus Energy', 'signed'],
  ['INPLAY OIL CORP.', 'InPlay Oil', 'signed'], ['BONTERRA ENERGY CORP.', 'Bonterra Energy', 'signed'],
  ['SATURN OIL & GAS INC.', 'Saturn Oil & Gas', 'pending'], ['WHITECAP RESOURCES INC.', 'Whitecap Resources', 'signed'],
  ['BACCALIEU ENERGY INC.', 'Baccalieu Energy', 'none'], ['JOURNEY ENERGY INC.', 'Journey Energy', 'signed'],
];

// title, unit needs, hours, crew per unit, scope
const WORK: [string, { type: string; qty: number }[], number, number, string][] = [
  ['Battery tank clean-out', [{ type: 'vac', qty: 1 }], 8, 1, 'Clean out production tank bottoms, haul to approved disposal. Confined space standby by operator.'],
  ['Produced water haul', [{ type: 'vac', qty: 1 }], 10, 1, 'Load out produced water from battery tanks to disposal. Customer-supplied manifests.'],
  ['Hydrovac daylighting at pipeline crossing', [{ type: 'hydrovac', qty: 1 }], 9, 2, 'Daylight 4 crossings ahead of tie-in. Line locates are booked; ground disturbance permit on site.'],
  ['Pressure test new flowline', [{ type: 'pressure', qty: 1 }], 6, 1, 'Hydrotest new 3" flowline to 9.9 MPa, 1 h hold, chart recorder.'],
  ['Flush-by on pumpjack well', [{ type: 'flushby', qty: 1 }], 8, 2, 'Hot flush tubing, wax cut, return well to production.'],
  ['Set tank on new lease', [{ type: 'picker', qty: 1 }, { type: 'tank', qty: 1 }], 7, 2, 'Pick and set 400 bbl tank, level on mats. Haul tank from yard.'],
  ['Sump clean-out', [{ type: 'vac', qty: 1 }], 6, 1, 'Vac out flare knockout sump and dispose.'],
  ['Line locate + hydrovac excavation', [{ type: 'hydrovac', qty: 1 }], 10, 2, 'Expose foreign line for crossing agreement; photos for the line owner.'],
  ['Wellsite spill clean-up', [{ type: 'vac', qty: 1 }, { type: 'pickup', qty: 1 }], 8, 1, 'Recover spilled emulsion inside the lease berm; supervisor to document.'],
  ['Move equipment to new pad', [{ type: 'tractor', qty: 1 }], 9, 1, 'Haul skid and tank package to the new pad. Pilot vehicle not required.'],
  ['Night tank watch + lighting', [{ type: 'lighttower', qty: 1 }, { type: 'pickup', qty: 1 }], 12, 1, 'Light tower and tank watch during flowback.'],
];

export async function hasSample(db: D1Database) {
  return ((await db.prepare('SELECT (SELECT COUNT(*) FROM units WHERE sample=1)+(SELECT COUNT(*) FROM people WHERE sample=1) n').first<{ n: number }>())?.n ?? 0) > 0;
}

export async function clearSample(db: D1Database) {
  // Bookings anyone made on sample trucks or sample jobs go too, as do timeline entries about sample records.
  const sampleBooking = `SELECT id FROM bookings WHERE sample=1 OR unit_id IN (SELECT id FROM units WHERE sample=1) OR job_id IN (SELECT id FROM jobs WHERE sample=1)`;
  const sampleEvent = `SELECT id FROM events WHERE sample=1 OR id IN (SELECT event_id FROM event_links WHERE (entity='unit' AND entity_id IN (SELECT id FROM units WHERE sample=1))
    OR (entity='person' AND entity_id IN (SELECT id FROM people WHERE sample=1)) OR (entity='customer' AND entity_id IN (SELECT id FROM customers WHERE sample=1)) OR (entity='job' AND entity_id IN (SELECT id FROM jobs WHERE sample=1)))`;
  await db.batch([
    db.prepare(`DELETE FROM crew WHERE booking_id IN (${sampleBooking}) OR person_id IN (SELECT id FROM people WHERE sample=1)`),
    db.prepare(`DELETE FROM bookings WHERE id IN (${sampleBooking})`),
    db.prepare(`DELETE FROM events WHERE id IN (${sampleEvent})`),
    db.prepare('DELETE FROM event_links WHERE event_id NOT IN (SELECT id FROM events)'),
    db.prepare('DELETE FROM certifications WHERE person_id IN (SELECT id FROM people WHERE sample=1)'),
    db.prepare('DELETE FROM time_off WHERE person_id IN (SELECT id FROM people WHERE sample=1)'),
    db.prepare('DELETE FROM contacts WHERE customer_id IN (SELECT id FROM customers WHERE sample=1)'),
    db.prepare('DELETE FROM sites WHERE customer_id IN (SELECT id FROM customers WHERE sample=1)'),
    db.prepare('DELETE FROM jobs WHERE sample=1'),
    db.prepare('DELETE FROM customers WHERE sample=1'),
    db.prepare('DELETE FROM people WHERE sample=1'),
    db.prepare('DELETE FROM units WHERE sample=1'),
    // A sample yard that real (imported) units or people now use becomes a real yard instead of being deleted.
    db.prepare('UPDATE yards SET sample=0 WHERE sample=1 AND id IN (SELECT yard_id FROM units WHERE yard_id IS NOT NULL UNION SELECT yard_id FROM people WHERE yard_id IS NOT NULL)'),
    db.prepare('DELETE FROM yards WHERE sample=1'),
  ]);
}

/** Types are company configuration, not sample data: always ensure the standard set exists. */
export async function ensureUnitTypes(db: D1Database) {
  await db.batch(UNIT_TYPES.map(t => db.prepare('INSERT OR IGNORE INTO unit_types (code,label,licence_class,air_brake,tickets,crew_size,powered,sort) VALUES (?,?,?,?,?,?,?,?)')
    .bind(t.code, t.label, t.licence_class, t.air_brake, t.tickets, t.crew_size, t.powered, t.sort)));
}

// Presentation mode (public demos): clearly fictional operators, generic site names, no "(sample)" labels.
// Real Petrinex coordinates are kept so maps and drive times stay true to Alberta geography.
export const FICTIONAL = ['Silverberry Resources', 'Fireweed Oil & Gas', 'Bluestem Petroleum', 'Magpie Lake Resources', 'Larch Hill Energy', 'Kestrel Point Oil', 'Coldwater Ridge Energy', 'Wolf Willow Energy'];
const FOREMEN = ['Kim Larsen', 'Ray Okafor', 'Jen Bouchard', 'Marcus Lee', 'Tara Yellowbird', 'Glen Hutchins', 'Priya Nair', 'Doug Fenske'];

export async function loadSample(db: D1Database, today: string, actor: string, presentation = false) {
  await clearSample(db);
  await ensureUnitTypes(db);
  const R = rng(20261127);
  const pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)];
  const now = new Date().toISOString();
  const D = (n: number) => addDays(today, n);
  const stmts: D1PreparedStatement[] = [];

  for (const y of YARDS) stmts.push(db.prepare('INSERT INTO yards (id,name,address,lat,lon,sample) VALUES (?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET lat=COALESCE(yards.lat, excluded.lat), lon=COALESCE(yards.lon, excluded.lon)').bind(y.id, y.name, y.address, y.lat, y.lon));

  // ---- fleet ----
  const units = UNITS.map(([no, type, yard, make, model, year, cap], i) => {
    const t = UNIT_TYPES.find(x => x.code === type)!;
    const u: any = {
      id: 'u-' + no.toLowerCase(), unit_no: no, type, yard_id: yard, make, model, year, capacity: cap, status: 'active', status_note: '',
      vin: `${['1XK', '2NP', '1FU', '5KJ'][i % 4]}${String(100000 + Math.floor(R() * 899999))}${'ABCDEFGH'[i % 8]}${String(Math.floor(R() * 90000) + 10000)}`.slice(0, 17),
      plate: t.powered ? `${['B', 'C', 'D'][i % 3]}${'KLMNPRST'[i % 8]}${Math.floor(R() * 9000 + 1000)}` : `T${Math.floor(R() * 90000 + 10000)}`,
      reg_expiry: D(40 + Math.floor(R() * 300)), cvip_expiry: t.powered || type === 'tank' ? D(30 + Math.floor(R() * 330)) : null,
      odometer_km: t.powered ? Math.floor((2026 - year + 0.5) * (52000 + R() * 30000)) : null,
      engine_hours: t.powered && type !== 'pickup' ? Math.floor((2026 - year + 0.5) * (1400 + R() * 800)) : null,
      service_interval_days: t.powered ? (type === 'pickup' ? 120 : 90) : 365, service_interval_km: t.powered ? (type === 'pickup' ? 12000 : 25000) : null,
      service_interval_hours: t.powered && type !== 'pickup' ? 500 : null,
      day_rate: ({ vac: 1650, hydrovac: 2400, pressure: 1900, flushby: 2100, picker: 2600, tractor: 1800, pickup: 350, tank: 180, lighttower: 140 } as any)[type],
    };
    u.last_service_date = D(-Math.floor(R() * 70) - 5);
    u.service_due_date = addDays(u.last_service_date, u.service_interval_days);
    u.last_service_km = u.odometer_km ? u.odometer_km - Math.floor(R() * 15000) : null;
    u.last_service_hours = u.engine_hours ? u.engine_hours - Math.floor(R() * 300) : null;
    return u;
  });
  const U = (no: string) => units.find(u => u.unit_no === no)!;
  // Situations a dispatcher deals with every week:
  Object.assign(U('HV-202'), { status: 'in_shop', status_note: 'Boom hydraulic leak, parts on order. Back ' + D(3) });
  Object.assign(U('PU-903'), { status: 'out_of_service', status_note: 'Cracked windshield, failed pre-trip inspection' });
  Object.assign(U('V-104'), { service_due_date: D(2), last_service_date: addDays(D(2), -90) });            // drops out in two days
  Object.assign(U('T-602'), { service_due_date: D(5), last_service_date: addDays(D(5), -90) });
  Object.assign(U('P-302'), { cvip_expiry: D(11) });
  Object.assign(U('V-106'), { last_service_km: U('V-106').odometer_km - 24400 });                         // 600 km from its km-based service
  Object.assign(U('HV-203'), { last_service_hours: U('HV-203').engine_hours - 512 });                       // over its 500 h interval: blocked                                                        // CVIP warning
  for (const u of units) {
    stmts.push(db.prepare(`INSERT INTO units (id,unit_no,type,make,model,year,vin,plate,yard_id,status,status_note,reg_expiry,cvip_expiry,odometer_km,engine_hours,service_interval_days,service_interval_km,last_service_date,last_service_km,service_due_date,capacity,day_rate,notes,service_interval_hours,last_service_hours,sample,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`).bind(u.id, u.unit_no, u.type, u.make, u.model, u.year, u.vin, u.plate, u.yard_id, u.status, u.status_note, u.reg_expiry, u.cvip_expiry,
      u.odometer_km, u.engine_hours, u.service_interval_days, u.service_interval_km, u.last_service_date, u.last_service_km, u.service_due_date, u.capacity, u.day_rate, '', u.service_interval_hours, u.last_service_hours, now, now));
  }

  // ---- people + tickets ----
  const people: (Person & { position: string })[] = [];
  const certs: (Cert & { id: string; issued: string })[] = [];
  PEOPLE.forEach(([name, position, yard, cls, ab, extra], i) => {
    const id = 'p-' + name.toLowerCase().replace(/[^a-z]+/g, '-');
    people.push({ id, name, position, yard_id: yard, licence_class: cls, air_brake: ab, licence_expiry: D(200 + Math.floor(R() * 1200)), status: 'active' });
    for (const t of ['H2S Alive', 'Standard First Aid', ...extra]) {
      const life = t === 'H2S Alive' || t === 'Standard First Aid' || t === 'TDG' ? 3 : t === 'WHMIS' ? 1 : 3;
      const issued = D(-Math.floor(R() * life * 340) - 10);
      certs.push({ id: `c-${i}-${t.replace(/\W+/g, '').toLowerCase()}`, person_id: id, name: t, issued, expires: addDays(issued, life * 365) });
    }
  });
  const P = (n: string) => people.find(p => p.name === n)!;
  const C = (n: string, t: string) => certs.find(c => c.person_id === P(n).id && c.name === t)!;
  // Expired and expiring tickets, so qualification matching has something to catch:
  C('Kyle Sawchuk', 'H2S Alive').expires = D(-6);                  // expired: can't be put on any unit until renewed
  C('Josh Arcand', 'Ground Disturbance 201').expires = D(9);       // expiring soon: warns
  C('Brent Lefebvre', 'TDG').expires = D(20);
  const people2 = people.map(p => ({ ...p, phone: `780-555-${String(1000 + Math.floor(R() * 8999))}`, email: `${p.name.toLowerCase().replace(/[^a-z ]/g, '').replace(' ', '.')}@${presentation ? 'northbound.example' : 'pilot-sample.test'}` }));
  for (const p of people2) stmts.push(db.prepare(`INSERT INTO people (id,name,position,yard_id,phone,email,licence_class,air_brake,licence_expiry,status,on_call,notes,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
    .bind(p.id, p.name, p.position, p.yard_id, p.phone, p.email, p.licence_class, p.air_brake, p.licence_expiry, p.status, '', '', now, now));
  for (const c of certs) stmts.push(db.prepare('INSERT INTO certifications (id,person_id,name,issued,expires) VALUES (?,?,?,?,?)').bind(c.id, c.person_id, c.name, c.issued, c.expires));
  const off = [
    { id: 'off-1', person_id: P('Ryan Olsen').id, start_date: D(0), end_date: D(1), reason: 'Days off (rotation)' },
    { id: 'off-2', person_id: P('Garrett Chalifoux').id, start_date: D(3), end_date: D(6), reason: 'Vacation' },
    { id: 'off-3', person_id: P('Ashley Fournier').id, start_date: D(4), end_date: D(4), reason: 'Medical appointment' },
  ];
  for (const o of off) stmts.push(db.prepare('INSERT INTO time_off (id,person_id,start_date,end_date,reason) VALUES (?,?,?,?,?)').bind(o.id, o.person_id, o.start_date, o.end_date, o.reason));

  // ---- customers + real Petrinex sites near the yards ----
  const customers: { id: string; name: string; key: string; sites: any[]; contact: string }[] = [];
  for (const [ci, [key, realName, msa]] of CUSTOMERS.entries()) {
    const name = presentation ? FICTIONAL[ci] : realName;
    const id = 'cu-' + name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '');
    const fac = (await db.prepare(`SELECT id,name,lsd,lat,lon FROM facilities WHERE operator=? AND status='ACTIVE' AND lat BETWEEN 52.9 AND 54.4 AND lon BETWEEN -116.2 AND -113.4 AND type='BT' ORDER BY id LIMIT 40`).bind(key).all<any>()).results;
    const chosen = fac.filter((_, i) => i % Math.max(1, Math.floor(fac.length / 4)) === 0).slice(0, 4);
    const sites = chosen.map((f, i) => ({ id: `s-${id.slice(3)}-${i}`, customer_id: id, name: presentation ? `${name.split(' ')[0]} battery ${String(f.lsd).split('-').slice(0, 2).join('-')}` : f.name, lsd: f.lsd, facility_id: presentation ? '' : f.id, lat: f.lat, lon: f.lon }));
    const contact = `ct-${id.slice(3)}`;
    customers.push({ id, name, key, sites, contact });
    stmts.push(db.prepare('INSERT INTO customers (id,name,operator_key,msa_status,rate_note,billing_email,notes,sample,created_at) VALUES (?,?,?,?,?,?,?,1,?)')
      .bind(id, name, presentation ? '' : key, msa, msa === 'signed' ? '2026 rate schedule on file' : '', '', presentation ? '' : 'Sample customer record. Sites are real Petrinex facilities; jobs and contacts are invented.', now));
    stmts.push(db.prepare('INSERT INTO contacts (id,customer_id,name,role,phone,email) VALUES (?,?,?,?,?,?)').bind(contact, id, presentation ? FOREMEN[ci] : 'Production foreman (sample)', 'Production foreman', `780-555-${String(2000 + customers.length * 37)}`, presentation ? `${FOREMEN[ci].toLowerCase().replace(' ', '.')}@${name.split(' ')[0].toLowerCase()}.example` : ''));
    for (const s of sites) stmts.push(db.prepare('INSERT INTO sites (id,customer_id,name,lsd,facility_id,lat,lon,access_notes) VALUES (?,?,?,?,?,?,?,?)').bind(s.id, s.customer_id, s.name, s.lsd, s.facility_id, s.lat, s.lon, ''));
  }
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));

  // ---- jobs + bookings for the week ----
  const types: UnitType[] = UNIT_TYPES;
  const busyUnit = new Map<string, [string, string][]>(), busyPerson = new Map<string, [string, string][]>();
  const overlaps = (m: Map<string, [string, string][]>, k: string, a: string, b: string) => (m.get(k) ?? []).some(([x, y]) => x < b && y > a);
  const hoursOn = (k: string, d: string) => (busyPerson.get(k) ?? []).filter(([x]) => x.startsWith(d)).reduce((n, [x, y]) => n + (Date.parse(y + ':00Z') - Date.parse(x + ':00Z')) / 3600_000, 0);
  const mark = (m: Map<string, [string, string][]>, k: string, a: string, b: string) => m.set(k, [...(m.get(k) ?? []), [a, b]]);
  const yardOf = (siteLon: number) => siteLon < -115.3 ? 'wc' : siteLon > -114.2 ? 'nk' : 'dv';
  const isOff = (pid: string, d: string) => off.some(o => o.person_id === pid && o.start_date <= d && o.end_date >= d);
  const unitFree = (u: any, d: string, a: string, b: string) => u.status === 'active' && !serviceState(u, d).blocked && !overlaps(busyUnit, u.id, a, b);

  const ops: D1PreparedStatement[] = [];
  const evts: EventIn[] = [];
  let seq = 24180;
  // Maintenance blocks.
  const maint = [
    { unit: 'HV-202', start: D(0) + 'T07:00', end: D(3) + 'T12:00', note: 'Boom cylinder reseal, hoses' },
    { unit: 'V-102', start: D(3) + 'T07:00', end: D(3) + 'T15:00', note: '90-day PM service' },
    { unit: 'P-301', start: D(6) + 'T07:00', end: D(6) + 'T13:00', note: 'Triplex pump valve service' },
  ];
  for (const [i, m] of maint.entries()) {
    const u = U(m.unit); const id = `bk-m${i}`;
    mark(busyUnit, u.id, m.start, m.end);
    ops.push(db.prepare('INSERT INTO bookings (id,unit_id,job_id,kind,start_at,end_at,note,created_by,sample,created_at) VALUES (?,?,NULL,?,?,?,?,?,1,?)').bind(id, u.id, 'maintenance', m.start, m.end, m.note, 'Shop', now));
    evts.push({ kind: 'maintenance', title: `Shop booked ${m.unit}: ${m.note}`, body: `${m.start.replace('T', ' ')} → ${m.end.replace('T', ' ')}`, actor: 'Shop', sample: true, links: [['unit', u.id]] });
  }

  // Jobs: today has a full board (some booked, most waiting in the tray); the rest of the week is mostly booked.
  const plan: { day: number; n: number; bookShare: number }[] = [
    { day: -3, n: 6, bookShare: 1 }, { day: -2, n: 7, bookShare: 1 }, { day: -1, n: 8, bookShare: 1 },
    { day: 0, n: 13, bookShare: 0.3 }, { day: 1, n: 14, bookShare: 0.85 }, { day: 2, n: 13, bookShare: 0.8 },
    { day: 3, n: 12, bookShare: 0.75 }, { day: 4, n: 11, bookShare: 0.7 }, { day: 5, n: 8, bookShare: 0.6 }, { day: 6, n: 5, bookShare: 0.5 },
  ];
  const starts = ['06:00', '06:30', '07:00', '07:00', '07:30', '08:00', '09:00', '12:00', '13:00'];
  for (const { day, n, bookShare } of plan) {
    const d = D(day);
    for (let k = 0; k < n; k++) {
      const w = day === 0 && k === 0 ? WORK[8] : pick(WORK);
      const cu = customers[(k + day + 8) % customers.length];
      const site = cu.sites.length ? cu.sites[(k + Math.abs(day)) % cu.sites.length] : null;
      const start = w[0].startsWith('Night') ? '18:00' : pick(starts);
      const hours = w[2] + (R() < 0.3 ? -2 : 0);
      const id = `j-${++seq}`;
      const urgent = day === 0 && k === 0;
      const status = day < 0 ? (R() < 0.6 ? 'ticketed' : 'complete') : 'requested';
      const job = { id, number: `J-${seq}`, customer_id: cu.id, site_id: site?.id ?? null, title: w[0], scope: w[4], status, priority: urgent ? 'urgent' : 'normal', req_date: d, req_start: start, hours, needs: JSON.stringify(w[1]), crew_size: w[3] };
      ops.push(db.prepare(`INSERT INTO jobs (id,number,customer_id,site_id,title,scope,status,priority,req_date,req_start,hours,needs,crew_size,contact_id,po,notes,sample,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`)
        .bind(job.id, job.number, job.customer_id, job.site_id, job.title, job.scope, job.status, job.priority, job.req_date, job.req_start, job.hours, job.needs, job.crew_size, cu.contact, R() < 0.5 ? `PO ${4500000 + Math.floor(R() * 99999)}` : '', urgent ? 'Called in 5:40 AM by the operator. Berm is holding.' : '', 'Office', now, now));
      evts.push({ kind: 'created', title: `${job.number} requested: ${job.title}`, body: `${cu.name}${site ? ` · ${site.lsd}` : ''} · ${d} ${start}, ${hours} h`, actor: 'Office', at: new Date(Date.parse(d + 'T12:00:00Z') - (3 + R() * 48) * 3600_000).toISOString(), sample: true, links: [['job', id], ['customer', cu.id], ['site', site?.id]] });
      if (R() > bookShare && !(day === 0 && k < 4)) continue;
      if (day === 0 && k >= 4) continue; // today's tray: everything after the first four waits for the dispatcher
      const a = `${d}T${start}`;
      const endMs = Date.parse(a + ':00Z') + hours * 3600_000;
      const b = new Date(endMs).toISOString().slice(0, 16);
      const want = site ? yardOf(site.lon) : 'dv';
      let booked = 0;
      for (const need of w[1]) {
        for (let q = 0; q < need.qty; q++) {
          const t = types.find(x => x.code === need.type)!;
          const cands = units.filter(u => u.type === need.type && unitFree(u, d, a, b)).sort((x, y) => (x.yard_id === want ? 0 : 1) - (y.yard_id === want ? 0 : 1));
          const u = cands[0]; if (!u) continue;
          const crewIds: { person_id: string; role: string }[] = [];
          if (t.powered) {
            const fits = (role: string) => people.filter(p => !crewIds.some(c => c.person_id === p.id) && !isOff(p.id, d) && !overlaps(busyPerson, p.id, a, b) && hoursOn(p.id, d) + hours <= 12 && qualify(p, certs, t, role, d, 30).ok)
              .sort((x, y) => (x.yard_id === u.yard_id ? 0 : 1) - (y.yard_id === u.yard_id ? 0 : 1) || (role === 'swamper' ? (x.licence_class ?? 9) < (y.licence_class ?? 9) ? 1 : -1 : 0));
            const op = fits('operator')[0]; if (!op) continue;
            crewIds.push({ person_id: op.id, role: 'operator' });
            for (let s = 1; s < w[3]; s++) { const sw = fits('swamper').filter(p => p.licence_class === 5 || p.position.includes('Swamper') || R() < 0.2)[0]; if (sw) crewIds.push({ person_id: sw.id, role: 'swamper' }); }
          }
          const bid = `bk-${id}-${need.type}-${q}`;
          mark(busyUnit, u.id, a, b); for (const c of crewIds) mark(busyPerson, c.person_id, a, b);
          ops.push(db.prepare('INSERT INTO bookings (id,unit_id,job_id,kind,start_at,end_at,note,created_by,sample,created_at) VALUES (?,?,?,?,?,?,?,?,1,?)').bind(bid, u.id, id, 'job', a, b, '', actor, now));
          for (const c of crewIds) ops.push(db.prepare('INSERT INTO crew (booking_id,person_id,role) VALUES (?,?,?)').bind(bid, c.person_id, c.role));
          const names = crewIds.map(c => people.find(p => p.id === c.person_id)!.name).join(', ');
          evts.push({ kind: 'booked', title: `${u.unit_no} booked on ${job.number}${names ? ` with ${names}` : ''}`, body: `${a.replace('T', ' ')} → ${b.slice(11)} · ${cu.name}`, actor: 'Dispatch', at: new Date(Date.parse(d + 'T12:00:00Z') - (2 + R() * 20) * 3600_000).toISOString(), sample: true,
            links: [['job', id], ['unit', u.id], ['customer', cu.id], ...crewIds.map(c => ['person', c.person_id] as ['person', string])] });
          booked++;
        }
      }
      if (booked && day >= 0) ops.push(db.prepare(`UPDATE jobs SET status='scheduled' WHERE id=?`).bind(id));
      if (day < 0) evts.push({ kind: 'status', title: `${job.number} ${status === 'ticketed' ? 'completed and ticketed' : 'completed'}`, body: status === 'ticketed' ? `Field ticket FT-${seq}-1 signed by the customer's foreman.` : '', actor: 'Field', at: `${d}T${String(Math.min(23, +start.slice(0, 2) + Math.round(hours) + 7)).padStart(2, '0')}:10:00.000Z`, sample: true, links: [['job', id], ['customer', cu.id]] });
    }
  }
  for (let i = 0; i < ops.length; i += 90) await db.batch(ops.slice(i, i + 90));

  // History so the entity timelines have a past.
  for (const u of units) evts.push({ kind: 'maintenance', title: `${u.unit_no} serviced`, body: `${u.odometer_km ? `${u.last_service_km?.toLocaleString('en-CA')} km · ` : ''}next due ${u.service_due_date}`, actor: 'Shop', at: u.last_service_date + 'T16:00:00.000Z', sample: true, links: [['unit', u.id]] });
  for (const u of units.filter(u => u.status !== 'active')) evts.push({ kind: 'status', title: `${u.unit_no} ${u.status === 'in_shop' ? 'into the shop' : 'out of service'}`, body: u.status_note, actor: 'Shop', at: D(-1) + 'T15:20:00.000Z', sample: true, links: [['unit', u.id]] });
  for (const c of certs.filter(c => c.expires && c.expires < D(45))) evts.push({ kind: 'cert', title: `${c.name} ${c.expires! < today ? 'expired' : 'expires soon'} for ${people.find(p => p.id === c.person_id)!.name}`, body: `Expiry ${c.expires}`, actor: 'System', at: (c.expires! < today ? c.expires! : D(-1)) + 'T13:00:00.000Z', sample: true, links: [['person', c.person_id]] });
  for (const p of people) evts.push({ kind: 'created', title: `${p.name} added as ${p.position}`, body: `Class ${p.licence_class}${p.air_brake ? ' with air brake' : ''}`, actor: 'Sample data', at: D(-30) + 'T15:00:00.000Z', sample: true, links: [['person', p.id]] });
  evts.push({ kind: 'import', title: 'Sample fleet, crew and week loaded', body: `${units.length} units, ${people.length} people, ${customers.length} customers. Replace with the real lists from Import.`, actor, sample: true, links: units.map(u => ['unit', u.id] as ['unit', string]) });
  // Nothing in the sample history may be dated after now (bookings for next week were "made" in the last few days).
  for (const e of evts) if (e.at && e.at > now) e.at = new Date(Date.now() - (0.5 + R() * 70) * 3600_000).toISOString();
  evts.sort((a, b) => (a.at ?? now).localeCompare(b.at ?? now));
  await logEvents(db, evts);
  return { units: units.length, people: people.length, customers: customers.length };
}
