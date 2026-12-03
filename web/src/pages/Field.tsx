// Field signals screens: the phone clock on My day, a job's full story with a cited summary, the day report,
// labelled equipment and stock, the tag page a QR/NFC label opens, and printable labels.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { Link, toast, Skeleton, useRoute } from '../ui';
import { useMeta, can } from '../ops';
import { qrSvg } from '../qr';

/** Popups render on <body>, so they centre on the screen however long the page is. */
function Pop({ onClose, wide, children }: { onClose: () => void; wide?: boolean; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  return createPortal(<div className="modal-back" onClick={onClose}><div className="modal" style={wide ? { maxWidth: 720 } : undefined} onClick={e => e.stopPropagation()}>{children}</div></div>, document.body);
}
const photoUrl = (fileId: string) => `/api/ops/field/files/${fileId}`;
const hhmm = (local: string) => local?.slice(11, 16) ?? '';
const dayOf = (local: string) => local?.slice(0, 10) ?? '';
function where(timeout = 6000): Promise<{ lat?: number; lon?: number; accuracy?: number }> {
  return new Promise(res => {
    if (!navigator.geolocation) return res({});
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }), () => res({}), { timeout, maximumAge: 60_000, enableHighAccuracy: true });
  });
}
export function shrinkPhoto(file: File, max = 1600, q = 0.72): Promise<string> {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', q)); };
    img.onerror = () => rej(new Error('Couldn’t read that photo.')); img.src = url;
  });
}
/** A camera button that sends photos to a job (or lets the server match them to the booking happening now). */
export function PhotoButton({ jobId, onDone, label = 'Add photo', className = 'btn ghost sm' }: { jobId?: string; onDone?: () => void; label?: string; className?: string }) {
  const ref = useRef<HTMLInputElement>(null); const [busy, setBusy] = useState(false);
  async function pick(files: FileList | null) {
    if (!files?.length) return; setBusy(true);
    try {
      const pos = await where(4000); let n = 0; let matched = '';
      for (const f of [...files].slice(0, 8)) {
        const data = await shrinkPhoto(f);
        const r = await api('/api/ops/field/photos', { method: 'POST', json: { data, job_id: jobId, taken_at: f.lastModified ? new Date(f.lastModified).toISOString() : undefined, ...pos } }); n++; matched = r.matched;
      }
      toast(`${n} photo${n === 1 ? '' : 's'} added${!jobId ? matched === 'none' ? '. Not matched to a job; pick one from the photo later.' : ' to the job you’re booked on.' : '.'}`); onDone?.();
    } catch (e: any) { toast(e.message); } finally { setBusy(false); if (ref.current) ref.current.value = ''; }
  }
  return <><button className={className} disabled={busy} onClick={() => ref.current?.click()}>{busy ? <><span className="spinner" style={{ marginRight: 6 }} />Sending</> : label}</button><input ref={ref} type="file" accept="image/*" capture="environment" multiple hidden onChange={e => pick(e.target.files)} /></>;
}

// ---------------- clock ----------------
const NEXT: Record<string, { action: string; label: string }[]> = {
  off: [{ action: 'start', label: 'Start day' }], on_shift: [{ action: 'arrived', label: 'Arrived on site' }, { action: 'end', label: 'End day' }],
  on_site: [{ action: 'leaving', label: 'Leaving site' }], between: [{ action: 'arrived', label: 'Arrived on site' }, { action: 'end', label: 'End day' }], done: [],
};
export function ClockCard() {
  const [d, setD] = useState<any>(null); const [busy, setBusy] = useState(''); const [policy, setPolicy] = useState<null | string>(null);
  const load = () => api('/api/ops/field/clock').then(setD).catch(() => setD({ error: true }));
  useEffect(() => { load(); }, []);
  if (!d || d.error) return null;
  if (!d.linked) return <div className="sheet clock"><div className="sheet-b small mute">Your sign-in isn’t linked to an employee record, so the phone clock is off. The office links it under People.</div></div>;
  async function tap(action: string, withGps = true) {
    if (withGps && !d.acked) { setPolicy(action); return; }
    setBusy(action);
    try {
      const pos = withGps ? await where() : {};
      const r = await api('/api/ops/field/clock', { method: 'POST', json: { action, ...pos } });
      toast(r.warn || (pos as any).lat == null && withGps ? r.warn || 'Saved without location (the phone didn’t share it).' : `${NEXT_LABEL[action]} at ${new Date().toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' })}.${r.redrafted ? ' Your timesheet draft is updated.' : ''}`);
      load();
    } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  async function agree() { const a = policy!; await api('/api/ops/field/policy/ack', { method: 'POST' }); setPolicy(null); d.acked = true; tap(a); }
  // On a journey, the journey card handles arriving and leaving; the clock only starts and ends the day.
  const actions = !d.journey ? NEXT[d.state] ?? [] : d.state === 'off' ? NEXT.off : d.state === 'done' ? [] : [{ action: 'end', label: 'End day' }];
  return (
    <div className="sheet clock">
      <div className="sheet-h"><h2>Clock</h2><span className="tiny mute">{d.state === 'off' ? 'Not started' : d.state === 'done' ? 'Day ended' : d.state === 'on_site' ? 'On site' : 'On shift'}{d.photos ? ` · ${d.photos} photo${d.photos === 1 ? '' : 's'} today` : ''}</span></div>
      <div className="sheet-b">
        {d.taps.length > 0 && <ol className="clock-taps">{d.taps.map((x: any) => <li key={x.id}><b>{x.local}</b> {x.label}{x.distance_m != null && x.distance_m > 1500 && <span className="pill amber" style={{ marginLeft: 6 }}>{(x.distance_m / 1000).toFixed(1)} km from site</span>}</li>)}</ol>}
        <div className="row wrap" style={{ gap: 8, marginTop: d.taps.length ? 10 : 0 }}>
          {actions.map((a, i) => <button key={a.action} className={`btn ${i ? 'ghost' : ''}`} disabled={!!busy} onClick={() => tap(a.action)}>{busy === a.action ? <span className="spinner light" /> : a.label}</button>)}
          <PhotoButton onDone={load} />
          {actions.length > 0 && <button className="btn ghost sm" disabled={!!busy} onClick={() => tap(actions[0].action, false)} title="Save the time without taking a location">Without location</button>}
        </div>
        <p className="tiny mute" style={{ margin: '10px 0 0' }}>Location is taken only when you tap, never in the background. Your taps draft your timesheet; you still check it before it goes in.</p>
      </div>
      {policy && <Pop onClose={() => setPolicy(null)}>
        <div className="panel-h" style={{ padding: '14px 18px', borderBottom: '1px solid var(--rule-2)' }}><b>Before the first tap</b></div>
        <div className="panel-b" style={{ whiteSpace: 'pre-wrap', fontSize: 14, lineHeight: 1.5, overflow: 'auto' }}>{d.policy}</div>
        <div className="row" style={{ padding: '12px 18px', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--rule-2)' }}>
          <button className="btn ghost" onClick={() => { const a = policy; setPolicy(null); tap(a!, false); }}>Save time only</button>
          <button className="btn" onClick={agree}>I’ve read it, use my location</button>
        </div>
      </Pop>}
    </div>
  );
}
const NEXT_LABEL: Record<string, string> = { start: 'Day started', arrived: 'Arrived', leaving: 'Left site', end: 'Day ended' };

// ---------------- job story ----------------
const CATS: [string, string][] = [['', 'Everything'], ['people', 'People'], ['field', 'Field'], ['safety', 'Safety'], ['money', 'Money'], ['work', 'Work']];
export function JobStory({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null); const [cat, setCat] = useState(''); const [busy, setBusy] = useState(''); const [note, setNote] = useState(''); const [open, setOpen] = useState<string | null>(null); const [hi, setHi] = useState('');
  const load = () => api(`/api/ops/field/jobs/${id}/story`).then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, [id]);
  if (!d) return <div className="sheet"><Skeleton rows={5} /></div>;
  const num = new Map<string, number>(d.entries.map((e: any, i: number) => [e.id, i + 1]));
  async function sumUp() { setBusy('sum'); try { await api(`/api/ops/field/jobs/${d.job.id}/summary`, { method: 'POST' }); await load(); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  async function addNote() { if (!note.trim()) return; setBusy('note'); try { await api('/api/ops/notes', { method: 'POST', json: { entity: 'job', id: d.job.id, text: note } }); setNote(''); await load(); onChanged?.(); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  async function draft(date: string) { setBusy('rep'); try { const r = await api(`/api/ops/field/jobs/${d.job.id}/report`, { method: 'POST', json: { date } }); await load(); setOpen(r.id); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  function jump(eid: string) { setCat(''); setHi(eid); setTimeout(() => document.getElementById(`st-${eid}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30); setTimeout(() => setHi(''), 2400); }
  const shown = cat ? d.entries.filter((e: any) => e.cat === cat) : d.entries;
  const days = [...new Set<string>(d.entries.filter((e: any) => e.cat === 'field').map((e: any) => dayOf(e.local)))].sort().reverse();
  const today = meta?.today ?? '';
  const photoDays = new Set(d.entries.filter((e: any) => e.kind === 'photo').map((e: any) => dayOf(e.local)));
  return (
    <>
      <div className="sheet">
        <div className="sheet-h"><h2>Where it stands</h2><button className="btn ghost sm" onClick={sumUp} disabled={!!busy || !d.entries.length}>{busy === 'sum' ? <><span className="spinner" style={{ marginRight: 6 }} />Reading</> : d.summary ? 'Refresh' : 'Sum it up'}</button></div>
        {d.summary ? <div className="sheet-b">
          <ul className="sumlines">{d.summary.lines.map((l: any, i: number) => <li key={i}>{l.text} {l.cites.map((c: string) => num.has(c) && <button key={c} className="cite" onClick={() => jump(c)} title="Show the entry">{num.get(c)}</button>)}</li>)}</ul>
          <div className="tiny mute">Written by AI from the entries below{d.summary.stale ? ' · new entries since, refresh to include them' : ''}. Each number links to the entry it came from.</div>
        </div> : <div className="sheet-b small mute">{d.entries.length ? 'Have the AI read everything on this job and say where it stands, with each line linked to its entry.' : 'Nothing recorded yet.'}</div>}
      </div>

      <div className="sheet">
        <div className="sheet-h"><h2>Day reports</h2><div className="row" style={{ gap: 6 }}><PhotoButton jobId={d.job.id} onDone={load} label="Add photos" />{can(meta, 'tickets.write') && <button className="btn sm" disabled={!!busy} onClick={() => draft(photoDays.has(today) || !days.length ? today : days[0])}>{busy === 'rep' ? <><span className="spinner light" style={{ marginRight: 6 }} />Drafting</> : `Draft ${photoDays.has(today) || !days.length ? 'today’s' : days[0]} report`}</button>}</div></div>
        {d.reports.length === 0 ? <div className="sheet-b small mute">The AI writes the customer’s day report from the crew’s photos and the day’s records. A person checks it, and the office shares it to the customer’s portal.</div> : (
          <table className="log"><tbody>{d.reports.map((r: any) => <tr key={r.id} onClick={() => setOpen(r.id)} style={{ cursor: 'pointer' }}><td className="mono small" style={{ width: 104, whiteSpace: 'nowrap' }}>{r.work_date}</td><td>{r.title}</td><td style={{ width: 130 }}><span className={`pill ${r.status === 'shared' ? 'green' : r.status === 'approved' ? '' : 'amber'}`}>{r.status === 'draft' ? 'Draft, check it' : r.status === 'approved' ? 'Checked' : 'With customer'}</span></td></tr>)}</tbody></table>
        )}
      </div>

      <div className="sheet">
        <div className="sheet-h"><h2>The job’s story</h2><span className="tiny mute">{d.entries.length} entries</span></div>
        <div className="tl-add"><input className="input" placeholder="Add a note…" value={note} onChange={e => setNote(e.target.value)} onKeyDown={e => e.key === 'Enter' && addNote()} /><button className="btn sm" onClick={addNote} disabled={!!busy || !note.trim()}>Add</button></div>
        <div className="filters" style={{ padding: '10px 16px 0', marginBottom: 0 }}>{CATS.filter(([k]) => !k || d.entries.some((e: any) => e.cat === k)).map(([k, l]) => <button key={k} className={`fchip ${cat === k ? 'on' : ''}`} onClick={() => setCat(k)}>{l} {k ? d.entries.filter((e: any) => e.cat === k).length : d.entries.length}</button>)}</div>
        {shown.length === 0 ? <div className="empty small">Nothing here yet.</div> : (
          <ol className="story">
            {shown.map((e: any, i: number) => {
              const newDay = i === 0 || dayOf(shown[i - 1].local) !== dayOf(e.local);
              return (
                <li key={e.id} id={`st-${e.id}`} className={`st ${e.cat} ${hi === e.id ? 'hi' : ''}`}>
                  {newDay && <div className="st-day">{new Date(dayOf(e.local) + 'T12:00').toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric' })}</div>}
                  <div className="st-row">
                    <span className="st-n">{num.get(e.id)}</span>
                    <span className="st-t">{hhmm(e.local)}</span>
                    <div className="st-b">
                      <div className="st-title">{e.href ? <Link to={e.href}>{e.title}</Link> : e.title}</div>
                      {e.body && <div className="st-body">{e.body}</div>}
                      {e.file_id && <a href={photoUrl(e.file_id)} target="_blank" rel="noreferrer"><img className="st-photo" src={photoUrl(e.file_id)} alt={e.body || 'Job photo'} loading="lazy" /></a>}
                      {e.actor && e.kind !== 'clock' && e.kind !== 'scan' && <div className="tiny mute">{e.actor}</div>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {open && <ReportModal id={open} onClose={() => setOpen(null)} onChanged={load} />}
    </>
  );
}

// ---------------- day report ----------------
function ReportModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { meta } = useMeta();
  const [r, setR] = useState<any>(null); const [edit, setEdit] = useState<any>(null); const [busy, setBusy] = useState('');
  const load = () => api(`/api/ops/field/reports/${id}`).then(setR).catch(e => toast(e.message));
  useEffect(() => { load(); }, [id]);
  async function act(path: string, json?: any, msg?: string) { setBusy(path); try { await api(`/api/ops/field/reports/${id}${path}`, { method: json ? 'PATCH' : 'POST', json }); if (msg) toast(msg); setEdit(null); await load(); onChanged(); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  const photo = (pid: string) => r.photos.find((p: any) => p.id === pid);
  return (
    <Pop wide onClose={onClose}>
      {!r ? <Skeleton rows={6} /> : <>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--rule-2)' }}>
          <div className="tiny mute">{r.number} · {r.customer} · {r.work_date}</div>
          {edit ? <input className="input" value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })} /> : <b style={{ fontSize: 17 }}>{r.title}</b>}
        </div>
        <div className="panel-b" style={{ overflow: 'auto' }}>
          {r.flags.length > 0 && r.status === 'draft' && <div className="flagbox"><b>Check before it goes out</b><ul>{r.flags.map((f: string, i: number) => <li key={i}>{f}</li>)}</ul></div>}
          {(edit ? edit.sections : r.sections).map((s: any, i: number) => (
            <div key={i} className="rep-sec">
              {edit ? <textarea className="input" rows={3} value={s.text} onChange={e => { const x = [...edit.sections]; x[i] = { ...x[i], text: e.target.value }; setEdit({ ...edit, sections: x }); }} /> : <p>{s.text}</p>}
              {s.photos?.length > 0 && <div className="rep-photos">{s.photos.map((pid: string) => photo(pid) && <figure key={pid}><img src={photoUrl(photo(pid).file_id)} alt={photo(pid).caption || 'Job photo'} /><figcaption>{photo(pid).local}{photo(pid).caption ? ` · ${photo(pid).caption}` : ''}</figcaption></figure>)}</div>}
            </div>
          ))}
          <div className="tiny mute" style={{ marginTop: 10 }}>Drafted by AI from {r.photos.length} photo{r.photos.length === 1 ? '' : 's'} and the day’s records by {r.created_by}.{r.approved_by ? ` Checked by ${r.approved_by}.` : ''}{r.shared_by ? ` Shared by ${r.shared_by}.` : ''}</div>
        </div>
        <div className="row wrap" style={{ padding: '12px 18px', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--rule-2)' }}>
          <button className="btn ghost" onClick={onClose}>Close</button>
          {r.status !== 'shared' && can(meta, 'tickets.write') && (edit ? <button className="btn" disabled={!!busy} onClick={() => act('', { title: edit.title, sections: edit.sections }, 'Saved.')}>Save changes</button> : <button className="btn ghost" onClick={() => setEdit({ title: r.title, sections: r.sections })}>Edit</button>)}
          {!edit && r.status === 'draft' && can(meta, 'tickets.write') && <button className="btn" disabled={!!busy} onClick={() => act('/approve', undefined, 'Checked. The office can share it now.')}>It’s right</button>}
          {!edit && r.status === 'approved' && can(meta, 'jobs.write') && <button className="btn" disabled={!!busy} onClick={() => confirm(`Share this report with ${r.customer}? It appears in their portal.`) && act('/share', undefined, `Shared with ${r.customer}.`)}>Share with {r.customer}</button>}
        </div>
      </>}
    </Pop>
  );
}

// ---------------- equipment and stock ----------------
const KIND_LABEL: Record<string, string> = { unit: 'Truck', trailer: 'Trailer', tool: 'Tool', bin: 'Bin', lockbox: 'Lockbox', location: 'Place' };
export default function Stock() {
  const { meta } = useMeta();
  const tab0 = new URLSearchParams(location.search).get('tab') || 'equipment';
  const [tab, setTab] = useState(tab0); const [a, setA] = useState<any>(null); const [s, setS] = useState<any>(null); const [move, setMove] = useState<any>(null); const [adding, setAdding] = useState<string>('');
  const load = () => { api('/api/ops/field/assets').then(setA); api('/api/ops/field/items').then(setS); };
  useEffect(() => { load(); }, []);
  useEffect(() => { history.replaceState(null, '', `/stock${tab === 'equipment' ? '' : `?tab=${tab}`}`); }, [tab]);
  if (!meta) return null;
  const write = can(meta, 'fleet.write');
  async function labelFleet() { try { const r = await api('/api/ops/field/assets/label-fleet', { method: 'POST' }); toast(r.added ? `${r.added} truck labels added.` : 'Every truck already has a label.'); load(); } catch (e: any) { toast(e.message); } }
  const out = a?.assets.filter((x: any) => x.status === 'out' && x.kind !== 'unit') ?? [], probs = a?.assets.filter((x: any) => x.status === 'problem') ?? [], low = s?.items.filter((i: any) => i.low) ?? [];
  return (
    <>
      <div className="bhead"><h1>Equipment and stock</h1><span className="sp" />
        <div className="seg noprint" style={{ overflowX: 'auto', maxWidth: '100%' }}>{[['equipment', 'Equipment'], ['stock', 'Parts and supplies'], ['labels', 'Labels'], ['next', 'Coming next']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      </div>
      <p className="mute small noprint" style={{ marginTop: -4 }}>Every truck, tool, bin and lockbox gets a QR label (with an NFC tag for the phone app later). Scanning it with the phone camera opens its page here: take it for a job, return it, report a problem, or use parts on a job.</p>
      {!a || !s ? <Skeleton rows={8} /> : tab === 'equipment' ? (
        <>
          <div className="grid g3" style={{ marginBottom: 14 }}>
            <div className="sheet stat"><div className="tiny mute">Out on jobs</div><b>{out.length}</b></div>
            <div className="sheet stat"><div className="tiny mute">Reported broken</div><b className={probs.length ? 'red' : ''}>{probs.length}</b></div>
            <div className="sheet stat"><div className="tiny mute">Parts at or under minimum</div><b className={low.length ? 'amber' : ''}>{low.length}</b></div>
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Labelled equipment</h2>{write && <div className="row" style={{ gap: 6 }}><button className="btn ghost sm" onClick={labelFleet}>Label every truck</button><button className="btn sm" onClick={() => setAdding('asset')}>Add equipment</button></div>}</div>
            <table className="log"><thead><tr><th>Name</th><th>Kind</th><th>Status</th><th>With</th><th className="hide-sm">Label</th></tr></thead><tbody>{a.assets.filter((x: any) => x.kind !== 'location' && x.kind !== 'bin').map((x: any) => (
              <tr key={x.id}><td><Link to={`/t/${x.code}`}><b>{x.name}</b></Link>{x.notes && x.status === 'problem' && <div className="tiny" style={{ color: 'var(--red)' }}>{x.notes}</div>}</td><td className="small">{KIND_LABEL[x.kind]}</td>
                <td><span className={`pill ${x.status === 'out' ? 'amber' : x.status === 'problem' ? 'red' : 'green'}`}>{x.status === 'out' ? 'Out' : x.status === 'problem' ? 'Broken' : 'In'}</span></td>
                <td className="small">{x.status === 'out' ? <>{x.holder ?? 'Someone'}{x.job_number && <> · <Link to={`/jobs/${x.job_id}`}>{x.job_number}</Link></>}</> : <span className="mute">{x.home ?? ''}</span>}</td>
                <td className="mono small hide-sm">{x.code}</td></tr>))}</tbody></table>
          </div>
        </>
      ) : tab === 'stock' ? (
        <div className="sheet">
          <div className="sheet-h"><h2>Parts and supplies</h2>{s.canEdit && <button className="btn sm" onClick={() => setAdding('item')}>Add item</button>}</div>
          <table className="log"><thead><tr><th>Item</th><th className="n">On hand</th><th className="hide-sm">Where</th><th className="n hide-sm">Min</th><th /></tr></thead><tbody>{s.items.map((i: any) => (
            <tr key={i.id}><td><b>{i.name}</b><div className="tiny mute">{i.sku}{i.supplier ? ` · ${i.supplier}` : ''}</div></td>
              <td className="n"><b>{i.total}</b> <span className="tiny mute">{i.uom}</span>{i.low && <div><span className="pill amber">Reorder {i.reorder_qty}</span></div>}</td>
              <td className="small hide-sm">{i.stock.map((x: any) => `${x.place} ${x.qty}`).join(' · ')}</td><td className="n small hide-sm">{i.min_qty || ''}</td>
              <td style={{ width: 90 }}><button className="btn ghost sm" onClick={() => setMove({ item: i, kind: 'use' })}>Move</button></td></tr>))}</tbody></table>
          <div className="sheet-h" style={{ borderTop: '1px solid var(--rule-2)' }}><h2 style={{ fontSize: 14 }}>Recent movements</h2></div>
          <table className="log"><tbody>{s.moves.slice(0, 15).map((m: any) => <tr key={m.id}><td className="small mute" style={{ width: 110 }}>{m.local.slice(5, 16).replace('T', ' ')}</td><td className="small">{m.kind === 'use' ? `${m.qty} used on ${m.job_number ?? 'a job'}` : m.kind === 'count' ? `Counted at ${m.to ?? m.from} (${m.qty >= 0 ? '+' : ''}${m.qty})` : m.kind === 'receive' ? `${m.qty} received to ${m.to}` : `${m.qty} moved ${m.from} → ${m.to}`} · {m.item}</td><td className="small mute">{m.actor}</td></tr>)}</tbody></table>
        </div>
      ) : tab === 'next' ? <ComingNext /> : <Labels assets={a.assets} />}
      {move && <MoveModal item={move.item} kind={move.kind} places={s.places} canEdit={s.canEdit} onClose={() => setMove(null)} onDone={() => { setMove(null); load(); }} />}
      {adding && <AddModal what={adding} places={s?.places ?? []} onClose={() => setAdding('')} onDone={() => { setAdding(''); load(); }} />}
    </>
  );
}
/** Pieces Service Road builds to order. Shown so the demo is honest about what's next; nothing here is live yet. */
const UPCOMING = [
  { slug: 'truck-data', name: 'Truck data', ic: 'GPS', what: 'Your Geotab, Samsara or Motive feed connected to the board, the shop and Finance.', pts: ['Service due from real engine hours; overdue units blocked on the board', 'Fault codes posted to the shop channel with the unit’s history', 'Idle hours priced per truck in profit by truck'] },
  { slug: 'crew-phone-app', name: 'Crew phone app', ic: 'GEO', what: 'A native app for crews, on top of the same screens.', pts: ['Start day drafted when someone arrives at the yard, during the shift only', 'Tap NFC tags on any phone, including iPhone', 'Photos and tickets saved with no signal, sent later'] },
  { slug: 'yard-cameras', name: 'Yard and shop cameras', ic: 'CAM', what: 'A camera at the gate or shop door logs units in and out.', pts: ['Reads the unit number painted on the truck; logs vehicles, not people', 'Snapshot attached to the truck and the job', 'Asks a person to confirm when it isn’t sure'] },
  { slug: 'crew-points-and-merch', name: 'Crew points and merch', ic: 'PTS', what: 'Points for records done right, spent on company gear.', pts: ['Points for hazard assessments before work, photos and same-day tickets', 'A branded store; the office approves every order', 'Redeemed points go on the payroll export as a taxable benefit'] },
];
function ComingNext() {
  return (
    <>
      <p className="mute small" style={{ marginTop: 0 }}>These are built to order for your company. Nothing on this tab is running yet. Ask Service Road about any of them.</p>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        {UPCOMING.map(n => (
          <div key={n.slug} className="sheet">
            <div className="sheet-h"><div className="row" style={{ gap: 10 }}><span className="pill" style={{ fontFamily: 'var(--mono, ui-monospace)' }}>{n.ic}</span><h2>{n.name}</h2></div><span className="pill">Coming next</span></div>
            <div className="sheet-b"><p style={{ margin: '0 0 8px' }}>{n.what}</p><ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }} className="small">{n.pts.map(p => <li key={p}>{p}</li>)}</ul>
              <p style={{ margin: '12px 0 0' }}><a className="btn ghost sm" href={`https://serviceroad.ca/pilot/${n.slug}/`} target="_blank" rel="noopener">How it works and pricing</a></p></div>
          </div>
        ))}
      </div>
    </>
  );
}
function JobPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { meta } = useMeta(); const [jobs, setJobs] = useState<any[]>([]);
  useEffect(() => { if (!meta) return; const d = meta.today; api(`/api/ops/jobs?from=${d}&to=${d}`).then(r => setJobs(r.jobs ?? r)).catch(() => api(`/api/ops/sheets?date=${d}`).then(r => setJobs(r.sheets.flatMap((s: any) => s.stops.filter((x: any) => x.job_id).map((x: any) => ({ id: x.job_id, number: x.number, customer: x.customer })))))); }, [meta?.today]);
  return <select className="input" value={value} onChange={e => onChange(e.target.value)}><option value="">Pick today’s job…</option>{[...new Map(jobs.map(j => [j.id, j])).values()].map((j: any) => <option key={j.id} value={j.id}>{j.number} · {j.customer}</option>)}</select>;
}
function MoveModal({ item, kind: k0, places, canEdit, onClose, onDone, from: f0 }: { item: any; kind: string; places: any[]; canEdit: boolean; onClose: () => void; onDone: () => void; from?: string }) {
  const [kind, setKind] = useState(k0); const [qty, setQty] = useState('1'); const [from, setFrom] = useState(f0 ?? item.stock?.[0]?.place_id ?? ''); const [to, setTo] = useState(''); const [job, setJob] = useState(''); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { const r = await api(`/api/ops/field/items/${item.id}/move`, { method: 'POST', json: { kind, qty: Number(qty), from, to, job_id: job } }); toast(`Saved. ${r.total} ${item.uom} on hand${r.low ? ', at or under the minimum' : ''}.`); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  const opts = <>{places.map(p => <option key={p.id} value={p.id}>{p.kind === 'unit' ? `Truck ${p.name}` : p.name}</option>)}</>;
  return (
    <Pop onClose={onClose}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--rule-2)' }}><b>{item.name}</b><div className="tiny mute">{item.total} {item.uom} on hand</div></div>
      <div className="panel-b stack" style={{ gap: 10 }}>
        <div className="seg">{[['use', 'Used on a job'], ['move', 'Moved'], ...(canEdit ? [['receive', 'Received'], ['count', 'Counted']] : [])].map(([k, l]) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>)}</div>
        <label className="small">{kind === 'count' ? 'Quantity counted' : 'Quantity'}<input className="input" type="number" min="0" step="any" value={qty} onChange={e => setQty(e.target.value)} /></label>
        {(kind === 'use' || kind === 'move') && <label className="small">From<select className="input" value={from} onChange={e => setFrom(e.target.value)}><option value="">Pick…</option>{opts}</select></label>}
        {(kind === 'move' || kind === 'receive' || kind === 'count') && <label className="small">{kind === 'count' ? 'Where' : 'To'}<select className="input" value={to} onChange={e => setTo(e.target.value)}><option value="">Pick…</option>{opts}</select></label>}
        {kind === 'use' && <label className="small">Job<JobPick value={job} onChange={setJob} /></label>}
      </div>
      <div className="row" style={{ padding: '12px 18px', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--rule-2)' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy} onClick={save}>Save</button></div>
    </Pop>
  );
}
function AddModal({ what, places, onClose, onDone }: { what: string; places: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<any>({ kind: 'tool' }); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { await api(what === 'asset' ? '/api/ops/field/assets' : '/api/ops/field/items', { method: 'POST', json: f }); toast('Added.'); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <Pop onClose={onClose}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--rule-2)' }}><b>{what === 'asset' ? 'Add equipment' : 'Add an item'}</b></div>
      <div className="panel-b stack" style={{ gap: 10 }}>
        <label className="small">Name<input className="input" value={f.name ?? ''} onChange={set('name')} placeholder={what === 'asset' ? 'Light tower LT-11' : '2" suction hose, 20 ft'} /></label>
        {what === 'asset' ? <label className="small">Kind<select className="input" value={f.kind} onChange={set('kind')}>{Object.entries(KIND_LABEL).filter(([k]) => k !== 'unit').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label> : <>
          <div className="row" style={{ gap: 8 }}><label className="small" style={{ flex: 1 }}>SKU<input className="input" value={f.sku ?? ''} onChange={set('sku')} /></label><label className="small" style={{ flex: 1 }}>Unit<input className="input" value={f.uom ?? ''} onChange={set('uom')} placeholder="each" /></label></div>
          <div className="row" style={{ gap: 8 }}><label className="small" style={{ flex: 1 }}>Minimum<input className="input" type="number" value={f.min_qty ?? ''} onChange={set('min_qty')} /></label><label className="small" style={{ flex: 1 }}>Reorder qty<input className="input" type="number" value={f.reorder_qty ?? ''} onChange={set('reorder_qty')} /></label><label className="small" style={{ flex: 1 }}>Cost each<input className="input" type="number" value={f.unit_cost ?? ''} onChange={set('unit_cost')} /></label></div>
          <label className="small">Supplier<input className="input" value={f.supplier ?? ''} onChange={set('supplier')} /></label>
          <label className="small">Bin<select className="input" value={f.bin_id ?? ''} onChange={set('bin_id')}><option value="">None</option>{places.filter(p => p.kind === 'bin').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        </>}
      </div>
      <div className="row" style={{ padding: '12px 18px', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--rule-2)' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || !f.name} onClick={save}>Add</button></div>
    </Pop>
  );
}
function Labels({ assets }: { assets: any[] }) {
  const [kind, setKind] = useState('');
  const list = assets.filter(a => !kind || a.kind === kind);
  return (
    <>
      <div className="row wrap noprint" style={{ gap: 8, marginBottom: 12 }}>
        <div className="filters" style={{ margin: 0 }}><button className={`fchip ${!kind ? 'on' : ''}`} onClick={() => setKind('')}>All {assets.length}</button>{Object.entries(KIND_LABEL).filter(([k]) => assets.some(a => a.kind === k)).map(([k, l]) => <button key={k} className={`fchip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>{l}</button>)}</div>
        <span className="sp" /><button className="btn sm" onClick={() => print()}>Print labels</button>
      </div>
      <div className="labels">{list.map(a => (
        <div key={a.id} className="label">
          <div className="qr" dangerouslySetInnerHTML={{ __html: qrSvg(`${location.origin}/t/${a.code}`, 108) }} />
          <div><b>{a.name}</b><div className="tiny">{KIND_LABEL[a.kind]}</div><div className="mono code">{a.code}</div><div className="tiny mute">Scan with your phone camera</div></div>
        </div>))}</div>
    </>
  );
}

// ---------------- tag page ----------------
export function TagPage({ code }: { code: string }) {
  const { meta } = useMeta(); const { go } = useRoute();
  const [d, setD] = useState<any>(null); const [err, setErr] = useState(''); const [job, setJob] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(''); const [use, setUse] = useState<any>(null);
  const load = () => api(`/api/ops/field/t/${encodeURIComponent(code)}`).then(x => { setD(x); if (x.my_jobs.length === 1) setJob(x.my_jobs[0].job_id); }).catch(e => setErr(e.message));
  useEffect(() => { load(); }, [code]);
  if (err) return <div className="empty"><h1>{err}</h1><Link to="/stock">Equipment and stock</Link></div>;
  if (!d || !meta) return <Skeleton rows={6} />;
  const a = d.asset;
  async function act(action: string) {
    setBusy(action);
    try { const pos = action === 'take' || action === 'return' ? await where(3000) : {}; await api(`/api/ops/field/t/${a.code}`, { method: 'POST', json: { action, job_id: job, note, ...pos } }); toast(action === 'take' ? `${a.name} is with you${job ? ` for ${d.my_jobs.find((j: any) => j.job_id === job)?.number}` : ''}.` : action === 'return' ? `${a.name} returned.` : 'Saved. The shop sees it now.'); setNote(''); load(); }
    catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  const mine = a.status === 'out' && a.holder_person_id && a.holder_person_id === meta.personId;
  return (
    <div style={{ maxWidth: 640 }}>
      <div className="crumb"><Link to="/stock">Equipment and stock</Link> / {KIND_LABEL[a.kind]}</div>
      <div className="row wrap" style={{ alignItems: 'center', marginBottom: 12 }}><h1 style={{ margin: '4px 0' }}>{a.name}</h1><span className={`pill ${a.status === 'out' ? 'amber' : a.status === 'problem' ? 'red' : 'green'}`}>{a.status === 'out' ? `Out with ${a.holder ?? 'someone'}${a.job_number ? ` · ${a.job_number}` : ''}` : a.status === 'problem' ? 'Reported broken' : `In${a.home ? ` · ${a.home}` : ''}`}</span></div>
      {a.status === 'problem' && a.notes && <p className="small" style={{ color: 'var(--red)' }}>{a.notes}</p>}
      {a.kind === 'unit' && a.unit_id && <p className="small"><Link to={`/fleet/${a.unit_id}`}>Open truck {a.unit_no}</Link> · <Link to="/sheets">My day (pre-trip)</Link></p>}
      {can(meta, 'tickets.write') && a.kind !== 'location' && a.kind !== 'bin' && (
        <div className="sheet"><div className="sheet-b stack" style={{ gap: 10 }}>
          {a.status !== 'out' || !mine ? <>
            {d.my_jobs.length > 0 && <label className="small">For which job<select className="input" value={job} onChange={e => setJob(e.target.value)}><option value="">No job (yard use)</option>{d.my_jobs.map((j: any) => <option key={j.job_id} value={j.job_id}>{j.number} · {j.customer}{j.site ? ` · ${j.site}` : ''}</option>)}</select></label>}
            <button className="btn big" disabled={!!busy} onClick={() => act('take')}>{a.kind === 'unit' ? 'I’m taking this truck' : 'Take it'}</button>
          </> : <button className="btn big" disabled={!!busy} onClick={() => act('return')}>Return it</button>}
          {a.status === 'out' && !mine && <button className="btn ghost" disabled={!!busy} onClick={() => act('return')}>Mark returned</button>}
          <div className="row" style={{ gap: 8 }}><input className="input" style={{ flex: 1, minWidth: 0 }} placeholder="What’s wrong with it?" value={note} onChange={e => setNote(e.target.value)} /><button className="btn ghost" style={{ flex: 'none' }} disabled={!!busy || !note.trim()} onClick={() => act('problem')}>Report</button></div>
        </div></div>
      )}
      {d.items.length > 0 && <div className="sheet"><div className="sheet-h"><h2>In this {a.kind === 'bin' ? 'bin' : 'place'}</h2></div>
        <table className="log"><tbody>{d.items.map((i: any) => <tr key={i.id}><td><b>{i.name}</b></td><td className="n">{i.qty} <span className="tiny mute">{i.uom}</span>{i.min_qty > 0 && i.qty <= i.min_qty && <span className="pill amber" style={{ marginLeft: 6 }}>Low</span>}</td><td style={{ width: 120 }}><button className="btn ghost sm" onClick={() => setUse(i)}>Use on a job</button></td></tr>)}</tbody></table></div>}
      <div className="sheet"><div className="sheet-h"><h2>History</h2></div>
        {d.history.length === 0 ? <div className="sheet-b small mute">No scans yet.</div> : <table className="log"><tbody>{d.history.map((h: any, i: number) => <tr key={i}><td className="small mute" style={{ width: 110 }}>{h.local.slice(5, 16).replace('T', ' ')}</td><td className="small">{h.person ?? 'Someone'} {h.action === 'take' ? 'took it' : h.action === 'return' ? 'returned it' : h.action === 'problem' ? 'reported a problem' : 'added a note'}{h.job_number ? ` · ${h.job_number}` : ''}{h.note ? `: ${h.note}` : ''}</td></tr>)}</tbody></table>}
      </div>
      <p className="tiny mute">Label {a.code}. <a href="#" onClick={e => { e.preventDefault(); go('/stock?tab=labels'); }}>Print labels</a></p>
      {use && <MoveModal item={{ ...use, total: use.qty, stock: [{ place_id: a.id }] }} kind="use" from={a.id} places={[{ id: a.id, name: a.name, kind: a.kind }]} canEdit={false} onClose={() => setUse(null)} onDone={() => { setUse(null); load(); }} />}
    </div>
  );
}

// ---------------- portal ----------------
export function PortalReports() {
  const [list, setList] = useState<any[] | null>(null); const [open, setOpen] = useState<any>(null);
  useEffect(() => { api('/api/ops/portal/reports').then(r => setList(r.reports)).catch(() => setList([])); }, []);
  if (!list?.length) return null;
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Day reports</h2><span className="tiny mute">{list.length}</span></div>
      <table className="log"><tbody>{list.map(r => <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => api(`/api/ops/portal/reports/${r.id}`).then(setOpen)}><td className="mono small" style={{ width: 100 }}>{r.work_date}</td><td>{r.title}</td><td className="small mute">{r.number}</td></tr>)}</tbody></table>
      {open && <Pop wide onClose={() => setOpen(null)}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--rule-2)' }}><div className="tiny mute">{open.number} · {open.work_date}</div><b style={{ fontSize: 17 }}>{open.title}</b></div>
        <div className="panel-b" style={{ overflow: 'auto' }}>{open.sections.map((s: any, i: number) => <div key={i} className="rep-sec"><p>{s.text}</p>{s.photos.length > 0 && <div className="rep-photos">{s.photos.map((pid: string) => { const p = open.photos.find((x: any) => x.id === pid); return p && <figure key={pid}><img src={`/api/ops/portal/reports/${open.id}/photo/${pid}`} alt={p.caption || 'Job photo'} /><figcaption>{p.local}{p.caption ? ` · ${p.caption}` : ''}</figcaption></figure>; })}</div>}</div>)}</div>
        <div className="row" style={{ padding: '12px 18px', justifyContent: 'flex-end', borderTop: '1px solid var(--rule-2)' }}><button className="btn ghost" onClick={() => setOpen(null)}>Close</button></div>
      </Pop>}
    </div>
  );
}
