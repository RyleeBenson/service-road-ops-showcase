// Fleet and crew import from a CSV file or a Google Sheet. Columns are matched by name (with synonyms),
// the dispatcher can override the mapping, and the preview shows every row's problems before anything is saved.

export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = [], cell = '', q = false;
  const delim = (text.split('\n')[0].match(/\t/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
}

/** Google Sheets link → CSV export URL. Only docs.google.com is fetched (no open proxy). */
export function sheetCsvUrl(url: string) {
  let u: URL; try { u = new URL(url.trim()); } catch { throw new Error('That is not a link.'); }
  if (u.hostname !== 'docs.google.com') throw new Error('Paste a Google Sheets link (docs.google.com), or upload a CSV file.');
  const m = u.pathname.match(/\/spreadsheets\/d\/(e\/)?([\w-]+)/);
  if (!m) throw new Error('That Google link is not a spreadsheet.');
  const gid = u.searchParams.get('gid') ?? (u.hash.match(/gid=(\d+)/)?.[1] ?? '0');
  return m[1] ? `https://docs.google.com/spreadsheets/d/e/${m[2]}/pub?output=csv&gid=${gid}` : `https://docs.google.com/spreadsheets/d/${m[2]}/export?format=csv&gid=${gid}`;
}
export async function fetchSheet(url: string) {
  const r = await fetch(sheetCsvUrl(url), { redirect: 'follow' });
  const text = await r.text();
  if (!r.ok || /^\s*<(!doctype|html)/i.test(text)) throw new Error('Google would not share that sheet. In Google Sheets choose Share → "Anyone with the link can view" (or File → Share → Publish to web → CSV), then paste the link again.');
  return text;
}

export const FIELDS = {
  units: [
    { key: 'unit_no', label: 'Unit #', required: true, syn: ['unit', 'unit #', 'unit no', 'unit number', 'truck', 'truck #', 'asset', 'asset #', 'fleet #', 'fleet number', 'equipment #', 'id'] },
    { key: 'type', label: 'Type', required: true, syn: ['type', 'unit type', 'equipment type', 'class', 'category', 'description', 'kind'] },
    { key: 'make', label: 'Make', syn: ['make', 'manufacturer', 'brand'] },
    { key: 'model', label: 'Model', syn: ['model'] },
    { key: 'year', label: 'Year', syn: ['year', 'yr', 'model year'] },
    { key: 'vin', label: 'VIN', syn: ['vin', 'serial', 'serial #', 'serial number'] },
    { key: 'plate', label: 'Plate', syn: ['plate', 'licence plate', 'license plate', 'plate #'] },
    { key: 'yard', label: 'Yard', syn: ['yard', 'location', 'base', 'home yard', 'branch', 'shop'] },
    { key: 'status', label: 'Status', syn: ['status', 'state', 'condition'] },
    { key: 'reg_expiry', label: 'Registration expiry', syn: ['registration', 'registration expiry', 'reg expiry', 'reg exp', 'rego'] },
    { key: 'cvip_expiry', label: 'CVIP expiry', syn: ['cvip', 'cvip expiry', 'cvip due', 'inspection', 'cvip exp'] },
    { key: 'odometer_km', label: 'Odometer (km)', syn: ['odometer', 'km', 'kms', 'mileage', 'odo'] },
    { key: 'engine_hours', label: 'Engine hours', syn: ['hours', 'engine hours', 'hrs', 'engine hrs'] },
    { key: 'service_due_date', label: 'Next service', syn: ['next service', 'service due', 'pm due', 'next pm'] },
    { key: 'capacity', label: 'Capacity', syn: ['capacity', 'size', 'tank size'] },
    { key: 'notes', label: 'Notes', syn: ['notes', 'comments', 'remarks'] },
  ],
  people: [
    { key: 'name', label: 'Name', required: true, syn: ['name', 'employee', 'employee name', 'full name', 'worker'] },
    { key: 'first', label: 'First name', syn: ['first', 'first name', 'given name'] },
    { key: 'last', label: 'Last name', syn: ['last', 'last name', 'surname', 'family name'] },
    { key: 'position', label: 'Position', syn: ['position', 'role', 'title', 'job title', 'trade'] },
    { key: 'yard', label: 'Yard', syn: ['yard', 'location', 'base', 'home yard', 'branch'] },
    { key: 'phone', label: 'Phone', syn: ['phone', 'cell', 'mobile', 'phone #', 'cell #'] },
    { key: 'email', label: 'Email', syn: ['email', 'e-mail', 'email address'] },
    { key: 'licence', label: 'Licence class', syn: ['licence', 'license', 'licence class', 'license class', 'class', 'dl class', 'drivers licence'] },
    { key: 'air_brake', label: 'Air brake', syn: ['air brake', 'airbrake', 'q endorsement', 'air', 'q'] },
    { key: 'licence_expiry', label: 'Licence expiry', syn: ['licence expiry', 'license expiry', 'dl expiry', 'licence exp', 'license exp'] },
    { key: 'tickets', label: 'Tickets (list)', syn: ['tickets', 'certifications', 'certs', 'training', 'safety tickets'] },
  ],
} as const;

// Ticket columns: a header that names a known ticket gets its cells read as an expiry date (or "yes").
export const KNOWN_TICKETS: [string, RegExp][] = [
  ['H2S Alive', /h2s/i], ['Standard First Aid', /first aid|\bsfa\b|cpr/i], ['TDG', /\btdg\b|dangerous goods/i], ['WHMIS', /whmis/i],
  ['Ground Disturbance 201', /ground dist|\bgd\s?2|\bgd\b/i], ['Confined Space', /confined/i], ['Fall Protection', /fall prot/i],
  ['Rigging & Signalling', /rigg|signal/i], ['CSO', /\bcso\b|construction safety/i], ['PST', /\bpst\b|petroleum safety/i],
];

const TYPE_WORDS: [string, RegExp][] = [
  ['hydrovac', /hydro\s?-?vac|hydro excavat|daylight/i], ['flushby', /flush\s?-?by|hot oil/i], ['vac', /vac|vacuum|sucker|super sucker|combo/i],
  ['pressure', /pressure|pump truck|triplex/i], ['picker', /picker|crane|boom truck/i], ['tractor', /tractor|semi|highway|bed truck|winch/i],
  ['lighttower', /light\s?tower|light plant/i], ['tank', /tank|frac tank|storage/i], ['pickup', /pick\s?-?up|1 ton|3\/4 ton|crew cab|f-?\d50|silverado|ram/i],
];
export const typeFromText = (s: string, known: { code: string; label: string }[]) => {
  const t = s.trim(); if (!t) return '';
  const exact = known.find(k => k.code === t.toLowerCase() || k.label.toLowerCase() === t.toLowerCase());
  if (exact) return exact.code;
  return TYPE_WORDS.find(([, re]) => re.test(t))?.[0] ?? '';
};
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);

export function parseDate(s: string): string | null {
  const t = s.trim(); if (!t || /^(n\/?a|none|-|no)$/i.test(t)) return null;
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(t)) { const [y, m, d] = t.slice(0, 10).split('-').map(Number); return iso(y, m, d); }
  if (/^\d{5}$/.test(t)) { const n = +t; if (n > 30000 && n < 70000) return new Date(Date.UTC(1899, 11, 30) + n * 86400_000).toISOString().slice(0, 10); }
  const sl = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (sl) { let [a, b, y] = [+sl[1], +sl[2], +sl[3]]; if (y < 100) y += 2000; return a > 12 ? iso(y, b, a) : iso(y, a, b); }
  const d = Date.parse(t);
  return Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : null;
}
const iso = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y > 1990 && y < 2100) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
export const yes = (s: string) => /^(y|yes|true|1|x|✓|q|valid|current)$/i.test(s.trim());

export function autoMap(kind: 'units' | 'people', headers: string[]) {
  const map: Record<string, number> = {};
  const norm = headers.map(h => h.toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim());
  const used = () => new Set(Object.values(map));
  // Pass 1: exact header matches for every field. Pass 2: partial matches on the columns left over.
  for (const f of FIELDS[kind]) { const i = norm.findIndex(h => (f.syn as readonly string[]).includes(h)); if (i >= 0 && !used().has(i)) map[f.key] = i; }
  for (const f of FIELDS[kind]) {
    if (map[f.key] != null) continue;
    const i = norm.findIndex((h, k) => !used().has(k) && (f.syn as readonly string[]).some(s => s.length > 3 && h.includes(s)));
    if (i >= 0) map[f.key] = i;
  }
  if (kind === 'people' && map.first != null && map.last != null && map.name != null && /first|last|given|surname/.test(norm[map.name])) delete map.name;
  const tickets: Record<string, number> = {};
  if (kind === 'people') norm.forEach((h, i) => { if (Object.values(map).includes(i)) return; const k = KNOWN_TICKETS.find(([, re]) => re.test(h)); if (k && tickets[k[0]] == null) tickets[k[0]] = i; });
  return { map, tickets };
}
