// Capture: photograph or paste anything and the AI turns it into a draft record to check, then create.
// Paper field tickets → field tickets. Supplier invoices and receipts → costs. The shop whiteboard → bookings.
// Customer work orders, POs, emails and texts → jobs. "Kyle off Thursday" → time off. Nothing saves until Create.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel } from '../ops';

const KIND: Record<string, string> = { field_ticket: 'Field ticket', supplier_invoice: 'Supplier invoice or receipt', whiteboard: 'Dispatch whiteboard', work_order: 'Work request', time_off: 'Time off', maintenance: 'Shop day', message: 'Message' };
const CATS = ['fuel', 'parts', 'repairs', 'tires', 'disposal', 'rental', 'other'];
const $ = (n: number) => `$${(Number(n) || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function readFile(f: File): Promise<string> {
  if (f.type === 'application/pdf') return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f); });
  return new Promise((res, rej) => {   // photos: shrink to ~1800 px so a phone shot uploads quickly but stays readable
    const img = new Image(); const url = URL.createObjectURL(f);
    img.onload = () => { const k = Math.min(1, 1800 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.8)); };
    img.onerror = rej; img.src = url;
  });
}

export function CaptureBox({ hint, placeholder, onRead, compact }: { hint?: string; placeholder?: string; onRead: (r: any) => void; compact?: boolean }) {
  const [files, setFiles] = useState<string[]>([]); const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [drag, setDrag] = useState(false);
  async function add(list: FileList | File[]) { const out = [...files]; for (const f of Array.from(list).slice(0, 4 - files.length)) out.push(await readFile(f)); setFiles(out); }
  async function read() {
    setBusy(true);
    try { const r = await api('/api/ops/capture', { method: 'POST', json: { files, text, hint } }); setFiles([]); setText(''); onRead(r); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <div className={`capbox ${drag ? 'drag' : ''} ${compact ? 'compact' : ''}`} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
      onPaste={e => { const fl = Array.from(e.clipboardData.files); if (fl.length) { e.preventDefault(); add(fl); } }}>
      {!compact && <div className="row cap-btns">
        <label className="btn">Take photo<input type="file" accept="image/*" capture="environment" hidden onChange={e => e.target.files && add(e.target.files)} /></label>
        <label className="btn ghost">Upload photos or PDF<input type="file" accept="image/*,application/pdf" multiple hidden onChange={e => e.target.files && add(e.target.files)} /></label>
        <span className="tiny mute">or drop files here, or paste a text below</span>
      </div>}
      {files.length > 0 && <div className="cap-files">{files.map((f, i) => <div key={i} className="cap-file">{f.startsWith('data:application/pdf') ? <div className="pdf">PDF</div> : <img src={f} alt="" />}<button className="x" aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button></div>)}</div>}
      <textarea className="input" rows={compact ? 2 : 4} value={text} onChange={e => setText(e.target.value)} placeholder={placeholder ?? 'Paste a customer text or email, a work order, or type: "Kyle off next Thursday and Friday"'} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (text.trim() || files.length)) read(); }} />
      <div className="row"><span className="tiny mute">{busy ? 'Reading… handwriting takes about 15 seconds.' : 'Nothing is saved until you check it and press Create.'}</span><span className="sp" /><button className="btn" disabled={busy || (!files.length && !text.trim())} onClick={read}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Reading</> : 'Read it'}</button></div>
    </div>
  );
}

export default function Capture() {
  const { meta } = useMeta();
  const [r, setR] = useState<any>(null);
  const [recent, setRecent] = useState<any>(null);
  const loadRecent = () => api('/api/ops/capture').then(setRecent).catch(() => {});
  useEffect(() => { loadRecent(); }, []);
  if (!meta) return null;
  return (
    <>
      <div className="head"><div><h1>Capture</h1><p>Take a photo or paste it in: paper field tickets, supplier invoices and fuel receipts, the shop whiteboard, a customer’s work order, PO, email or text. The AI reads it, matches your customers, trucks, crew and jobs, and you check it before anything is created.</p></div></div>
      {!r ? <CaptureBox onRead={setR} /> : <Review r={r} onDone={() => { setR(null); loadRecent(); }} />}
      <div className="sheet" style={{ marginTop: 16 }}>
        <div className="sheet-h"><h2>Recent</h2>{can(meta, 'spend') && <Link to="/costs" className="btn ghost sm">Supplier costs</Link>}</div>
        {!recent ? <Skeleton rows={3} /> : recent.captures.length === 0 ? <div className="empty small">Nothing captured yet.</div> : (
          <table className="log dense cards"><tbody>{recent.captures.map((x: any) => <tr key={x.id}><td><b className="small">{KIND[x.kind] ?? x.kind}</b><div className="tiny mute">{x.summary || x.input_text}</div></td><td className="small mute">{x.created_by} · {new Date(x.created_at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td><td>{x.status === 'applied' ? <ResultLink r={x.result} /> : <span className={`pill ${x.status === 'review' ? 'amber' : ''}`}>{x.status === 'review' ? 'Not created' : 'Discarded'}</span>}</td></tr>)}</tbody></table>
        )}
      </div>
    </>
  );
}
function ResultLink({ r }: { r: string }) {
  const [k, id] = (r || '').split(':'); const to = k === 'ticket' ? `/tickets/${id}` : k === 'job' ? `/jobs/${id}` : k === 'cost' ? '/costs' : k === 'person' ? `/people/${id}` : k === 'board' ? `/board?d=${id}` : '';
  return to ? <Link to={to} className="pill green">Created</Link> : <span className="pill green">Created</span>;
}

/** The draft, editable, with what to check called out. */
export function Review({ r, onDone }: { r: any; onDone: (result?: string) => void }) {
  const { meta } = useMeta(); const { go } = useRoute();
  const [d, setD] = useState<any>(r.data);
  const [busy, setBusy] = useState(false);
  const [lists, setLists] = useState<any>({ customers: [], units: [], people: [] });
  useEffect(() => {
    Promise.all([api('/api/ops/customers').then(x => x.customers).catch(() => []), api('/api/ops/units').then(x => x.units).catch(() => []), api('/api/ops/people').then(x => x.people).catch(() => [])]).then(([customers, units, people]) => setLists({ customers, units, people }));
  }, []);
  const set = (k: string, v: any) => setD({ ...d, [k]: v });
  async function finish(result: string, msg: string, to?: string) { await api(`/api/ops/capture/${r.id}/done`, { method: 'POST', json: { result } }); toast(msg); onDone(result); if (to) go(to); }
  async function create() {
    setBusy(true);
    try {
      if (r.kind === 'field_ticket' || r.kind === 'supplier_invoice') {
        const x = await api(`/api/ops/capture/${r.id}/apply`, { method: 'POST', json: { kind: r.kind, data: d } });
        toast(r.kind === 'field_ticket' ? 'Ticket created from the scan. Check it, then send it for approval.' : 'Cost filed.'); onDone(x.result);
        if (x.result.startsWith('ticket:')) go(`/tickets/${x.result.slice(7)}`);
      } else if (r.kind === 'work_order') {
        let site_id = d.site_id;
        if (!site_id && d.new_site && d.customer_id) site_id = (await api(`/api/ops/customers/${d.customer_id}/sites`, { method: 'POST', json: d.new_site })).id;
        const j = await api('/api/ops/jobs', { method: 'POST', json: { ...d, site_id, notes: [d.contact && `Contact: ${d.contact}`, 'Created from a captured message.'].filter(Boolean).join('\n') } });
        await finish(`job:${j.id}`, `${j.number} created. Book trucks on the board.`, `/board?d=${d.req_date}`);
      } else if (r.kind === 'time_off') {
        await api(`/api/ops/people/${d.person_id}/time-off`, { method: 'POST', json: d }); await finish(`person:${d.person_id}`, `Time off added for ${d.person}.`);
      } else if (r.kind === 'maintenance') {
        const end = new Date(Date.parse(d.start_at + ':00Z') + (+d.hours || 8) * 3600_000).toISOString().slice(0, 16);
        await api('/api/ops/bookings', { method: 'POST', json: { unit_id: d.unit_id, kind: 'maintenance', start_at: d.start_at, end_at: end, note: d.note } }); await finish(`board:${d.start_at.slice(0, 10)}`, `${d.unit_no} booked into the shop.`);
      } else if (r.kind === 'whiteboard') {
        let ok = 0; const rows = [...d.rows];
        for (const [i, row] of rows.entries()) {
          if (!row.on || !row.unit_id || !row.job_id) continue;
          const end = new Date(Date.parse(row.start_at + ':00Z') + (+row.hours || 8) * 3600_000).toISOString().slice(0, 16);
          try { await api('/api/ops/bookings', { method: 'POST', json: { unit_id: row.unit_id, job_id: row.job_id, kind: 'job', start_at: row.start_at, end_at: end, crew: row.crew } }); rows[i] = { ...row, on: false, done: true }; ok++; }
          catch (e: any) { rows[i] = { ...row, err: e.data?.conflicts?.filter((c: any) => c.level === 'block').map((c: any) => c.msg).join(' ') || e.message }; }
        }
        setD({ ...d, rows });
        if (ok && rows.every((x: any) => !x.on)) await finish(`board:${d.date}`, `${ok} booking${ok > 1 ? 's' : ''} added to the board.`, `/board?d=${d.date}`);
        else toast(ok ? `${ok} booked. Fix the rows marked red, or untick them.` : 'Nothing booked. Fix the rows marked red.');
      }
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  useEffect(() => { if (r.kind === 'whiteboard') setD((x: any) => ({ ...x, rows: x.rows.map((row: any) => ({ ...row, on: !!(row.unit_id && row.job_id) })) })); }, []);
  const custSel = <select className="select" value={d.customer_id} onChange={e => { const c = lists.customers.find((x: any) => x.id === e.target.value); setD({ ...d, customer_id: e.target.value, customer: c?.name ?? '' }); }}><option value="">Pick a customer…</option>{lists.customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}{d.customer_id && !lists.customers.some((c: any) => c.id === d.customer_id) && <option value={d.customer_id}>{d.customer}</option>}</select>;
  const unitSel = (v: string, on: (id: string, no: string) => void) => <select className="select" value={v ?? ''} onChange={e => on(e.target.value, lists.units.find((u: any) => u.id === e.target.value)?.unit_no ?? '')}><option value="">—</option>{lists.units.map((u: any) => <option key={u.id} value={u.id}>{u.unit_no} · {u.type_label}</option>)}{v && !lists.units.some((u: any) => u.id === v) && <option value={v}>{d.unit_no}</option>}</select>;
  const F = (label: string, k: string, type = 'text', wide = false) => <div className={`field ${wide ? 'wide' : ''}`}><label>{label}</label><input className="input" type={type} value={d[k] ?? ''} onChange={e => set(k, e.target.value)} /></div>;
  const createLabel = { field_ticket: 'Create field ticket', supplier_invoice: 'File cost', whiteboard: `Book ${d.rows?.filter((x: any) => x.on).length ?? 0} on the board`, work_order: 'Create job', time_off: 'Add time off', maintenance: 'Book shop day', message: '' }[r.kind as string];
  return (
    <div className="sheet review">
      <div className="sheet-h"><div><div className="eyebrow">Read as · {KIND[r.kind] ?? r.kind}</div><h2 style={{ marginTop: 2 }}>{r.summary}</h2></div><button className="x" aria-label="Close" onClick={async () => { await api(`/api/ops/capture/${r.id}/done`, { method: 'POST', json: { discard: true } }); onDone(); }}>×</button></div>
      <div className="sheet-b stack" style={{ gap: 12 }}>
        {r.warnings.length > 0 && <div className="stack" style={{ gap: 6 }}>{r.warnings.map((w: string, i: number) => <div key={i} className={`cf ${/^New site/.test(w) ? 'ok' : 'warn'}`}><i>!</i>{w}</div>)}</div>}
        {r.kind === 'field_ticket' && <>
          <div className="rv-grid"><div className="field"><label>Customer</label>{custSel}</div>{F('Work date', 'work_date', 'date', false)}<div className="field"><label>Truck</label>{unitSel(d.unit_id, (id, no) => setD({ ...d, unit_id: id || null, unit_no: no }))}</div>{F('Job', 'job_number', 'text', false)}
            {F('Start', 'start_at', 'datetime-local', false)}{F('Finish', 'end_at', 'datetime-local', false)}{F('PO', 'po', 'text', false)}{F('Paper ticket #', 'paper_no', 'text', false)}</div>
          <div className="field"><label>Work done</label><textarea className="input" rows={2} value={d.description} onChange={e => set('description', e.target.value)} /></div>
          <div className="rv-lines">{d.lines.map((l: any, i: number) => <div key={i} className="rv-line"><input className="input sm" value={l.label} onChange={e => set('lines', d.lines.map((x: any, j: number) => j === i ? { ...x, label: e.target.value } : x))} /><input className="input sm num" value={l.qty} onChange={e => set('lines', d.lines.map((x: any, j: number) => j === i ? { ...x, qty: e.target.value } : x))} /><span className="tiny mute">{l.uom}</span><input className={`input sm num ${l.rate ? '' : 'chg'}`} value={l.rate} onChange={e => set('lines', d.lines.map((x: any, j: number) => j === i ? { ...x, rate: e.target.value } : x))} /><b className="small">{$((+l.qty || 0) * (+l.rate || 0))}</b><button className="x" onClick={() => set('lines', d.lines.filter((_: any, j: number) => j !== i))}>×</button></div>)}
            <div className="rv-line tot"><span>Total with GST</span><b>{$(d.lines.reduce((s: number, l: any) => s + (+l.qty || 0) * (+l.rate || 0), 0) * 1.05)}</b></div></div>
          <div className="small mute">{d.crew.length ? `Crew: ${d.crew.map((c: any) => c.name).join(', ')}` : 'No crew matched.'}{d.signed_by && ` · Signed on paper by ${d.signed_by}`}{d.booking_id && ' · Matched to the board booking'}</div>
        </>}
        {r.kind === 'supplier_invoice' && <div className="rv-grid">
          {F('Vendor', 'vendor', 'text', false)}{F('Invoice / receipt #', 'ref', 'text', false)}{F('Date', 'cost_date', 'date', false)}<div className="field"><label>Category</label><select className="select" value={d.category} onChange={e => set('category', e.target.value)}>{CATS.map(c => <option key={c}>{c}</option>)}</select></div>
          {F('Subtotal', 'subtotal', 'text', false)}{F('GST', 'gst', 'text', false)}{F('Total', 'total', 'text', false)}<div className="field"><label>Truck</label>{unitSel(d.unit_id, (id, no) => setD({ ...d, unit_id: id || null, unit_no: no }))}</div>
          {F('Job number', 'job_number', 'text', false)}{F('What it was for', 'description', 'text', true)}
        </div>}
        {r.kind === 'work_order' && <>
          <div className="rv-grid"><div className="field"><label>Customer</label>{custSel}</div>{F('Day', 'req_date', 'date', false)}{F('Start', 'req_start', 'time', false)}{F('Hours', 'hours', 'text', false)}
            {F('Job title', 'title', 'text', true)}{F('Site / LSD', 'site', 'text', false)}{F('PO', 'po', 'text', false)}<div className="field"><label>Priority</label><select className="select" value={d.priority} onChange={e => set('priority', e.target.value)}><option value="normal">Normal</option><option value="urgent">Urgent</option></select></div>{F('Contact', 'contact', 'text', false)}</div>
          <div className="field"><label>Scope</label><textarea className="input" rows={2} value={d.scope} onChange={e => set('scope', e.target.value)} /></div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}><span className="small mute">Needs:</span>{d.needs.map((n: any, i: number) => <span key={i} className="pill">{meta?.types.find(t => t.code === n.type)?.label ?? n.type} × {n.qty}</span>)}</div>
        </>}
        {r.kind === 'time_off' && <div className="rv-grid"><div className="field"><label>Person</label><select className="select" value={d.person_id} onChange={e => setD({ ...d, person_id: e.target.value, person: lists.people.find((p: any) => p.id === e.target.value)?.name })}><option value="">Pick…</option>{lists.people.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>{F('First day', 'start_date', 'date', false)}{F('Last day', 'end_date', 'date', false)}{F('Reason', 'reason', 'text', false)}</div>}
        {r.kind === 'maintenance' && <div className="rv-grid"><div className="field"><label>Truck</label>{unitSel(d.unit_id, (id, no) => setD({ ...d, unit_id: id, unit_no: no }))}</div>{F('Start', 'start_at', 'datetime-local', false)}{F('Hours', 'hours', 'text', false)}{F('What for', 'note', 'text', false)}</div>}
        {r.kind === 'whiteboard' && <>
          <div className="small">Board for <b>{dayLabel(d.date)}</b>. Each ticked row becomes a booking, checked against tickets, licences, hours and double-bookings like any booking.</div>
          <table className="log dense"><thead><tr><th /><th>Truck</th><th>Job</th><th>Start</th><th className="n">Hours</th><th>Crew</th></tr></thead><tbody>{d.rows.map((row: any, i: number) => (
            <tr key={i} className={row.err ? 'rv-err' : row.done ? 'rv-done' : ''}><td><input type="checkbox" disabled={row.done || !row.unit_id || !row.job_id} checked={!!row.on} onChange={e => set('rows', d.rows.map((x: any, j: number) => j === i ? { ...x, on: e.target.checked } : x))} /></td>
              <td className="mono">{row.unit_no || '?'}</td><td>{row.job_number ? <b className="mono">{row.job_number}</b> : <span className="faint">no job</span>} <span className="small">{row.customer}</span>{row.note && <div className="tiny mute">{row.note}</div>}{(row.err || row.issues?.length > 0) && <div className="tiny" style={{ color: 'var(--red)' }}>{row.err || row.issues.join(' · ')}</div>}{row.done && <div className="tiny" style={{ color: 'var(--green)' }}>Booked</div>}</td>
              <td className="small">{row.start_at.slice(11)}</td><td className="n">{row.hours}</td><td className="small">{row.crew.map((c: any) => c.name).join(', ') || <span className="faint">—</span>}</td></tr>
          ))}</tbody></table>
        </>}
        {r.kind === 'message' && <div className="stack" style={{ gap: 8 }}><div className="small">This doesn’t look like a ticket, invoice, schedule or work request.</div>{d.reply && <div className="cf ok"><i />Suggested reply: {d.reply}</div>}</div>}
      </div>
      <div className="panel-f" style={{ position: 'static' }}><span className="sp" /><button className="btn ghost" onClick={async () => { await api(`/api/ops/capture/${r.id}/done`, { method: 'POST', json: { discard: true } }); onDone(); }}>Discard</button>{createLabel && <button className="btn" disabled={busy} onClick={create}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Creating</> : createLabel}</button>}</div>
    </div>
  );
}

export function Costs() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { api('/api/ops/capture/costs').then(setD).catch(e => toast(e.message)); }, []);
  if (!d) return <Skeleton rows={8} />;
  const by = (k: string) => { const m = new Map<string, number>(); for (const c of d.costs) m.set(c[k] ?? '—', (m.get(c[k] ?? '—') ?? 0) + c.total); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  return (
    <>
      <div className="head"><div><h1>Supplier costs</h1><p>Fuel, parts, repairs and disposal, filed from scanned invoices and receipts against the truck and job.</p></div><Link to="/capture" className="btn">Scan an invoice</Link></div>
      <div className="grid g3" style={{ marginBottom: 14 }}>
        <div className="sheet stat"><div className="eyebrow">Total filed</div><div className="v">{$(d.costs.reduce((s: number, c: any) => s + c.total, 0))}</div><div className="d">{d.costs.length} invoices and receipts</div></div>
        <div className="sheet stat"><div className="eyebrow">By category</div><div className="d" style={{ marginTop: 6 }}>{by('category').slice(0, 4).map(([k, v]) => `${k} ${$(v)}`).join(' · ') || '—'}</div></div>
        <div className="sheet stat"><div className="eyebrow">By truck</div><div className="d" style={{ marginTop: 6 }}>{by('unit_no').slice(0, 4).map(([k, v]) => `${k} ${$(v)}`).join(' · ') || '—'}</div></div>
      </div>
      <div className="sheet scroll-x">{d.costs.length === 0 ? <div className="empty">Nothing filed yet. Photograph a receipt on Capture.</div> : <table className="log cards"><thead><tr><th>Vendor</th><th>Date</th><th>Category</th><th>Truck · job</th><th className="n">GST</th><th className="n">Total</th></tr></thead><tbody>{d.costs.map((c: any) => <tr key={c.id}><td><b>{c.vendor}</b>{c.ref && <span className="tiny mute"> #{c.ref}</span>}<div className="tiny mute">{c.description}</div></td><td className="small">{c.cost_date}</td><td className="small">{c.category}</td><td className="small mono">{c.unit_no ?? ''}{c.job_number ? ` · ${c.job_number}` : ''}</td><td className="n">{$(c.gst)}</td><td className="n">{$(c.total)}</td></tr>)}</tbody></table>}</div>
    </>
  );
}
