// Import a fleet or crew list from a CSV file, pasted cells, or a Google Sheets link.
// Columns are matched automatically and can be re-mapped; nothing is saved until the preview looks right.
import { useState } from 'react';
import { api } from '../api';
import { Link, toast } from '../ui';
import { useMeta, can, typeLabel } from '../ops';

type Kind = 'units' | 'people';
interface Preview { headers: string[]; map: Record<string, number>; tickets: Record<string, number>; fields: { key: string; label: string; required?: boolean }[]; rows: { line: number; rec: any; errors: string[]; warns: string[]; exists: boolean }[]; newTypes: { code: string; label: string }[]; newYards: { id: string; name: string }[] }

export default function Import() {
  const { meta, reload } = useMeta();
  const [kind, setKind] = useState<Kind>(new URLSearchParams(location.search).get('kind') === 'people' ? 'people' : 'units');
  const [src, setSrc] = useState<'file' | 'sheet' | 'paste'>('file');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [url, setUrl] = useState('');
  const [p, setP] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  const [drag, setDrag] = useState(false);
  if (!meta) return null;
  const body = (extra: any = {}) => ({ kind, ...(src === 'sheet' ? { url } : { csv }), ...extra });

  async function preview(extra: any = {}) {
    setBusy(true); setDone(null);
    try { setP(await api('/api/ops/import/preview', { method: 'POST', json: body(extra) })); } catch (e: any) { toast(e.message); setP(null); } finally { setBusy(false); }
  }
  async function commit() {
    setBusy(true);
    try { const r = await api('/api/ops/import/commit', { method: 'POST', json: body({ map: p!.map, tickets: p!.tickets }) }); setDone(r); setP(null); reload(); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function readFile(f: File) {
    if (f.size > 2_000_000) { toast('That file is over 2 MB.'); return; }
    if (/\.xlsx?$/i.test(f.name)) { toast('Save the spreadsheet as CSV first (File → Save As → CSV), or paste a Google Sheets link.'); return; }
    const text = await f.text(); setCsv(text); setFileName(f.name);
    setBusy(true);
    try { setP(await api('/api/ops/import/preview', { method: 'POST', json: { kind, csv: text } })); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const remap = (field: string, col: number) => { const map = { ...p!.map }; if (col < 0) delete map[field]; else map[field] = col; preview({ map, tickets: p!.tickets }); };
  const retix = (t: string, col: number) => { const tickets = { ...p!.tickets }; if (col < 0) delete tickets[t]; else tickets[t] = col; preview({ map: p!.map, tickets }); };
  const yardName = (id: string | null) => !id ? '—' : (meta.yards.find(y => y.id === id)?.name ?? p?.newYards.find(y => y.id === id)?.name ?? id).replace(/ yard$/, '');
  const good = p?.rows.filter(r => !r.errors.length) ?? [];
  const bad = p?.rows.filter(r => r.errors.length) ?? [];

  if (!can(meta, 'import')) return <div className="empty">Your role can't import. Ask an owner or dispatcher.</div>;
  return (
    <>
      <div className="head"><div><h1>Import</h1></div></div>
      <div className="grid g2" style={{ alignItems: 'start', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }}>
        <div className="sheet">
          <div className="sheet-h"><h2>1 · What and from where</h2></div>
          <div className="sheet-b stack" style={{ gap: 12 }}>
            <div className="seg" style={{ alignSelf: 'flex-start' }}><button className={kind === 'units' ? 'on' : ''} onClick={() => { setKind('units'); setP(null); setDone(null); }}>Fleet list</button><button className={kind === 'people' ? 'on' : ''} onClick={() => { setKind('people'); setP(null); setDone(null); }}>Crew list</button></div>
            <div className="seg" style={{ alignSelf: 'flex-start' }}><button className={src === 'file' ? 'on' : ''} onClick={() => setSrc('file')}>CSV file</button><button className={src === 'sheet' ? 'on' : ''} onClick={() => setSrc('sheet')}>Google Sheets link</button><button className={src === 'paste' ? 'on' : ''} onClick={() => setSrc('paste')}>Paste cells</button></div>
            {src === 'file' && (
              <label className={`drop ${drag ? 'on' : ''}`} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) readFile(f); }}>
                <input type="file" accept=".csv,text/csv,.tsv,.txt" hidden onChange={e => e.target.files?.[0] && readFile(e.target.files[0])} />
                <b style={{ color: 'var(--ink)' }}>{fileName || 'Drop a CSV here, or tap to choose'}</b>
                <div className="tiny" style={{ marginTop: 4 }}>In Excel: File → Save As → CSV (UTF-8)</div>
              </label>
            )}
            {src === 'sheet' && <>
              <input className="input" placeholder="https://docs.google.com/spreadsheets/d/…" value={url} onChange={e => setUrl(e.target.value)} />
              <div className="tiny mute">The sheet must be viewable by link (Share → Anyone with the link → Viewer). The tab in the link is the one imported. When Google Workspace is connected (phase 6) this works on private sheets too.</div>
              <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={!url || busy} onClick={() => preview()}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Reading</> : 'Read the sheet'}</button>
            </>}
            {src === 'paste' && <>
              <textarea className="input mono" style={{ minHeight: 150, fontSize: 12 }} placeholder={'Copy the cells from Excel or Sheets (including the header row) and paste here'} value={csv} onChange={e => setCsv(e.target.value)} />
              <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={csv.trim().length < 5 || busy} onClick={() => preview()}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Reading</> : 'Preview'}</button>
            </>}
            <div className="tiny mute">No list handy? Start from a template: <a href={`/api/ops/import/template/${kind}`}><b>{kind === 'units' ? 'fleet' : 'crew'}-template.csv</b></a></div>
          </div>
        </div>
        <div className="sheet">
          <div className="sheet-h"><h2>What gets read</h2></div>
          <div className="sheet-b small stack" style={{ gap: 6 }}>
            {kind === 'units' ? <>
              <div><b>Needed:</b> unit number and type (e.g. "Vac truck", "Hydro-vac", "Picker"). Types are matched to {meta.types.map(t => t.label).slice(0, 5).join(', ')}…; unknown types are created for you to set up.</div>
              <div><b>Also read:</b> make, model, year, VIN, plate, yard, status, registration and CVIP expiry, odometer, engine hours, next service, capacity, notes.</div>
              <div className="mute">Dates can be 2027-03-31, 03/31/2027 or Excel date numbers. A unit marked "shop" or "down" comes in as in the shop.</div>
            </> : <>
              <div><b>Needed:</b> name (or first + last).</div>
              <div><b>Also read:</b> position, yard, phone, email, licence class ("3", "Class 1", "3Q"), air brake, licence expiry.</div>
              <div><b>Tickets:</b> any column named after a ticket (H2S, First Aid, TDG, WHMIS, Ground Disturbance, Confined Space, Fall Protection…) is read as that ticket's expiry date, or "Y" if it has none. A single "Tickets" column with a list works too.</div>
            </>}
          </div>
        </div>
      </div>

      {done && <div className="ok" style={{ marginTop: 14 }}>
        Imported: <b>{done.created}</b> new, <b>{done.updated}</b> updated{done.skipped ? `, ${done.skipped} rows skipped for errors` : ''}.
        {done.newTypes?.length > 0 && <> New unit types: {done.newTypes.map((t: any) => t.label).join(', ')}. Set their licence class and tickets in Settings.</>}
        {done.newYards?.length > 0 && <> New yards: {done.newYards.map((y: any) => y.name).join(', ')}.</>}
        {' '}<Link to={kind === 'units' ? '/fleet' : '/people'}><b>Open {kind === 'units' ? 'the fleet' : 'people'}</b></Link>
        {meta.sample && <div className="tiny" style={{ marginTop: 6 }}>Sample data is still loaded alongside. An owner can remove it in Settings.</div>}
      </div>}

      {p && <>
        <div className="sheet" style={{ marginTop: 14 }}>
          <div className="sheet-h"><h2>2 · Check the columns</h2><span className="tiny mute">{p.headers.length} columns found</span></div>
          <div className="sheet-b" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
            {p.fields.map(f => (
              <div key={f.key} className="field"><label>{f.label}{f.required ? ' *' : ''}</label>
                <select className="select"  value={p.map[f.key] ?? -1} onChange={e => remap(f.key, Number(e.target.value))}>
                  <option value={-1}>— not in this file —</option>{p.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select></div>
            ))}
            {kind === 'people' && Object.entries(p.tickets).map(([t, col]) => (
              <div key={t} className="field"><label>Ticket: {t}</label>
                <select className="select"  value={col} onChange={e => retix(t, Number(e.target.value))}><option value={-1}>— ignore —</option>{p.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}</select></div>
            ))}
          </div>
        </div>
        <div className="sheet" style={{ marginTop: 14 }}>
          <div className="sheet-h"><h2>3 · Preview</h2><span className="small"><b>{good.length}</b> ready{bad.length ? <> · <span style={{ color: 'var(--red)' }}>{bad.length} with errors (skipped)</span></> : ''} · {p.rows.filter(r => r.exists).length} already exist (will update)</span></div>
          {(p.newTypes.length > 0 || p.newYards.length > 0) && <div className="sheet-b"><div className="note">{p.newTypes.length > 0 && <>New unit types will be created: <b>{p.newTypes.map(t => t.label).join(', ')}</b>. </>}{p.newYards.length > 0 && <>New yards: <b>{p.newYards.map(y => y.name).join(', ')}</b>.</>}</div></div>}
          <div className="scroll-x" style={{ maxHeight: 460, overflowY: 'auto' }}>
            <table className="log">
              <thead><tr><th>Row</th>{kind === 'units' ? <><th>Unit</th><th>Type</th><th>Make / model</th><th>Yard</th><th>Status</th><th>CVIP</th></> : <><th>Name</th><th>Position</th><th>Yard</th><th>Licence</th><th>Tickets</th></>}<th>Notes</th></tr></thead>
              <tbody>{p.rows.map(r => (
                <tr key={r.line}>
                  <td className={`small mute ${r.errors.length ? 'err-row' : ''}`}>{r.line}</td>
                  {kind === 'units' ? <>
                    <td className="mono"><b>{r.rec.unit_no || '—'}</b>{r.exists && <span className="pill blue" style={{ marginLeft: 6 }}>update</span>}</td><td className="small">{r.rec.type ? typeLabel(meta.types, r.rec.type) : '—'}</td>
                    <td className="small">{[r.rec.make, r.rec.model, r.rec.year].filter(Boolean).join(' ')}</td><td className="small">{yardName(r.rec.yard_id)}</td><td className="small">{r.rec.status.replace(/_/g, ' ')}</td><td className="small">{r.rec.cvip_expiry ?? '—'}</td>
                  </> : <>
                    <td><b>{r.rec.name || '—'}</b>{r.exists && <span className="pill blue" style={{ marginLeft: 6 }}>update</span>}</td><td className="small">{r.rec.position}</td><td className="small">{yardName(r.rec.yard_id)}</td>
                    <td className="small">{r.rec.licence_class ? `Class ${r.rec.licence_class}${r.rec.air_brake ? 'Q' : ''}` : '—'}</td><td className="small">{r.rec.certs.map((c: any) => `${c.name}${c.expires ? ` (${c.expires})` : ''}`).join(', ') || '—'}</td>
                  </>}
                  <td className="small">{r.errors.map((e, i) => <div key={i} style={{ color: 'var(--red)' }}>{e}</div>)}{r.warns.map((w, i) => <div key={i} style={{ color: '#8a5a0f' }}>{w}</div>)}</td>
                </tr>))}</tbody>
            </table>
          </div>
          <div className="sheet-b row" style={{ borderTop: '1px solid var(--rule)' }}><span className="sp" /><button className="btn ghost" onClick={() => setP(null)}>Start over</button><button className="btn" onClick={commit} disabled={busy || !good.length}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Importing</> : `Import ${good.length} ${kind === 'units' ? 'units' : 'people'}`}</button></div>
        </div>
      </>}
    </>
  );
}
