// Field tickets → customer approval → invoices. The crew fills the ticket in on the phone (with or without
// signal), the customer signs on the screen or approves from an emailed link or the portal, the office reviews
// what the checks flagged, then rolls approved tickets into invoices and exports them to accounting.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel, hm } from '../ops';
import { Comments } from './Team';

export const TONE: Record<string, string> = { draft: '', submitted: 'amber', signed: 'blue', approved: 'green', disputed: 'red', invoiced: '', void: '' };
export const LABEL: Record<string, string> = { draft: 'Draft', submitted: 'Waiting on customer', signed: 'Customer approved', approved: 'Ready to invoice', disputed: 'Disputed', invoiced: 'Invoiced', void: 'Void' };
export const $ = (n: number) => `$${(n ?? 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const GST = 0.05;
const busyLabel = (b: boolean, idle: ReactNode, busy: string) => b ? <><span className="spinner light" style={{ marginRight: 6 }} />{busy}</> : idle;

// ---------------- offline: cached drafts and an outbox ----------------
const OUT = 'ft-outbox';
type Outgoing = { client_id: string; booking_id: string | null; ticket: any; lines: any[]; photos: string[]; signature: { name: string; data: string } | null; saved_at: string; label: string };
export const outbox = (): Record<string, Outgoing> => { try { return JSON.parse(localStorage.getItem(OUT) || '{}'); } catch { return {}; } };
const setOutbox = (o: Record<string, Outgoing>) => { localStorage.setItem(OUT, JSON.stringify(o)); window.dispatchEvent(new Event('ft-outbox')); };
/** Keep a pre-filled draft for each of today's stops, so a ticket can be written with no signal. */
export function cacheDrafts(bookingIds: string[]) {
  if (!navigator.onLine) return;
  for (const b of bookingIds) api(`/api/ops/tickets/draft/${b}`).then(d => localStorage.setItem(`ft-draft:${b}`, JSON.stringify(d))).catch(() => {});
}
let syncing = false;
export async function syncOutbox() {
  const o = outbox(); const ids = Object.keys(o);
  if (!ids.length || syncing || !navigator.onLine) return;
  syncing = true; let n = 0;
  try {
    for (const id of ids) {
      try { const r = await api('/api/ops/tickets/sync', { method: 'POST', json: o[id] }); const cur = outbox(); delete cur[id]; setOutbox(cur); n++; if (r.skipped) toast(`${r.number}: ${r.skipped}`); }
      catch (e: any) { if (e.status && e.status < 500) { const cur = outbox(); delete cur[id]; setOutbox(cur); toast(`Couldn’t upload a ticket: ${e.message}`); } }
    }
  } finally { syncing = false; }
  if (n) toast(`${n} ticket${n > 1 ? 's' : ''} written offline ${n > 1 ? 'are' : 'is'} now uploaded.`);
}
if (typeof window !== 'undefined') { window.addEventListener('online', () => syncOutbox()); setTimeout(syncOutbox, 1500); }
export function OutboxBar() {
  const [n, setN] = useState(Object.keys(outbox()).length);
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => { const f = () => { setN(Object.keys(outbox()).length); setOn(navigator.onLine); }; window.addEventListener('ft-outbox', f); window.addEventListener('online', f); window.addEventListener('offline', f); return () => { window.removeEventListener('ft-outbox', f); window.removeEventListener('online', f); window.removeEventListener('offline', f); }; }, []);
  if (on && !n) return null;
  return <div className={`banner ${on ? 'note' : 'offline'}`}><span>{on ? `Uploading ${n} ticket${n > 1 ? 's' : ''} written offline…` : `No signal. You can still fill in and sign tickets${n ? `; ${n} waiting to upload` : ''}. They upload when you’re back in range.`}</span></div>;
}

/** Start (or open) the ticket for one booking. Online: on the server. Offline: from the cached draft. */
export async function openTicket(bookingId: string, go: (to: string) => void) {
  if (navigator.onLine) {
    try { const r = await api('/api/ops/tickets/from-booking', { method: 'POST', json: { booking_id: bookingId } }); go(`/tickets/${r.id}`); return; }
    catch (e: any) { if (e.status) { toast(e.message); return; } }
  }
  if (localStorage.getItem(`ft-draft:${bookingId}`)) go(`/tickets/new/${bookingId}`);
  else toast('No signal, and this ticket wasn’t saved to the phone yet. Open My day once with signal.');
}

// ---------------- signature ----------------
export function SignaturePad({ onChange }: { onChange: (data: string) => void }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false); const dirty = useRef(false);
  useEffect(() => {
    const c = cv.current!; const r = c.getBoundingClientRect(); const k = window.devicePixelRatio || 1;
    c.width = r.width * k; c.height = r.height * k; const g = c.getContext('2d')!; g.scale(k, k); g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#17171a';
  }, []);
  const pt = (e: React.PointerEvent) => { const r = cv.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  return (
    <div className="sigwrap">
      <canvas ref={cv} className="sigpad" onPointerDown={e => { drawing.current = true; (e.target as Element).setPointerCapture(e.pointerId); const g = cv.current!.getContext('2d')!; const [x, y] = pt(e); g.beginPath(); g.moveTo(x, y); }}
        onPointerMove={e => { if (!drawing.current) return; const g = cv.current!.getContext('2d')!; const [x, y] = pt(e); g.lineTo(x, y); g.stroke(); dirty.current = true; }}
        onPointerUp={() => { drawing.current = false; if (dirty.current) onChange(cv.current!.toDataURL('image/png')); }} />
      <div className="sigline"><span>Sign here</span><button type="button" className="btn ghost sm" onClick={() => { const c = cv.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height); dirty.current = false; onChange(''); }}>Clear</button></div>
    </div>
  );
}

function shrink(file: File, max = 1400, q = 0.66): Promise<string> {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', q)); };
    img.onerror = rej; img.src = url;
  });
}

// ---------------- line items ----------------
const totals = (lines: any[]) => { const sub = Math.round(lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0) * 100) / 100; const gst = Math.round(sub * GST * 100) / 100; return { sub, gst, total: Math.round((sub + gst) * 100) / 100 }; };
const KIND_LABEL: Record<string, string> = { equipment: 'Equipment', labour: 'Labour', mileage: 'Mileage', standby: 'Standby', material: 'Materials', fee: 'Fees' };

function Lines({ lines, setLines, prices, editable, hours }: { lines: any[]; setLines: (l: any[]) => void; prices: any[]; editable: boolean; hours: number }) {
  const set = (i: number, k: string, v: any) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const t = totals(lines);
  function add(id: string) {
    const p = prices.find(x => x.id === id); if (!p) return;
    const qty = p.uom === 'hr' && ['equipment', 'labour', 'standby'].includes(p.kind) ? hours || 1 : 1;
    setLines([...lines, { price_item_id: p.id, code: p.code, label: p.label, kind: p.kind, uom: p.uom, qty, rate: p.rate, book_rate: p.rate }]);
  }
  return (
    <div className="tlines">
      <div className="tl-head"><span>Item</span><span className="n">Qty</span><span className="n">Rate</span><span className="n">Amount</span><span /></div>
      {lines.length === 0 && <div className="empty small" style={{ padding: 18 }}>No lines yet. Add the truck, labour and anything used.</div>}
      {lines.map((l, i) => {
        const changed = l.book_rate != null && Math.abs(Number(l.rate) - l.book_rate) > 0.009;
        return (
          <div key={i} className="tl-line">
            <div className="tl-item">{editable ? <input className="input sm" value={l.label} onChange={e => set(i, 'label', e.target.value)} aria-label="Item" /> : <b>{l.label}</b>}<div className="tiny mute">{l.code ? `${l.code} · ` : ''}per {l.uom}{changed && <span className="rate-chg"> · price book {$(l.book_rate)}</span>}</div></div>
            <div className="n">{editable ? <input className="input sm num" inputMode="decimal" value={l.qty} onChange={e => set(i, 'qty', e.target.value)} aria-label="Quantity" /> : <span>{l.qty}</span>}<span className="tiny mute uom">{l.uom}</span></div>
            <div className="n">{editable ? <input className={`input sm num ${changed ? 'chg' : ''}`} inputMode="decimal" value={l.rate} onChange={e => set(i, 'rate', e.target.value)} aria-label="Rate" /> : <span>{$(l.rate)}</span>}</div>
            <div className="n amt">{$((Number(l.qty) || 0) * (Number(l.rate) || 0))}</div>
            <div>{editable && <button className="x" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>}</div>
          </div>
        );
      })}
      {editable && <div className="tl-add"><select className="select sm" value="" onChange={e => add(e.target.value)}><option value="">+ Add from price book…</option>{Object.keys(KIND_LABEL).map(k => { const ps = prices.filter(p => p.kind === k); return ps.length ? <optgroup key={k} label={KIND_LABEL[k]}>{ps.map(p => <option key={p.id} value={p.id}>{p.label} · {$(p.rate)}/{p.uom}{p.special ? ' (customer rate)' : ''}</option>)}</optgroup> : null; })}</select>
        <button className="btn ghost sm" onClick={() => setLines([...lines, { label: '', kind: 'material', uom: 'each', qty: 1, rate: 0, book_rate: null }])}>Other item</button></div>}
      <div className="tl-tot"><div><span>Subtotal</span><b>{$(t.sub)}</b></div><div><span>GST 5%</span><b>{$(t.gst)}</b></div><div className="grand"><span>Total</span><b>{$(t.total)}</b></div></div>
    </div>
  );
}

// ---------------- the office list ----------------
const TABS: [string, string, string[]][] = [['review', 'Needs review', ['signed', 'submitted', 'disputed']], ['draft', 'With the crew', ['draft']], ['submitted', 'Waiting on customer', ['submitted']], ['signed', 'Customer approved', ['signed']], ['disputed', 'Disputed', ['disputed']], ['approved', 'Ready to invoice', ['approved']], ['invoiced', 'Invoiced', ['invoiced']], ['all', 'All', []]];

export default function Tickets() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const field = meta?.role === 'field';
  const [tab, setTab] = useState(() => new URLSearchParams(location.search).get('status') ?? (field ? 'all' : 'review'));
  const [d, setD] = useState<any>(null);
  const [un, setUn] = useState<any>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState('');
  const load = () => { api('/api/ops/tickets').then(setD).catch(e => toast(e.message)); if (can(meta, 'tickets.approve')) api('/api/ops/tickets/unbilled').then(setUn).catch(() => {}); };
  useEffect(() => { if (meta) load(); }, [meta?.role]);
  useEffect(() => { history.replaceState(null, '', `/tickets${tab !== (field ? 'all' : 'review') ? `?status=${tab}` : ''}`); setSel(new Set()); }, [tab]);
  if (!meta) return null;
  const want = TABS.find(x => x[0] === tab)?.[2] ?? [];
  const rows = (d?.tickets ?? []).filter((t: any) => (!want.length || want.includes(t.status)) && (!q || `${t.number} ${t.customer} ${t.job_number ?? ''} ${t.unit_no ?? ''} ${t.po}`.toLowerCase().includes(q.toLowerCase())));
  const count = (st: string[]) => st.length ? st.reduce((s, k) => s + (d?.counts?.[k]?.n ?? 0), 0) : Object.entries(d?.counts ?? {}).filter(([k]) => k !== 'void').reduce((s, [, v]: any) => s + v.n, 0);
  const approvable = rows.filter((t: any) => ['signed', 'submitted'].includes(t.status) && !t.flags.includes('No line items'));
  async function batch() {
    setBusy('batch');
    try { const r = await api('/api/ops/tickets/batch-approve', { method: 'POST', json: { ids: [...sel] } }); toast(`${r.approved} approved for invoicing${r.skipped.length ? ` · ${r.skipped.length} skipped (${r.skipped.slice(0, 3).join(', ')}) need attention` : ''}`); setSel(new Set()); load(); }
    catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  async function start(bk: string) { setBusy(bk); await openTicket(bk, go); setBusy(''); }
  const v = (st: string[]) => st.reduce((s, k) => s + (d?.counts?.[k]?.v ?? 0), 0);
  return (
    <>
      <OutboxBar />
      <div className="head">
        <div><h1>{field ? 'My tickets' : 'Field tickets'}</h1>{!field && <p>Filled in on the phone from the board, approved by the customer, checked here, then invoiced.</p>}</div>
        <div className="row">{can(meta, 'billing') && <a className="btn ghost sm" href={`/api/ops/tickets/export.csv${tab !== 'all' && want.length === 1 ? `?status=${want[0]}` : ''}`}>Export CSV</a>}{can(meta, 'billing') && <Link to="/invoices" className="btn sm">Invoices</Link>}</div>
      </div>
      {!field && d && (
        <div className="grid g4" style={{ marginBottom: 14 }}>
          <button className="sheet stat tap" onClick={() => setTab('review')}><div className="eyebrow">Needs review</div><div className="v">{count(['signed', 'submitted', 'disputed'])}</div><div className="d">{$(v(['signed', 'submitted', 'disputed']))}</div></button>
          <button className="sheet stat tap" onClick={() => setTab('approved')}><div className="eyebrow">Ready to invoice</div><div className="v">{count(['approved'])}</div><div className="d">{$(v(['approved']))}</div></button>
          <button className="sheet stat tap" onClick={() => setTab('draft')}><div className="eyebrow">With the crew</div><div className="v">{count(['draft'])}</div><div className="d">{$(v(['draft']))} not sent yet</div></button>
          <div className={`sheet stat ${un?.rows.length ? 'leak' : ''}`}><div className="eyebrow">Not ticketed</div><div className="v">{un ? un.rows.length : '–'}</div><div className="d">{un ? `about ${$(un.total)} of finished work` : 'checking…'}</div></div>
        </div>
      )}
      {!field && un?.rows.length > 0 && (tab === 'review' || tab === 'all') && (
        <div className="sheet" style={{ marginBottom: 14 }}>
          <div className="sheet-h"><div><h2>Finished work with no ticket</h2><div className="tiny mute">Trucks that were on site but nobody wrote a ticket. Start one and the crew or office can finish it.</div></div></div>
          <table className="log dense cards"><thead><tr><th>Job</th><th>Customer</th><th>Truck</th><th>Day</th><th className="n">Est.</th><th /></tr></thead>
            <tbody>{un.rows.slice(0, 8).map((r: any) => <tr key={r.booking_id}><td><b className="mono" data-peek={`job:${r.job_id}`}>{r.number}</b><div className="tiny mute">{r.title}</div></td><td data-peek={`customer:${r.customer_id}`}>{r.customer}</td><td className="mono">{r.unit_no}</td><td className="small">{dayLabel(r.start_at.slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })} · {r.hours} h</td><td className="n">{$(r.est)}</td><td className="n"><button className="btn ghost sm" disabled={busy === r.booking_id} onClick={() => start(r.booking_id)}>{busy === r.booking_id ? '…' : 'Start ticket'}</button></td></tr>)}</tbody></table>
        </div>
      )}
      <div className="filters">
        <div className="seg">{TABS.filter(x => !field || ['all', 'draft', 'submitted', 'signed', 'disputed'].includes(x[0])).map(([k, label, st]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}{d && <span className="cnt">{count(st)}</span>}</button>)}</div>
        <span className="sp" />
        <input className="input sm" style={{ maxWidth: 240 }} placeholder="Search ticket, customer, job, PO…" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      {sel.size > 0 && <div className="banner place"><span><b>{sel.size}</b> selected · {$(rows.filter((t: any) => sel.has(t.id)).reduce((s: number, t: any) => s + t.total, 0))}</span><span className="sp" /><button className="btn ghost sm" onClick={() => setSel(new Set())}>Clear</button><button className="btn sm light" disabled={!!busy} onClick={batch}>{busyLabel(busy === 'batch', `Approve ${sel.size} for invoicing`, 'Approving')}</button></div>}
      <div className="sheet scroll-x">
        {!d ? <Skeleton rows={10} /> : rows.length === 0 ? <div className="empty">{field ? 'No tickets yet. Start one from a job on My day.' : tab === 'review' ? 'Nothing waiting on you. Every ticket is either with the crew, the customer, or invoiced.' : 'No tickets here.'}</div> : (
          <table className="log cards">
            <thead><tr>{!field && <th className="ck" style={{ width: 28 }}><input type="checkbox" aria-label="Select all" checked={approvable.length > 0 && approvable.every((t: any) => sel.has(t.id))} onChange={e => setSel(e.target.checked ? new Set(approvable.map((t: any) => t.id)) : new Set())} /></th>}<th>Ticket</th><th>Customer · job</th><th>Truck</th><th>Day</th><th className="n">Total</th><th>Status</th></tr></thead>
            <tbody>{rows.map((t: any) => (
              <tr key={t.id} className="click" onClick={() => go(`/tickets/${t.id}`)}>
                {!field && <td className="ck" onClick={e => e.stopPropagation()}>{['signed', 'submitted'].includes(t.status) && <input type="checkbox" aria-label={`Select ${t.number}`} checked={sel.has(t.id)} onChange={e => { const s = new Set(sel); e.target.checked ? s.add(t.id) : s.delete(t.id); setSel(s); }} />}</td>}
                <td><b className="mono">{t.number}</b>{t.flags.length > 0 && <div className="tflags">{t.flags.map((f: string) => <span key={f} className="pill amber">{f}</span>)}</div>}</td>
                <td><span data-peek={`customer:${t.customer_id}`}>{t.customer}</span><div className="tiny mute">{t.job_number && <span className="mono" data-peek={`job:${t.job_id}`}>{t.job_number}</span>}{t.po ? ` · ${t.po}` : ''}</div></td>
                <td className="mono small">{t.unit_no ? <span data-peek={`unit:${t.unit_id}`}>{t.unit_no}</span> : <span className="faint">—</span>}</td>
                <td className="small">{dayLabel(t.work_date, { weekday: 'short', month: 'short', day: 'numeric' })}</td>
                <td className="n">{$(t.total)}</td>
                <td><span className={`pill ${TONE[t.status]}`}>{t.status_label}</span>{t.signed_name && ['signed', 'approved', 'invoiced'].includes(t.status) && <div className="tiny mute">{t.signed_name}</div>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ---------------- one ticket ----------------
export function TicketPage({ id, offlineBooking }: { id?: string; offlineBooking?: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [f, setF] = useState<any>(null);
  const [lines, setLines] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  const [sign, setSign] = useState(false);
  const [send, setSend] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);   // offline only
  const offline = !!offlineBooking;
  const clientId = useRef(offlineBooking ? (Object.values(outbox()).find(o => o.booking_id === offlineBooking)?.client_id ?? `c-${crypto.randomUUID()}`) : '');
  const load = () => {
    if (offline) {
      const pending = outbox()[clientId.current]; const draft = JSON.parse(localStorage.getItem(`ft-draft:${offlineBooking}`) || 'null');
      if (!draft) { setErr('This ticket wasn’t saved to the phone. Open My day once with signal.'); return; }
      const base = { ...draft, number: 'New ticket', status: pending?.signature ? 'signed' : 'draft', status_label: pending?.signature ? 'Signed, waiting to upload' : 'Not uploaded yet', job_number: draft.number, history: [], checks: [], photos: [], can: { edit: !pending?.signature, approve: false, bill: false } };
      setD(base); setF({ ...draft, ...(pending?.ticket ?? {}) }); setLines(pending?.lines ?? draft.lines); setPhotos(pending?.photos ?? []); return;
    }
    api(`/api/ops/tickets/${id}`).then(x => { setD(x); setF({ po: x.po, afe: x.afe, cost_code: x.cost_code, description: x.description, start_at: x.start_at, end_at: x.end_at, km: x.km }); setLines(x.lines); }).catch(e => setErr(e.message));
  };
  useEffect(() => { setD(null); load(); }, [id, offlineBooking]);
  if (err) return <div className="empty"><h1>{err}</h1><p><Link to="/tickets">All tickets</Link></p></div>;
  if (!d || !f || !meta) return <Skeleton rows={10} />;
  const editable = !!d.can?.edit;
  const hours = f.start_at && f.end_at ? Math.max(0, (Date.parse(f.end_at + ':00Z') - Date.parse(f.start_at + ':00Z')) / 3600_000) : 0;
  const dirty = !offline && (JSON.stringify(lines.map(l => [l.label, +l.qty, +l.rate])) !== JSON.stringify(d.lines.map((l: any) => [l.label, l.qty, l.rate])) || ['po', 'afe', 'cost_code', 'description', 'start_at', 'end_at'].some(k => (f[k] ?? '') !== (d[k] ?? '')) || +f.km !== d.km);
  const t = totals(lines);

  function saveOffline(signature: Outgoing['signature'] = outbox()[clientId.current]?.signature ?? null) {
    const o = outbox(); o[clientId.current] = { client_id: clientId.current, booking_id: offlineBooking!, ticket: { po: f.po, afe: f.afe, cost_code: f.cost_code, description: f.description, start_at: f.start_at, end_at: f.end_at, km: +f.km || 0 }, lines: lines.map(l => ({ ...l, qty: +l.qty || 0, rate: +l.rate || 0 })), photos, signature, saved_at: new Date().toISOString(), label: `${d.job_number ?? ''} ${d.unit_no ?? ''}`.trim() };
    setOutbox(o);
  }
  async function save(quiet = false) {
    if (offline) { saveOffline(); if (!quiet) toast('Saved on this phone. It uploads when you have signal.'); return true; }
    setBusy('save');
    try { const r = await api(`/api/ops/tickets/${d.id}`, { method: 'PUT', json: { ...f, km: +f.km || 0, lines: lines.map(l => ({ ...l, qty: +l.qty || 0, rate: +l.rate || 0 })) } }); if (!quiet) toast(r.changed ? 'Saved. The change is in the ticket’s history.' : 'No changes.'); load(); return true; }
    catch (e: any) { toast(e.message); return false; } finally { setBusy(''); }
  }
  async function act(path: string, json: any = {}, msg = '') {
    setBusy(path);
    try { const r = await api(`/api/ops/tickets/${d.id}/${path}`, { method: 'POST', json }); if (msg) toast(msg); load(); return r; }
    catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  async function addPhoto(file: File) {
    const data = await shrink(file);
    if (offline) { setPhotos([...photos, data]); return; }
    setBusy('photo'); try { await api(`/api/ops/tickets/${d.id}/photos`, { method: 'POST', json: { data } }); load(); } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  const office = !!d.can?.approve;
  const S = d.status;
  return (
    <>
      <OutboxBar />
      <div className="crumbs noprint"><Link to="/tickets">{meta.role === 'field' ? 'My tickets' : 'Field tickets'}</Link> / {d.number}</div>
      <div className="head ticket-head">
        <div>
          <div className="row" style={{ gap: 10 }}><h1 className="mono">{d.number}</h1><span className={`pill ${offline ? 'amber' : TONE[S]}`}>{d.status_label}</span></div>
          <p><span data-peek={`customer:${d.customer_id}`}>{d.customer}</span>{d.job_number && <> · <Link to={`/jobs/${d.job_id}`}><span className="mono">{d.job_number}</span></Link></>}{d.unit_no && <> · <span className="mono" data-peek={`unit:${d.unit_id}`}>{d.unit_no}</span></>} · {dayLabel(d.work_date)}{d.invoice_number && <> · on <Link to={`/invoices/${d.invoice_id}`}>{d.invoice_number}</Link></>}</p>
        </div>
        <div className="row noprint tk-acts">
          {!offline && <button className="btn ghost sm" onClick={() => print()}>Print</button>}
          {!offline && editable && <button className="btn ghost sm" disabled={!!busy} onClick={async () => { const r = await act('copy', {}, ''); if (r) { toast(`Copied to ${r.number} for the next day.`); go(`/tickets/${r.id}`); } }}>Copy to next day</button>}
          {editable && <button className={`btn sm ${dirty || offline ? '' : 'ghost'}`} disabled={!!busy || (!dirty && !offline)} onClick={() => save()}>{busyLabel(busy === 'save', offline ? 'Save on phone' : 'Save', 'Saving')}</button>}
        </div>
      </div>

      {S === 'disputed' && d.dispute_reason && <div className="cf block" style={{ marginBottom: 12 }}><i>!</i><div><b>Customer disputed this ticket:</b> {d.dispute_reason}<div className="tiny">Fix what they flagged, save, and send it again.</div></div></div>}
      {office && d.checks?.length > 0 && !['invoiced', 'void'].includes(S) && <div className="stack noprint" style={{ gap: 6, marginBottom: 12 }}>{d.checks.map((c: any, i: number) => <div key={i} className={`cf ${c.level}`}><i>!</i>{c.msg}</div>)}</div>}
      {office && d.checks?.length === 0 && ['signed', 'submitted'].includes(S) && <div className="cf ok noprint" style={{ marginBottom: 12 }}><i>✓</i>Hours match the board, rates match the price book, nothing missing.</div>}

      <div className="grid g-ticket">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Work</h2></div>
            <div className="sheet-b tk-form">
              <div className="field"><label>Start</label>{editable ? <input className="input" type="datetime-local" value={f.start_at} onChange={e => setF({ ...f, start_at: e.target.value })} /> : <div>{f.start_at ? hm(f.start_at) : '—'}</div>}</div>
              <div className="field"><label>Finish</label>{editable ? <input className="input" type="datetime-local" value={f.end_at} onChange={e => setF({ ...f, end_at: e.target.value })} /> : <div>{f.end_at ? hm(f.end_at) : '—'}</div>}</div>
              <div className="field"><label>Hours</label><div className="tk-hrs">{hours ? `${Math.round(hours * 100) / 100} h` : '—'}</div></div>
              <div className="field"><label>Round trip km</label>{editable ? <input className="input" inputMode="numeric" value={f.km} onChange={e => setF({ ...f, km: e.target.value })} /> : <div>{f.km}</div>}</div>
              <div className="field"><label>PO</label>{editable ? <input className="input" value={f.po} onChange={e => setF({ ...f, po: e.target.value })} placeholder={d.requires_po ? 'Required by this customer' : ''} /> : <div>{f.po || '—'}</div>}</div>
              <div className="field"><label>AFE</label>{editable ? <input className="input" value={f.afe} onChange={e => setF({ ...f, afe: e.target.value })} /> : <div>{f.afe || '—'}</div>}</div>
              <div className="field"><label>Cost code</label>{editable ? <input className="input" value={f.cost_code} onChange={e => setF({ ...f, cost_code: e.target.value })} /> : <div>{f.cost_code || '—'}</div>}</div>
              <div className="field wide"><label>Work done</label>{editable ? <textarea className="input" rows={3} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} placeholder="What was done, volumes hauled, anything unusual" /> : <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{f.description || '—'}</div>}</div>
            </div>
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Charges</h2>{editable && hours > 0 && <span className="tiny mute">{Math.round(hours * 100) / 100} h on site</span>}</div>
            <Lines lines={lines} setLines={setLines} prices={d.prices ?? []} editable={editable} hours={Math.round(hours * 4) / 4} />
          </div>
        </div>

        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Customer approval</h2></div>
            <div className="sheet-b stack" style={{ gap: 10 }}>
              {d.has_signature || (offline && outbox()[clientId.current]?.signature) ? <>
                <img className="sigimg" src={offline ? outbox()[clientId.current]!.signature!.data : d.signature} alt="Customer signature" />
                <div className="small"><b>{offline ? outbox()[clientId.current]!.signature!.name : d.signed_name}</b>{!offline && <span className="mute"> · {new Date(d.signed_at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}</span>}</div>
              </> : d.signed_name ? <div className="small"><b>{d.signed_name}</b> approved {d.signed_via === 'email' ? 'from the emailed link' : 'in the customer portal'}<span className="mute"> · {new Date(d.signed_at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}</span></div>
                : S === 'submitted' ? <div className="small">Sent to the customer{d.approval_email ? <> at <b>{d.approval_email}</b></> : ' (their portal)'}. Waiting on them.{d.approval_link && <div style={{ marginTop: 6 }}><button className="btn ghost sm" onClick={() => { navigator.clipboard.writeText(location.origin + d.approval_link); toast('Approval link copied. Text or email it to the customer.'); }}>Copy approval link</button></div>}</div>
                : <div className="small mute">Not approved yet. Have the customer sign on this screen, or send it to them.</div>}
              {editable && !['signed'].includes(S) && <div className="row noprint" style={{ flexWrap: 'wrap' }}>
                <button className="btn" disabled={!!busy || !lines.length} onClick={async () => { if (offline || await save(true)) setSign(true); }}>Customer signs now</button>
                {!offline && <button className="btn ghost" disabled={!!busy || !lines.length} onClick={async () => { if (await save(true)) setSend(true); }}>{S === 'submitted' ? 'Send again' : 'Send for approval'}</button>}
              </div>}
            </div>
          </div>
          {office && !offline && !['invoiced', 'void'].includes(S) && (
            <div className="sheet noprint">
              <div className="sheet-h"><h2>Office</h2></div>
              <div className="sheet-b row" style={{ flexWrap: 'wrap' }}>
                {['signed', 'submitted', 'draft', 'disputed'].includes(S) && <button className="btn" disabled={!!busy || dirty || d.checks.some((c: any) => c.level === 'block')} onClick={() => { if (S !== 'signed' && !confirm('The customer hasn’t approved this ticket. Approve it for invoicing anyway?')) return; act('approve', {}, `${d.number} is ready to invoice.`); }}>{busyLabel(busy === 'approve', 'Approve for invoicing', 'Approving')}</button>}
                {S !== 'disputed' && <button className="btn ghost" disabled={!!busy} onClick={() => { const reason = prompt('What’s wrong with it? The crew sees this.'); if (reason) act('dispute', { reason }, 'Marked disputed.'); }}>Flag a problem</button>}
                {['approved', 'signed', 'disputed'].includes(S) && <button className="btn ghost" disabled={!!busy} onClick={() => act('reopen', {}, 'Back to draft.')}>Reopen</button>}
                <button className="btn ghost danger-t" disabled={!!busy} onClick={() => { const reason = prompt('Void this ticket? Say why (kept in the history).'); if (reason !== null) act('void', { reason }, 'Voided.'); }}>Void</button>
                {dirty && <div className="tiny mute" style={{ width: '100%' }}>Save your changes first.</div>}
              </div>
            </div>
          )}
          <div className="sheet">
            <div className="sheet-h"><h2>Photos</h2>{editable && <label className="btn ghost sm noprint">{busy === 'photo' ? 'Adding…' : 'Add photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={e => { const fl = e.target.files?.[0]; if (fl) addPhoto(fl); e.target.value = ''; }} /></label>}</div>
            <div className="sheet-b">
              {(offline ? photos.length : d.photos.length) === 0 ? <div className="small mute">Site before and after, tank levels, disposal receipts.</div> : (
                <div className="tphotos">{offline ? photos.map((p, i) => <img key={i} src={p} alt="" />) : d.photos.map((p: any) => <a key={p.id} href={`/api/ops/tickets/${d.id}/photos/${p.id}`} target="_blank" rel="noreferrer"><img src={`/api/ops/tickets/${d.id}/photos/${p.id}`} alt={p.caption || 'Ticket photo'} loading="lazy" /></a>)}</div>
              )}
            </div>
          </div>
          {d.crew?.length > 0 && <div className="sheet"><div className="sheet-h"><h2>Crew</h2></div><div className="sheet-b small">{d.crew.map((c: any) => <div key={c.person_id}><span data-peek={`person:${c.person_id}`}>{c.name}</span> <span className="mute">· {c.role}</span></div>)}</div></div>}
          {!offline && <Comments entity="ticket" id={d.id} />}
          {!offline && <div className="sheet noprint">
            <div className="sheet-h"><h2>History</h2><span className="tiny mute">Every change, who made it</span></div>
            <div className="tlog">{d.history.map((h: any) => <div key={h.id}><div className="row" style={{ gap: 6 }}><b className="small">{h.action[0].toUpperCase() + h.action.slice(1)}</b><span className="tiny mute">{h.actor} · {new Date(h.at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>{h.detail && <div className="tiny mute" style={{ whiteSpace: 'pre-wrap' }}>{h.detail}</div>}</div>)}</div>
          </div>}
        </div>
      </div>
      <div className="print-only tk-print-foot">Subtotal {$(t.sub)} · GST {$(t.gst)} · Total {$(t.total)} · {meta.company.name}</div>

      {sign && <SignPanel number={d.number} total={t.total} lines={lines} onClose={() => setSign(false)} onSign={async (name, data) => {
        if (offline) { saveOffline({ name, data }); setSign(false); toast('Signed and saved on this phone. It uploads when you have signal.'); syncOutbox(); load(); return; }
        const r = await act('sign', { name, data }, 'Signed. The office has been told.'); if (r) setSign(false);
      }} />}
      {send && <SendPanel d={d} onClose={() => setSend(false)} onSent={() => { setSend(false); load(); }} />}
    </>
  );
}

function SignPanel({ number, total, lines, onClose, onSign }: { number: string; total: number; lines: any[]; onClose: () => void; onSign: (name: string, data: string) => Promise<void> }) {
  const [name, setName] = useState(''); const [data, setData] = useState(''); const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel sign-panel" role="dialog" aria-label="Customer signature">
        <div className="panel-h"><div><div className="eyebrow">Hand the phone to the customer</div><h2>Approve ticket {number}</h2></div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">
          <div className="sign-sum">{lines.map((l, i) => <div key={i}><span>{l.label}</span><span className="mute">{l.qty} {l.uom}</span><b>{$((+l.qty || 0) * (+l.rate || 0))}</b></div>)}<div className="grand"><span>Total with GST</span><span /><b>{$(total)}</b></div></div>
          <div className="field"><label>Your name</label><input className="input" autoComplete="name" value={name} onChange={e => setName(e.target.value)} placeholder="First and last name" /></div>
          <SignaturePad onChange={setData} />
          <div className="tiny mute">By signing you confirm the work and charges above.</div>
        </div>
        <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || !name.trim() || !data} onClick={async () => { setBusy(true); await onSign(name.trim(), data); setBusy(false); }}>{busyLabel(busy, 'Approve and sign', 'Saving')}</button></div>
      </div>
    </>
  );
}

function SendPanel({ d, onClose, onSent }: { d: any; onClose: () => void; onSent: () => void }) {
  const [email, setEmail] = useState(d.approval_email || d.billing_email || ''); const [busy, setBusy] = useState(false); const [link, setLink] = useState('');
  async function go() {
    setBusy(true);
    try { const r = await api(`/api/ops/tickets/${d.id}/submit`, { method: 'POST', json: { email } }); setLink(r.link); toast(r.emailed ? `Emailed to ${email}.` : email ? `Couldn’t email it${r.emailError ? '' : ' from here'}. Copy the link below and send it.` : 'Sent to their portal.'); if (r.emailed || !email) onSent(); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" role="dialog" aria-label="Send for approval">
        <div className="panel-h"><div><div className="eyebrow">Send for approval</div><h2>{d.number} · {$(d.total)}</h2><div className="tiny mute">The customer gets a link to review, approve or dispute it. No sign-in needed. It also shows in their portal.</div></div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">
          <div className="field"><label>Customer email (leave blank for portal only)</label><input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="foreman@operator.ca" /></div>
          {link && <div className="field"><label>Approval link</label><div className="row"><input className="input" readOnly value={link} onFocus={e => e.target.select()} /><button className="btn ghost sm" onClick={() => { navigator.clipboard.writeText(link); toast('Copied.'); }}>Copy</button></div></div>}
        </div>
        <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={link ? onSent : onClose}>{link ? 'Done' : 'Cancel'}</button>{!link && <button className="btn" disabled={busy} onClick={go}>{busyLabel(busy, email ? 'Send' : 'Send to portal', 'Sending')}</button>}</div>
      </div>
    </>
  );
}

// ---------------- invoices ----------------
export function Invoices() {
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const load = () => api('/api/ops/invoices').then(x => { setD(x); setSel(new Set(x.ready.map((r: any) => r.id))); }).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return <Skeleton rows={10} />;
  const groups = new Map<string, any[]>(); for (const r of d.ready) { const k = `${r.customer}|${r.po}|${r.afe}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const picked = d.ready.filter((r: any) => sel.has(r.id));
  const nInv = new Set(picked.map((r: any) => `${r.customer_id}|${r.po}|${r.afe}`)).size;
  const sum = (st: string) => d.invoices.filter((i: any) => i.status === st).reduce((s: number, i: any) => s + i.total, 0);
  async function create() {
    setBusy(true);
    try { const r = await api('/api/ops/invoices', { method: 'POST', json: { ticket_ids: [...sel] } }); toast(`${r.invoices.length} invoice${r.invoices.length > 1 ? 's' : ''} created: ${r.invoices.map((i: any) => i.number).join(', ')}`); load(); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="head"><div><h1>Invoices</h1><p>Approved tickets roll up into one invoice per customer per PO or AFE. Export to QuickBooks, Sage or any accounting system as CSV.</p></div><div className="row"><Link to="/prices" className="btn ghost sm">Price book</Link><a className="btn ghost sm" href="/api/ops/invoices/export.csv">Export all CSV</a></div></div>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <div className="sheet stat"><div className="eyebrow">Ready to invoice</div><div className="v">{$(d.ready.reduce((s: number, r: any) => s + r.total, 0))}</div><div className="d">{d.ready.length} approved ticket{d.ready.length === 1 ? '' : 's'}</div></div>
        <div className="sheet stat"><div className="eyebrow">Draft</div><div className="v">{$(sum('draft'))}</div><div className="d">not sent yet</div></div>
        <div className="sheet stat"><div className="eyebrow">Outstanding</div><div className="v">{$(sum('sent'))}</div><div className="d">{d.invoices.filter((i: any) => i.overdue).length} overdue</div></div>
        <div className="sheet stat"><div className="eyebrow">Paid</div><div className="v">{$(sum('paid'))}</div><div className="d">all time</div></div>
      </div>
      {d.ready.length > 0 && (
        <div className="sheet" style={{ marginBottom: 14 }}>
          <div className="sheet-h"><div><h2>Ready to invoice</h2><div className="tiny mute">{picked.length} ticket{picked.length === 1 ? '' : 's'} selected → {nInv} invoice{nInv === 1 ? '' : 's'}</div></div><button className="btn sm" disabled={busy || !picked.length} onClick={create}>{busyLabel(busy, `Create ${nInv || ''} invoice${nInv === 1 ? '' : 's'}`, 'Creating')}</button></div>
          <table className="log dense cards"><tbody>{[...groups.entries()].map(([k, rs]) => [
            <tr key={k}><td colSpan={5} className="grp"><b>{rs[0].customer}</b>{rs[0].po && <span className="mute"> · {rs[0].po}</span>}{rs[0].afe && <span className="mute"> · AFE {rs[0].afe}</span>}<span className="mute"> · {$(rs.reduce((s, r) => s + r.total, 0))}</span></td></tr>,
            ...rs.map(r => <tr key={r.id}><td style={{ width: 28 }}><input type="checkbox" aria-label={`Include ${r.number}`} checked={sel.has(r.id)} onChange={e => { const s = new Set(sel); e.target.checked ? s.add(r.id) : s.delete(r.id); setSel(s); }} /></td><td><Link to={`/tickets/${r.id}`}><b className="mono">{r.number}</b></Link></td><td className="small">{r.job_number && <span className="mono">{r.job_number}</span>} {r.unit_no && <span className="mono mute">· {r.unit_no}</span>}</td><td className="small">{dayLabel(r.work_date, { month: 'short', day: 'numeric' })}</td><td className="n">{$(r.total)}</td></tr>),
          ])}</tbody></table>
        </div>
      )}
      <div className="sheet scroll-x">
        {d.invoices.length === 0 ? <div className="empty">No invoices yet. Approve tickets, then create invoices above.</div> : (
          <table className="log cards">
            <thead><tr><th>Invoice</th><th>Customer</th><th>Issued</th><th>Due</th><th className="n">Tickets</th><th className="n">Total</th><th>Status</th></tr></thead>
            <tbody>{d.invoices.map((i: any) => <tr key={i.id} className="click" onClick={() => go(`/invoices/${i.id}`)}><td><b className="mono">{i.number}</b>{i.po && <div className="tiny mute">{i.po}</div>}</td><td data-peek={`customer:${i.customer_id}`}>{i.customer}</td><td className="small">{i.issue_date}</td><td className="small">{i.due_date}</td><td className="n">{i.ntickets}</td><td className="n">{$(i.total)}</td><td><span className={`pill ${i.status === 'paid' ? 'green' : i.overdue ? 'red' : i.status === 'sent' ? 'blue' : ''}`}>{i.overdue ? 'Overdue' : i.status[0].toUpperCase() + i.status.slice(1)}</span>{i.exported_at && <div className="tiny mute">Exported</div>}</td></tr>)}</tbody>
          </table>
        )}
      </div>
    </>
  );
}

export function InvoicePage({ id }: { id: string }) {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null); const [busy, setBusy] = useState('');
  const load = () => api(`/api/ops/invoices/${id}`).then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, [id]);
  if (!d || !meta) return <Skeleton rows={10} />;
  async function set(status: string) {
    if (status === 'void' && !confirm(`Void ${d.number}? Its tickets go back to Ready to invoice.`)) return;
    setBusy(status); try { await api(`/api/ops/invoices/${d.id}/status`, { method: 'POST', json: { status } }); toast(`Marked ${status}.`); load(); } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  return (
    <>
      <div className="crumbs noprint"><Link to="/invoices">Invoices</Link> / {d.number}</div>
      <div className="row noprint" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <span className={`pill ${d.status === 'paid' ? 'green' : d.status === 'sent' ? 'blue' : d.status === 'void' ? 'red' : ''}`}>{d.status[0].toUpperCase() + d.status.slice(1)}</span><span className="sp" />
        <button className="btn ghost sm" onClick={() => print()}>Print / PDF</button>
        <a className="btn ghost sm" href={`/api/ops/invoices/export.csv?ids=${d.id}`}>Export CSV</a>
        {d.status === 'draft' && <button className="btn sm" disabled={!!busy} onClick={() => set('sent')}>Mark sent</button>}
        {d.status === 'sent' && <button className="btn sm" disabled={!!busy} onClick={() => set('paid')}>Mark paid</button>}
        {d.status !== 'void' && d.status !== 'paid' && <button className="btn ghost sm danger-t" disabled={!!busy} onClick={() => set('void')}>Void</button>}
      </div>
      <div className="sheet invoice">
        <div className="inv-top"><div><img src="/logo.svg" alt="" /><b>{d.company}</b></div><div className="inv-no"><div className="eyebrow">Invoice</div><h1 className="mono">{d.number}</h1></div></div>
        <div className="inv-meta"><div><div className="eyebrow">Bill to</div><b>{d.customer}</b>{d.billing_email && <div className="small mute">{d.billing_email}</div>}</div><dl className="facts"><dt>Issued</dt><dd>{d.issue_date}</dd><dt>Due</dt><dd>{d.due_date} · Net {d.terms_days}</dd>{d.po && <><dt>PO</dt><dd>{d.po}</dd></>}{d.afe && <><dt>AFE</dt><dd>{d.afe}</dd></>}</dl></div>
        <table className="log inv-lines"><thead><tr><th>Ticket · item</th><th className="n">Qty</th><th className="n">Rate</th><th className="n">Amount</th></tr></thead>
          <tbody>{d.tickets.map((tk: any) => [
            <tr key={tk.id}><td colSpan={4} className="grp"><Link to={`/tickets/${tk.id}`}><b className="mono">{tk.number}</b></Link> · {tk.work_date}{tk.unit_no && <> · {tk.unit_no}</>}{tk.job_number && <> · {tk.job_number}</>}{tk.lsd && <> · <span className="mono">{tk.lsd}</span></>}{tk.signed_name && <span className="mute"> · approved by {tk.signed_name}</span>}</td></tr>,
            ...tk.lines.map((l: any) => <tr key={l.id}><td>{l.label}</td><td className="n">{l.qty} {l.uom}</td><td className="n">{$(l.rate)}</td><td className="n">{$(l.amount)}</td></tr>),
          ])}</tbody></table>
        <div className="inv-tot"><div><span>Subtotal</span><b>{$(d.subtotal)}</b></div><div><span>GST 5%</span><b>{$(d.gst)}</b></div><div className="grand"><span>Total due</span><b>{$(d.total)}</b></div></div>
      </div>
      <div style={{ maxWidth: 900, marginTop: 14 }}><Comments entity="invoice" id={d.id} /></div>
    </>
  );
}

// ---------------- price book ----------------
export function PriceBook() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [cust, setCust] = useState('');
  const [edit, setEdit] = useState<any>(null);
  const load = () => api(`/api/ops/prices${cust ? `?customer=${cust}` : ''}`).then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, [cust]);
  if (!d || !meta) return <Skeleton rows={10} />;
  const billing = can(meta, 'billing');
  const rows = d.items.filter((i: any) => cust ? true : !i.customer_id);
  const special = (code: string) => d.items.find((i: any) => i.customer_id && i.code === code);
  async function save() {
    try { await api('/api/ops/prices', { method: 'POST', json: edit }); toast('Saved. New tickets use this rate.'); setEdit(null); load(); } catch (e: any) { toast(e.message); }
  }
  return (
    <>
      <div className="head"><div><h1>Price book</h1><p>Standard rates, with customer rates that override them (MSA pricing). Tickets fill in from here; any line typed over gets flagged for the office.</p></div>{billing && <button className="btn" onClick={() => setEdit({ customer_id: cust, code: '', label: '', kind: 'equipment', uom: 'hr', rate: 0, unit_type: '' })}>+ Add {cust ? 'customer rate' : 'item'}</button>}</div>
      <div className="filters"><select className="select sm" style={{ width: 'auto', minWidth: 220 }} value={cust} onChange={e => setCust(e.target.value)}><option value="">Standard rates</option>{d.customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>{cust && <span className="small mute">Showing what this customer pays. Their own rates are marked.</span>}</div>
      <div className="sheet scroll-x">
        <table className="log cards">
          <thead><tr><th>Code</th><th>Item</th><th>Type</th><th className="n">Rate</th><th /></tr></thead>
          <tbody>{(cust ? rows.filter((i: any) => i.customer_id || !special(i.code)) : rows).map((i: any) => (
            <tr key={i.id}><td className="mono small">{i.code}</td><td>{i.label}{i.customer_id && <> <span className="pill blue">Customer rate</span></>}{i.unit_type && <div className="tiny mute">{meta.types.find(t => t.code === i.unit_type)?.label ?? i.unit_type}</div>}</td><td className="small">{KIND_LABEL[i.kind]}</td><td className="n">{$(i.rate)}<span className="tiny mute"> /{i.uom}</span></td>
              <td className="n">{billing && <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>{cust && !i.customer_id && <button className="btn ghost sm" onClick={() => setEdit({ ...i, id: undefined, customer_id: cust, label: i.label })}>Set customer rate</button>}<button className="btn ghost sm" onClick={() => setEdit({ ...i })}>Edit</button>{i.customer_id && <button className="btn ghost sm" onClick={async () => { await api(`/api/ops/prices/${i.id}`, { method: 'DELETE' }); load(); }}>Remove</button>}</div>}</td></tr>
          ))}</tbody>
        </table>
      </div>
      {edit && <>
        <div className="panel-back" onClick={() => setEdit(null)} />
        <div className="panel" role="dialog" aria-label="Price item">
          <div className="panel-h"><div><div className="eyebrow">{edit.customer_id ? `Rate for ${d.customers.find((c: any) => c.id === edit.customer_id)?.name}` : 'Standard rate'}</div><h2>{edit.id ? 'Edit item' : 'New item'}</h2></div><button className="x" onClick={() => setEdit(null)}>×</button></div>
          <div className="panel-b">
            <div className="grid g2"><div className="field"><label>Code</label><input className="input" value={edit.code} disabled={!!edit.customer_id && !edit.id && !!edit.code} onChange={e => setEdit({ ...edit, code: e.target.value.toUpperCase() })} placeholder="VAC" /></div><div className="field"><label>Type</label><select className="select" value={edit.kind} onChange={e => setEdit({ ...edit, kind: e.target.value })}>{d.kinds.map((k: string) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></div></div>
            <div className="field"><label>Name on the ticket</label><input className="input" value={edit.label} onChange={e => setEdit({ ...edit, label: e.target.value })} /></div>
            <div className="grid g2"><div className="field"><label>Rate ($)</label><input className="input" inputMode="decimal" value={edit.rate} onChange={e => setEdit({ ...edit, rate: e.target.value })} /></div><div className="field"><label>Per</label><select className="select" value={edit.uom} onChange={e => setEdit({ ...edit, uom: e.target.value })}>{d.uoms.map((u: string) => <option key={u}>{u}</option>)}</select></div></div>
            {['equipment', 'standby'].includes(edit.kind) && <div className="field"><label>Truck type it applies to</label><select className="select" value={edit.unit_type} onChange={e => setEdit({ ...edit, unit_type: e.target.value })}><option value="">Any</option>{meta.types.map(t => <option key={t.code} value={t.code}>{t.label}</option>)}</select><div className="tiny mute">Tickets for this truck type start with this line.</div></div>}
          </div>
          <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={() => setEdit(null)}>Cancel</button><button className="btn" onClick={save}>Save</button></div>
        </div>
      </>}
    </>
  );
}

// ---------------- public approval page (from the emailed link; no sign-in) ----------------
export function ApprovePage({ token }: { token: string }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState('');
  const [name, setName] = useState(''); const [sig, setSig] = useState(''); const [mode, setMode] = useState<'' | 'dispute'>(''); const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false); const [done, setDone] = useState('');
  const base = `/api/approve/${encodeURIComponent(token)}`;
  useEffect(() => { fetch(base).then(async r => { const j: any = await r.json(); if (!r.ok) throw new Error(j.error); setD(j); }).catch(e => setErr(e.message)); }, []);
  async function submit(decision: 'approve' | 'dispute') {
    setBusy(true);
    try { const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision, name, reason, data: sig }) }); const j: any = await r.json(); if (!r.ok) throw new Error(j.error); setDone(decision); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  if (err) return <div className="auth-form" style={{ minHeight: '100%' }}><div className="box stack" style={{ textAlign: 'center' }}><img src="/logo.svg" alt="" style={{ width: 44, height: 44, borderRadius: 10, margin: '0 auto' }} /><h1 style={{ fontSize: 22 }}>{err}</h1><p className="mute">Ask the company that sent it for a new link.</p></div></div>;
  if (!d) return <div className="approve-wrap"><Skeleton rows={8} /></div>;
  const tk = d.ticket;
  return (
    <div className="approve-wrap">
      <div className="row" style={{ marginBottom: 16 }}><img src="/logo.svg" alt="" style={{ width: 28, height: 28, borderRadius: 6 }} /><b>{d.company}</b><span className="sp" /><span className="tiny mute">Field ticket approval</span></div>
      <div className="sheet">
        <div className="sheet-h"><div><h1 className="mono" style={{ fontSize: 22 }}>{tk.number}</h1><div className="small mute">{tk.customer} · {dayLabel(tk.work_date)}{tk.unit_no && ` · unit ${tk.unit_no}`}{tk.job_number && ` · job ${tk.job_number}`}</div></div><span className={`pill ${TONE[tk.status]}`}>{tk.status === 'submitted' ? 'Needs your approval' : tk.status_label}</span></div>
        <div className="sheet-b stack" style={{ gap: 10 }}>
          <dl className="facts">{tk.site && <><dt>Site</dt><dd className="mono">{tk.site}</dd></>}{tk.start_at && <><dt>On site</dt><dd>{hm(tk.start_at)}–{hm(tk.end_at)}</dd></>}{tk.po && <><dt>PO</dt><dd>{tk.po}</dd></>}{tk.afe && <><dt>AFE</dt><dd>{tk.afe}</dd></>}{tk.crew.length > 0 && <><dt>Crew</dt><dd>{tk.crew.map((c: any) => c.name).join(', ')}</dd></>}</dl>
          {tk.description && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{tk.description}</div>}
        </div>
        <div className="sign-sum" style={{ margin: '0 16px 16px' }}>{tk.lines.map((l: any, i: number) => <div key={i}><span>{l.label}</span><span className="mute">{l.qty} {l.uom} × {$(l.rate)}</span><b>{$(l.amount)}</b></div>)}<div><span>GST 5%</span><span /><b>{$(tk.gst)}</b></div><div className="grand"><span>Total</span><span /><b>{$(tk.total)}</b></div></div>
        {tk.photos.length > 0 && <div className="tphotos" style={{ padding: '0 16px 16px' }}>{tk.photos.map((p: string) => <a key={p} href={`${base}/photos/${p}`} target="_blank" rel="noreferrer"><img src={`${base}/photos/${p}`} alt="" loading="lazy" /></a>)}</div>}
      </div>
      {done ? <div className={`cf ${done === 'approve' ? 'ok' : 'warn'}`} style={{ marginTop: 14 }}><i>✓</i>{done === 'approve' ? `Approved. Thanks, ${name.split(' ')[0]}. ${d.company} has been told.` : `Sent back to ${d.company} with your note. They’ll fix it and send it again.`}</div>
        : tk.status !== 'submitted' ? <div className="cf ok" style={{ marginTop: 14 }}><i>✓</i>This ticket is {tk.status_label.toLowerCase()}{tk.signed_name ? ` (${tk.signed_name})` : ''}. Nothing to do.</div>
        : <div className="sheet" style={{ marginTop: 14 }}><div className="sheet-b stack" style={{ gap: 12 }}>
          <div className="field"><label>Your name</label><input className="input" autoComplete="name" value={name} onChange={e => setName(e.target.value)} /></div>
          {mode === 'dispute' ? <div className="field"><label>What needs fixing?</label><textarea className="input" rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. crew left site at 3:30, not 5:00" /></div> : <><SignaturePad onChange={setSig} /><div className="tiny mute">Signing is optional. Typing your name and approving is enough.</div></>}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {mode === 'dispute' ? <><button className="btn ghost" onClick={() => setMode('')}>Back</button><span className="sp" /><button className="btn danger" disabled={busy || !name.trim() || !reason.trim()} onClick={() => submit('dispute')}>{busyLabel(busy, 'Send back with note', 'Sending')}</button></>
              : <><button className="btn ghost" onClick={() => setMode('dispute')}>Something’s wrong</button><span className="sp" /><button className="btn" disabled={busy || !name.trim()} onClick={() => submit('approve')}>{busyLabel(busy, `Approve ${$(tk.total)}`, 'Approving')}</button></>}
          </div>
        </div></div>}
      <p className="tiny mute" style={{ textAlign: 'center', marginTop: 18 }}>Sent with Service Road Ops</p>
    </div>
  );
}

// ---------------- customer portal section ----------------
export function PortalTickets() {
  const [d, setD] = useState<any>(null); const [open, setOpen] = useState<string | null>(null); const [sel, setSel] = useState<Set<string>>(new Set()); const [busy, setBusy] = useState(false);
  const load = () => api('/api/ops/portal/tickets').then(setD).catch(() => setD({ tickets: [], invoices: [] }));
  useEffect(() => { load(); }, []);
  if (!d) return null;
  const waiting = d.tickets.filter((t: any) => t.status === 'submitted');
  async function batch() {
    const name = prompt('Your name, for the approval record'); if (!name) return;
    setBusy(true); try { const r = await api('/api/ops/portal/tickets/batch-approve', { method: 'POST', json: { ids: [...sel], name } }); toast(`${r.approved} approved.`); setSel(new Set()); load(); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="sheet">
        <div className="sheet-h"><div><h2>Field tickets</h2><div className="tiny mute">{waiting.length ? `${waiting.length} waiting for your approval` : 'Nothing waiting on you'}</div></div>{sel.size > 0 && <button className="btn sm" disabled={busy} onClick={batch}>{busyLabel(busy, `Approve ${sel.size}`, 'Approving')}</button>}</div>
        {d.tickets.length === 0 ? <div className="empty small">Tickets show here once the crew sends them.</div> : (
          <table className="log dense"><tbody>{d.tickets.slice(0, 40).map((t: any) => (
            <tr key={t.id} className="click" onClick={() => setOpen(t.id)}>
              <td style={{ width: 28 }} onClick={e => e.stopPropagation()}>{t.status === 'submitted' && <input type="checkbox" aria-label={`Select ${t.number}`} checked={sel.has(t.id)} onChange={e => { const s = new Set(sel); e.target.checked ? s.add(t.id) : s.delete(t.id); setSel(s); }} />}</td>
              <td><b className="mono">{t.number}</b><div className="tiny mute">{t.work_date}{t.unit_no && ` · ${t.unit_no}`}{t.po && ` · ${t.po}`}</div></td>
              <td className="n">{$(t.total)}</td>
              <td><span className={`pill ${t.status === 'submitted' ? 'amber' : TONE[t.status]}`}>{t.status_label}</span></td>
            </tr>
          ))}</tbody></table>
        )}
      </div>
      {d.invoices.length > 0 && <div className="sheet"><div className="sheet-h"><h2>Invoices</h2></div><table className="log dense"><tbody>{d.invoices.map((i: any) => <tr key={i.id}><td><b className="mono">{i.number}</b><div className="tiny mute">{i.issue_date}{i.po && ` · ${i.po}`}</div></td><td className="small">Due {i.due_date}</td><td className="n">{$(i.total)}</td><td><span className={`pill ${i.status === 'paid' ? 'green' : 'blue'}`}>{i.status === 'paid' ? 'Paid' : 'Open'}</span></td></tr>)}</tbody></table></div>}
      {open && <PortalTicket id={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
    </>
  );
}
function PortalTicket({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { meta } = useMeta();
  const [tk, setTk] = useState<any>(null); const [name, setName] = useState(''); const [sig, setSig] = useState(''); const [reason, setReason] = useState(''); const [mode, setMode] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/api/ops/portal/tickets/${id}`).then(setTk).catch(e => toast(e.message)); }, [id]);
  async function go(path: string, json: any, msg: string) { setBusy(true); try { await api(`/api/ops/portal/tickets/${id}/${path}`, { method: 'POST', json }); toast(msg); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" role="dialog" aria-label="Field ticket">
        <div className="panel-h"><div><div className="eyebrow">Field ticket from {meta?.company.name}</div><h2 className="mono">{tk?.number ?? '…'}</h2>{tk && <div className="tiny mute">{dayLabel(tk.work_date)}{tk.unit_no && ` · ${tk.unit_no}`}{tk.site && ` · ${tk.site}`}</div>}</div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">{!tk ? <Skeleton rows={6} /> : <>
          {tk.description && <div className="small">{tk.description}</div>}
          <div className="sign-sum">{tk.lines.map((l: any, i: number) => <div key={i}><span>{l.label}</span><span className="mute">{l.qty} {l.uom}</span><b>{$(l.amount)}</b></div>)}<div><span>GST</span><span /><b>{$(tk.gst)}</b></div><div className="grand"><span>Total</span><span /><b>{$(tk.total)}</b></div></div>
          {tk.photos.length > 0 && <div className="tphotos">{tk.photos.map((p: string) => <img key={p} src={`/api/ops/portal/tickets/${tk.id}/photos/${p}`} alt="" loading="lazy" />)}</div>}
          <Comments entity="ticket" id={tk.id} title="Questions about this ticket" />
          {tk.status === 'submitted' ? <>
            <div className="field"><label>Your name</label><input className="input" value={name} onChange={e => setName(e.target.value)} /></div>
            {mode === 'dispute' ? <div className="field"><label>What needs fixing?</label><textarea className="input" rows={3} value={reason} onChange={e => setReason(e.target.value)} /></div> : <SignaturePad onChange={setSig} />}
          </> : <div className="cf ok"><i>✓</i>{tk.status_label}{tk.signed_name && ` · ${tk.signed_name}`}</div>}
        </>}</div>
        {tk?.status === 'submitted' && <div className="panel-f">{mode === 'dispute' ? <><button className="btn ghost" onClick={() => setMode('')}>Back</button><span className="sp" /><button className="btn danger" disabled={busy || !reason.trim()} onClick={() => go('dispute', { reason }, 'Sent back with your note.')}>Send back</button></> : <><button className="btn ghost" onClick={() => setMode('dispute')}>Something’s wrong</button><span className="sp" /><button className="btn" disabled={busy || !name.trim()} onClick={() => go('approve', { name, data: sig }, 'Approved. Thanks.')}>{busyLabel(busy, 'Approve', 'Approving')}</button></>}</div>}
      </div>
    </>
  );
}
