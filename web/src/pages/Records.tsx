// Company records: find any saved document, photo of paperwork or email by what it says, and save new ones.
// Search and visibility are enforced on the server by role (worker/src/ops/records.ts).
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { toast } from '../ui';
import { useMeta, can } from '../ops';

const KIND: Record<string, string> = { document: 'Document', photo: 'Photo', rate_sheet: 'Rate sheet', msa: 'MSA', permit: 'Permit', certificate: 'Certificate', note: 'Note', email: 'Email' };

export default function Records() {
  const { meta } = useMeta();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const timer = useRef<any>(null);
  const search = (text: string) => api(`/api/ops/records?q=${encodeURIComponent(text)}`).then(d => setRows(d.results)).catch(e => toast(e.message));
  useEffect(() => { search(''); }, []);
  useEffect(() => { clearTimeout(timer.current); timer.current = setTimeout(() => search(q), 250); }, [q]);
  async function show(r: any) {
    if (r.kind === 'email') { location.href = '/inbox'; return; }
    try { setOpen(await api(`/api/ops/records/${r.id}`)); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div><h1 style={{ margin: 0 }}>Records</h1><p className="mute small" style={{ margin: '4px 0 0' }}>Rate sheets, agreements, permits, certificates, photos of paperwork and email, found by what they say.</p></div>
        <span className="sp" />
        {can(meta, 'jobs.write') && <button className="btn" onClick={() => setAdding(true)}>Save a record</button>}
      </div>
      <input className="input" type="search" placeholder="Search: standby rate Fireweed, CVIP HV-203, road permit…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search records" />
      <div className="sheet">
        {rows === null ? <p className="mute small" style={{ padding: 16 }}>Loading…</p> : rows.length === 0 ? <p className="mute small" style={{ padding: 16 }}>Nothing matches. Try fewer words.</p> :
          <ul className="rec-list">{rows.map(r => (
            <li key={r.id}><button type="button" onClick={() => show(r)}>
              <span className="rec-k">{KIND[r.kind] ?? r.kind}</span>
              <b>{r.title}</b>
              {r.snippet && <span className="rec-s">{r.snippet}</span>}
              <span className="tiny mute">{String(r.created_at).slice(0, 10)}{r.created_by ? ` · ${r.created_by}` : ''}</span>
            </button></li>))}</ul>}
      </div>
      {open && <div className="modal" onClick={() => setOpen(null)}><div className="panel" onClick={e => e.stopPropagation()}>
        <div className="panel-h"><div><div className="tiny mute">{KIND[open.kind] ?? open.kind} · {String(open.created_at).slice(0, 10)} · {open.created_by}</div><h2 style={{ margin: '4px 0 0' }}>{open.title}</h2></div><button className="btn ghost sm" onClick={() => setOpen(null)}>Close</button></div>
        <div className="panel-b">{open.file_id && <img src={`/api/ops/field/files/${open.file_id}`} alt="" style={{ maxWidth: '100%', borderRadius: 10, marginBottom: 12 }} />}<p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{open.body || 'No text on file.'}</p></div>
      </div></div>}
      {adding && <AddRecord onDone={() => { setAdding(false); search(q); }} />}
    </div>
  );
}

function AddRecord({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ title: '', kind: 'document', body: '', image: '', field: true });
  const [busy, setBusy] = useState(false);
  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1800 / Math.max(img.width, img.height)); const cv = document.createElement('canvas'); cv.width = img.width * k; cv.height = img.height * k; cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height); setF(x => ({ ...x, image: cv.toDataURL('image/jpeg', 0.85), title: x.title || file.name.replace(/\.[^.]+$/, '') })); URL.revokeObjectURL(url); };
    img.src = url;
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      await api('/api/ops/records', { method: 'POST', json: { title: f.title, kind: f.kind, body: f.body, image: f.image || undefined, roles: f.field ? ['owner', 'dispatcher', 'office', 'field'] : ['owner', 'dispatcher', 'office'] } });
      toast(f.image && !f.body ? 'Saved. The AI read the photo into text.' : 'Saved.'); onDone();
    } catch (err: any) { toast(err.message); setBusy(false); }
  }
  return (
    <div className="modal" onClick={onDone}><form className="panel" onClick={e => e.stopPropagation()} onSubmit={save}>
      <div className="panel-h"><h2 style={{ margin: 0 }}>Save a record</h2></div>
      <div className="panel-b stack" style={{ gap: 12 }}>
        <div className="field"><label htmlFor="rt">Title</label><input id="rt" className="input" required value={f.title} onChange={e => setF({ ...f, title: e.target.value })} placeholder="Fireweed rate sheet 2026" /></div>
        <div className="field"><label htmlFor="rk">What is it?</label><select id="rk" className="input" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND).filter(([k]) => k !== 'email').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="field"><label htmlFor="rp">Photo of it (optional)</label><input id="rp" type="file" accept="image/*" capture="environment" onChange={pick} />{f.image && <img src={f.image} alt="" style={{ maxWidth: 180, borderRadius: 8, marginTop: 8 }} />}</div>
        <div className="field"><label htmlFor="rb">Text (optional: leave empty and the AI reads the photo)</label><textarea id="rb" className="input" rows={4} value={f.body} onChange={e => setF({ ...f, body: e.target.value })} /></div>
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.field} onChange={e => setF({ ...f, field: e.target.checked })} />Crews can see it too</label>
      </div>
      <div className="panel-f"><button type="button" className="btn ghost" onClick={onDone}>Cancel</button><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
    </form></div>
  );
}
