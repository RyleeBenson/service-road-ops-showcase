// Crew sheets: each person's day (jobs, site, GPS, contact, unit, crew mates, scope), printable,
// and pushed to each person's phone once their sign-in is linked to their employee record.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, addDays, dayLabel, hm, typeLabel } from '../ops';
import { cacheDrafts, openTicket, OutboxBar } from './Tickets';
import { RoadReport } from './Roads';
import { cacheSafety, flhaDone, MyJourney } from './Safety';
import { ClockCard } from './Field';

export default function Sheets({ date: initial }: { date?: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const only = new URLSearchParams(location.search).get('p');
  const [date, setDate] = useState(initial && /^\d{4}-\d{2}-\d{2}$/.test(initial) ? initial : meta ? (meta.role === 'field' ? meta.today : addDays(meta.today, 1)) : '');
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [pretrip, setPretrip] = useState<any>(null);
  const reload = () => api(`/api/ops/sheets?date=${date}`).then(setD);
  useEffect(() => { if (!date) return; setD(null); api(`/api/ops/sheets?date=${date}`).then(x => { setD(x); if (meta?.role === 'field') { const bids = x.sheets.flatMap((s: any) => s.stops.filter((st: any) => st.job_id).map((st: any) => st.bid)); cacheDrafts(bids); if (date === meta.today) cacheSafety(bids); } }); history.replaceState(null, '', `/sheets/${date}${only ? `?p=${only}` : ''}`); }, [date]);
  if (!meta) return null;
  const list = (d?.sheets ?? []).filter((s: any) => !only || s.person_id === only);
  const fieldUi = ['field', 'owner', 'dispatcher'].includes(meta.role);
  async function send() {
    if (!confirm(`Send ${dayLabel(date)} sheets to everyone on them? People with the app linked get a phone notification.`)) return;
    setBusy(true);
    try { const r = await api('/api/ops/sheets/send', { method: 'POST', json: { date } }); toast(`${r.sheets} sheets ready · ${r.pushed} phone notification${r.pushed === 1 ? '' : 's'}${r.notLinked.length ? ` · ${r.notLinked.length} not linked to a sign-in yet` : ''}`); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <OutboxBar />
      {meta.role === 'field' && <MyJourney />}
      <div className="bhead">
        <h1>{meta.role === 'field' ? 'My day' : 'Crew sheets'}</h1>
        <div className="datenav noprint">
          <button onClick={() => setDate(addDays(date, -1))}>‹</button>
          <span className="lbl">{dayLabel(date, { weekday: 'short', month: 'short', day: 'numeric' })}{date === meta.today ? ' · Today' : date === addDays(meta.today, 1) ? ' · Tomorrow' : ''}</span>
          <button onClick={() => setDate(addDays(date, 1))}>›</button>
        </div>
        <span className="sp" />
        {only && <Link to={`/sheets/${date}`} className="btn ghost sm noprint">Everyone</Link>}
        {meta.role === 'field' && <Link to="/capture" className="btn ghost sm noprint">Capture</Link>}
        <button className="btn ghost sm noprint" onClick={() => print()}>Print</button>
        {can(meta, 'book') && <button className="btn sm noprint" onClick={send} disabled={busy || !list.length}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Sending</> : 'Send to crews'}</button>}
      </div>
      {meta.role !== 'field' && <p className="mute small noprint" style={{ marginTop: -4 }}>Built from the board. Change a booking and the sheet changes with it. Sending notifies everyone whose sign-in is linked to their employee record (Settings → Team).</p>}
      {meta.personId && date === meta.today && <ClockCard />}
      {!d ? <Skeleton rows={8} /> : list.length === 0 ? <div className="sheet empty">{meta.role === 'field' ? <>Nothing booked for you on {dayLabel(date)}. Check tomorrow with the arrow above, or ask dispatch.</> : <>Nobody is booked on {dayLabel(date)}. <Link to={`/board?d=${date}`}><b>Open the board</b></Link></>}</div> : (
        <div className="grid g2" style={{ alignItems: 'start' }}>
          {list.map((s: any) => (
            <div key={s.person_id} className="sheet sheetcard">
              <div className="sheet-h"><div><h2 style={{ fontSize: 16 }}><Link to={`/people/${s.person_id}`}>{s.name}</Link></h2><div className="tiny mute">{dayLabel(date)} · {s.stops.length} job{s.stops.length > 1 ? 's' : ''}{s.phone ? <> · <span style={{ whiteSpace: 'nowrap' }}>{s.phone}</span></> : null}</div></div>{s.user_id ? <span className="pill green">On app</span> : <span className="pill">Print / text</span>}</div>
              {s.stops.map((x: any, i: number) => (
                <div key={x.bid} style={{ padding: '12px 16px', borderTop: i ? '1px solid var(--rule-2)' : 0 }}>
                  <div className="row"><b style={{ fontFamily: 'var(--serif)', fontSize: 20 }}>{hm(x.start_at)}</b><span className="mute small">to {hm(x.end_at)}</span><span className="sp" /><span className="pill">{x.role}</span></div>
                  <div style={{ marginTop: 4, fontWeight: 600 }}>{x.number ? <a href={`/jobs/${x.number}`} onClick={e => { e.preventDefault(); go(`/jobs/${x.number}`); }}>{x.number}</a> : 'Booking'} · {x.customer ?? ''}</div>
                  <div className="small">{x.title}</div>
                  <dl className="facts" style={{ marginTop: 8 }}>
                    <dt>Unit</dt><dd><b className="mono">{x.unit_no}</b> <span className="mute small">{typeLabel(meta.types, x.type)} · from {x.yard ?? 'yard'}</span></dd>
                    {x.lsd && <><dt>Site</dt><dd><span className="mono">{x.lsd}</span> <span className="small mute">{x.site_name}</span></dd></>}
                    {x.lat != null && <><dt>GPS</dt><dd><span className="mono small">{x.lat.toFixed(5)}, {x.lon.toFixed(5)}</span> · <a className="small" href={`https://www.google.com/maps/dir/?api=1&destination=${x.lat},${x.lon}`} target="_blank" rel="noreferrer">Directions</a></dd></>}
                    {x.contact_name && <><dt>Contact</dt><dd>{x.contact_name}{x.contact_phone && <> · <a href={`tel:${x.contact_phone}`}>{x.contact_phone}</a></>}</dd></>}
                    {x.crew.length > 0 && <><dt>With</dt><dd>{x.crew.map((c: any) => `${c.name} (${c.role})`).join(', ')}</dd></>}
                    {x.po && <><dt>PO</dt><dd>{x.po}</dd></>}
                    {x.scope && <><dt>Scope</dt><dd className="small">{x.scope}</dd></>}
                    {x.jnotes && <><dt>Notes</dt><dd className="small">{x.jnotes}</dd></>}
                    {x.access_notes && <><dt>Access</dt><dd className="small">{x.access_notes}</dd></>}
                  </dl>
                  {x.job_id && date === meta.today && <RoadReport jobId={x.job_id} compact />}
                  {fieldUi && x.job_id && <FieldActions x={x} today={date === meta.today} onDone={reload} onPretrip={() => setPretrip(x)} />}
                </div>
              ))}
              <div className="sheet-b tiny mute" style={{ borderTop: '1px solid var(--rule-2)' }}>Pre-trip inspection before leaving the yard. Hazard assessment signed by the crew before work starts. Tickets on you: H2S Alive, First Aid and anything the unit needs.{meta.role === 'field' && <> · <Link to="/safety/new/near_miss">Report a near miss</Link> · <Link to="/safety/new/incident">Report an incident</Link></>}</div>
            </div>
          ))}
        </div>
      )}
      {pretrip && <Pretrip unit={{ id: pretrip.unit_id, unit_no: pretrip.unit_no }} onClose={() => setPretrip(null)} onDone={() => { setPretrip(null); reload(); }} />}
    </>
  );
}

const STEPS: [string, string, string][] = [['dispatched', 'On my way', 'requested scheduled'], ['on_site', 'On site', 'dispatched'], ['complete', 'Job done', 'on_site']];
function FieldActions({ x, today, onDone, onPretrip }: { x: any; today: boolean; onDone: () => void; onPretrip: () => void }) {
  const [busy, setBusy] = useState('');
  const { go } = useRoute();
  const done = ['complete', 'ticketed', 'invoiced'].includes(x.job_status);
  async function set(status: string) {
    const note = status === 'complete' ? prompt('Anything the office should know? (volumes, issues; optional)') ?? '' : '';
    setBusy(status);
    try { await api(`/api/ops/jobs/${x.job_id}/field-status`, { method: 'POST', json: { status, note } }); toast(status === 'complete' ? 'Marked done. Dispatch has been told.' : status === 'on_site' ? 'On site. Dispatch has been told.' : 'On your way.'); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  return (
    <div className="field-acts noprint">
      {x.unit_status === 'out_of_service' || x.unit_status === 'in_shop' ? <div className="cf block"><i>!</i><span>{x.unit_no} is {x.unit_status === 'in_shop' ? 'in the shop' : 'out of service'}{x.unit_status_note ? `: ${x.unit_status_note}` : ''}. Dispatch has been told and is finding a replacement truck. This job stays on your day until they move it.</span></div> : <button className="btn ghost" onClick={onPretrip}>Pre-trip {x.unit_no}</button>}
      {today && (flhaDone(x.bid) || x.flha) ? <button className="btn ghost flha-btn done" onClick={() => go(x.flha ? `/safety/${x.flha}` : '/safety/flha')}>✓ Hazard assessment</button> : today && <button className={`btn ${x.job_status === 'on_site' ? '' : 'ghost'} flha-btn`} onClick={() => go(`/safety/new/flha/${x.bid}`)}>Hazard assessment</button>}
      {done ? <div className="cf ok"><i>✓</i>Done</div> : STEPS.map(([s, label, from]) => {
        const next = from.split(' ').includes(x.job_status);
        return <button key={s} className={`btn ${next ? '' : 'ghost'}`} disabled={!today || !!busy || (!next && x.job_status !== s)} onClick={() => set(s)}>{busy === s ? '…' : x.job_status === s ? `✓ ${label}` : label}</button>;
      })}
      {['on_site', 'complete', 'ticketed', 'invoiced'].includes(x.job_status) && <button className={`btn ${x.job_status === 'complete' ? '' : 'ghost'} ticket-btn`} disabled={busy === 'ticket'} onClick={async () => { setBusy('ticket'); await openTicket(x.bid, go); setBusy(''); }}>{busy === 'ticket' ? '…' : ['ticketed', 'invoiced'].includes(x.job_status) ? 'View ticket' : 'Field ticket'}</button>}
    </div>
  );
}

function shrink(file: File): Promise<string> {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1280 / Math.max(img.width, img.height)); const cv = document.createElement('canvas'); cv.width = img.width * k; cv.height = img.height * k; cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', 0.62)); };
    img.onerror = rej; img.src = url;
  });
}

export function Pretrip({ unit, onClose, onDone }: { unit: { id: string; unit_no: string }; onClose: () => void; onDone: () => void }) {
  const [items, setItems] = useState<{ item: string; ok: boolean | null; note: string }[]>([]);
  const [km, setKm] = useState('');
  const [photo, setPhoto] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/api/ops/pretrip-items').then(r => setItems(r.items.map((item: string) => ({ item, ok: null, note: '' })))); }, []);
  const bad = items.filter(i => i.ok === false);
  const all = items.length > 0 && items.every(i => i.ok !== null);
  async function submit() {
    if (bad.length && !confirm(`${unit.unit_no} will be taken out of service and dispatch told. Continue?`)) return;
    setBusy(true);
    try { const r = await api(`/api/ops/units/${unit.id}/inspection`, { method: 'POST', json: { kind: 'pretrip', items: items.map(i => ({ item: i.item, ok: !!i.ok, note: i.note })), odometer_km: km ? Number(km.replace(/\D/g, '')) : undefined, photo: photo || undefined } }); toast(r.passed ? `${unit.unit_no} passed. Safe trip.` : r.needs ? `${unit.unit_no} is out of service. Dispatch has been told: ${r.needs}.` : `${unit.unit_no} is out of service. Dispatch has been told.`); onDone(); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" role="dialog" aria-label="Pre-trip inspection">
        <div className="panel-h"><div><div className="eyebrow">Pre-trip inspection</div><h2>{unit.unit_no}</h2><div className="tiny mute">Tap each item. Anything marked as a defect takes the truck out of service and tells dispatch.</div></div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">
          <div className="row"><button className="btn ghost sm" onClick={() => setItems(items.map(i => i.ok === null ? { ...i, ok: true } : i))}>Mark the rest OK</button></div>
          {items.map((it, k) => (
            <div key={it.item} className={`pt-item ${it.ok === false ? 'bad' : it.ok ? 'good' : ''}`}>
              <span style={{ flex: 1 }}>{it.item}</span>
              <button className={`pt-btn ${it.ok === true ? 'on ok' : ''}`} onClick={() => setItems(items.map((x, j) => j === k ? { ...x, ok: true } : x))}>OK</button>
              <button className={`pt-btn ${it.ok === false ? 'on bad' : ''}`} onClick={() => setItems(items.map((x, j) => j === k ? { ...x, ok: false } : x))}>Defect</button>
              {it.ok === false && <input className="input" style={{ width: '100%', marginTop: 6 }} placeholder="What's wrong?" value={it.note} onChange={e => setItems(items.map((x, j) => j === k ? { ...x, note: e.target.value } : x))} />}
            </div>
          ))}
          <div className="field"><label>Odometer (km)</label><input className="input" inputMode="numeric" value={km} onChange={e => setKm(e.target.value)} placeholder="e.g. 214350" /></div>
          {bad.length > 0 && <div className="field"><label>Photo of the defect</label>
            <label className="btn ghost" style={{ alignSelf: 'flex-start' }}>{photo ? 'Retake photo' : 'Take photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) setPhoto(await shrink(f)); }} /></label>
            {photo && <img src={photo} alt="" style={{ width: '100%', borderRadius: 8, marginTop: 6 }} />}</div>}
        </div>
        <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className={`btn ${bad.length ? 'danger' : ''}`} onClick={submit} disabled={busy || !all}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Sending</> : bad.length ? `Report ${bad.length} defect${bad.length > 1 ? 's' : ''}` : all ? 'Passed: submit' : `${items.filter(i => i.ok === null).length} left`}</button></div>
      </div>
    </>
  );
}
