// Safety: hazard assessments (FLHA) the whole crew signs on one phone before work starts (works with no signal),
// tailgate meetings, near-miss and incident reports with corrective actions, and journey management: every trip
// to a site has an ETA and check-in times, and dispatch sees anyone overdue.
import { Fragment, useEffect, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel } from '../ops';
import { SignaturePad } from './Tickets';

const TONE: Record<string, string> = { submitted: 'amber', reviewed: 'green', open: 'red', investigating: 'amber', closed: 'green' };
const STATUS: Record<string, string> = { submitted: 'Signed, not reviewed', reviewed: 'Reviewed', open: 'Open', investigating: 'Fix in progress', closed: 'Closed' };
const KIND: Record<string, string> = { flha: 'Hazard assessment', tailgate: 'Tailgate meeting', near_miss: 'Near miss', incident: 'Incident' };
const SEV: Record<string, string> = { first_aid: 'First aid', medical_aid: 'Medical aid', lost_time: 'Lost time', property: 'Property or equipment damage', spill: 'Spill or release', vehicle: 'Vehicle incident' };
const t12 = (iso: string) => iso ? new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }) : '';
const mins = (ms: number) => { const m = Math.round(Math.abs(ms) / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim(); };
const short = (d: string) => dayLabel(d, { weekday: 'short', month: 'short', day: 'numeric' });

function shrink(file: File): Promise<string> {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1280 / Math.max(img.width, img.height)); const cv = document.createElement('canvas'); cv.width = img.width * k; cv.height = img.height * k; cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', 0.62)); };
    img.onerror = rej; img.src = url;
  });
}
const where = (): Promise<{ lat?: number; lon?: number }> => new Promise(res => {
  if (!navigator.geolocation) return res({});
  navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude }), () => res({}), { timeout: 5000, maximumAge: 120000 });
});

// ---------------- offline: templates, per-stop context, outbox ----------------
const OUT = 'sf-outbox';
const outbox = (): Record<string, any> => { try { return JSON.parse(localStorage.getItem(OUT) || '{}'); } catch { return {}; } };
const setOutbox = (o: Record<string, any>) => { localStorage.setItem(OUT, JSON.stringify(o)); window.dispatchEvent(new Event('sf-outbox')); };
export const flhaDone = (bid: string) => !!localStorage.getItem(`sf-done:${bid}`) || Object.values(outbox()).some((x: any) => x.booking_id === bid);
/** Save today's FLHA context for each stop on the phone, so it can be filled in at a site with no signal. */
export function cacheSafety(bookingIds: string[]) {
  if (!navigator.onLine) return;
  api('/api/ops/safety/templates').then(t => localStorage.setItem('sf-templates', JSON.stringify(t))).catch(() => {});
  for (const b of bookingIds) api(`/api/ops/safety/context/${b}`).then(d => { localStorage.setItem(`sf-ctx:${b}`, JSON.stringify(d)); if (d.existing) localStorage.setItem(`sf-done:${b}`, d.existing.number); }).catch(() => {});
}
let syncing = false;
export async function syncSafety() {
  const o = outbox(); const ids = Object.keys(o);
  if (!ids.length || syncing || !navigator.onLine) return;
  syncing = true; let n = 0;
  try {
    for (const id of ids) {
      try { const r = await api('/api/ops/safety', { method: 'POST', json: o[id] }); const cur = outbox(); delete cur[id]; setOutbox(cur); if (o[id].booking_id) localStorage.setItem(`sf-done:${o[id].booking_id}`, r.number); n++; }
      catch (e: any) { if (e.status && e.status < 500) { const cur = outbox(); delete cur[id]; setOutbox(cur); toast(`Couldn’t upload a safety form: ${e.message}`); } }
    }
  } finally { syncing = false; }
  if (n) toast(`${n} safety form${n > 1 ? 's' : ''} filled in offline ${n > 1 ? 'are' : 'is'} now uploaded.`);
}
if (typeof window !== 'undefined') { window.addEventListener('online', () => syncSafety()); setTimeout(syncSafety, 2000); }
async function submit(body: any): Promise<{ id?: string; number?: string; queued?: boolean }> {
  if (navigator.onLine) {
    try { return await api('/api/ops/safety', { method: 'POST', json: body }); }
    catch (e: any) { if (e.status) throw e; }
  }
  setOutbox({ ...outbox(), [body.client_id]: body });
  return { queued: true };
}
const templates = async () => { try { const t = await api('/api/ops/safety/templates'); localStorage.setItem('sf-templates', JSON.stringify(t)); return t; } catch { const c = localStorage.getItem('sf-templates'); if (c) return JSON.parse(c); throw new Error('No signal, and the safety forms aren’t saved on this phone yet. Open My day once with signal.'); } };

// ---------------- journeys: the driver's strip on My day ----------------
export function MyJourney() {
  const [j, setJ] = useState<any>(undefined); const [busy, setBusy] = useState('');
  const load = () => api('/api/ops/journeys/mine').then(r => setJ(r.journey)).catch(() => setJ(null));
  useEffect(() => { load(); const iv = setInterval(load, 60000); return () => clearInterval(iv); }, []);
  if (!j) return null;
  const due = Date.parse(j.next_due_at) - Date.now();
  async function act(what: string, label: string) {
    setBusy(what);
    try { const pos = await where(); await api(`/api/ops/journeys/${j.id}/${what}`, { method: 'POST', json: pos }); toast(label); load(); } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  const head = j.status === 'travelling' ? `Driving to ${j.to_label}` : j.status === 'on_site' ? `On site · ${j.to_label}` : `Heading back to ${j.from_label}`;
  return (
    <div className={`journey ${due < 0 ? 'late' : due < 15 * 60000 ? 'soon' : ''}`}>
      <div className="jr-main">
        <div className="eyebrow">Journey check-in</div>
        <b>{head}</b>
        <div className="small">{due < 0 ? <>Check-in overdue by <b>{mins(due)}</b>. Dispatch is alerted 15 min after a missed check-in.</> : <>Check in by <b>{t12(j.next_due_at)}</b> ({mins(due)}){j.status !== 'on_site' && j.eta_at ? ` · ETA ${t12(j.eta_at)}` : ''}</>}</div>
      </div>
      <div className="jr-acts">
        <button className={`btn ${due < 15 * 60000 ? '' : 'ghost'}`} disabled={!!busy} onClick={() => act('checkin', 'Checked in. Thanks.')}>{busy === 'checkin' ? '…' : 'I’m OK: check in'}</button>
        {j.status === 'travelling' && <button className="btn ghost" disabled={!!busy} onClick={() => act('arrive', 'Arrived. Next check-in in 2 hours.')}>Arrived</button>}
        {j.status === 'on_site' && <button className="btn ghost" disabled={!!busy} onClick={() => act('leave', 'Safe trip back.')}>Leaving site</button>}
        {j.status === 'returning' && <button className="btn ghost" disabled={!!busy} onClick={() => act('close', 'Trip closed. Good work today.')}>Back at the yard</button>}
      </div>
    </div>
  );
}

// ---------------- journeys: dispatch board ----------------
export function JourneyBoard({ compact }: { compact?: boolean }) {
  const [d, setD] = useState<any>(null); const [, tick] = useState(0);
  const load = () => api('/api/ops/journeys').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); const a = setInterval(load, 30000), b = setInterval(() => tick(x => x + 1), 15000); return () => { clearInterval(a); clearInterval(b); }; }, []);
  if (!d) return <Skeleton rows={5} />;
  const open = d.journeys.filter((j: any) => j.status !== 'closed'); const done = d.journeys.filter((j: any) => j.status === 'closed');
  const rows = compact ? open : [...open, ...done];
  async function safe(j: any) { if (!confirm(`Confirm you’ve reached ${j.name} and they’re OK?`)) return; try { await api(`/api/ops/journeys/${j.id}/safe`, { method: 'POST', json: {} }); toast(`${j.name} marked safe.`); load(); } catch (e: any) { toast(e.message); } }
  if (!rows.length) return <div className="empty small">Nobody is out right now. Trips start when a crew taps “On my way” on My day.</div>;
  return (
    <table className="log cards jr-table">
      <thead><tr><th>Who</th><th>Trip</th><th>Status</th><th>Check in by</th><th>Last heard</th><th /></tr></thead>
      <tbody>{rows.map((j: any) => {
        const due = Date.parse(j.next_due_at) - Date.now();
        return (
          <tr key={j.id} className={j.overdue ? 'jr-late' : ''}>
            <td><b>{j.name}</b><div className="tiny mute mono">{j.unit_no}</div></td>
            <td className="small">{j.from_label} → {j.to_label}{j.job_number && <div className="tiny mute"><Link to={`/jobs/${j.job_id}`}>{j.job_number}</Link></div>}</td>
            <td>{j.status === 'closed' ? <span className="pill">Back {t12(j.closed_at)}</span> : j.overdue ? <span className="pill red">Overdue {mins(due)}</span> : <span className={`pill ${j.status === 'on_site' ? 'blue' : 'amber'}`}>{j.status === 'travelling' ? `Driving · ETA ${t12(j.eta_at)}` : j.status === 'on_site' ? 'On site' : `Returning · ETA ${t12(j.eta_at)}`}</span>}{j.alert_level >= 2 && j.status !== 'closed' && <div className="tiny" style={{ color: 'var(--red)' }}>Dispatch alerted {t12(j.escalated_at)}</div>}{j.safe_by && <div className="tiny mute">{j.safe_by}</div>}</td>
            <td className="small">{j.status === 'closed' ? '—' : <>{t12(j.next_due_at)} <span className="tiny mute">{due > 0 ? `in ${mins(due)}` : ''}</span></>}</td>
            <td className="small">{t12(j.last_checkin_at)}{j.truck ? <div className="tiny mute">Truck GPS: {j.truck.place || `${Number(j.truck.lat).toFixed(3)}, ${Number(j.truck.lon).toFixed(3)}`}</div> : j.lat != null ? <div className="tiny mute">Phone: {Number(j.lat).toFixed(3)}, {Number(j.lon).toFixed(3)}</div> : null}</td>
            <td className="n">{j.status !== 'closed' && <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>{j.phone && <a className="btn ghost sm" href={`tel:${j.phone}`}>Call</a>}{j.overdue && <button className="btn sm" onClick={() => safe(j)}>Reached them: safe</button>}</div>}</td>
          </tr>
        );
      })}</tbody>
    </table>
  );
}

// ---------------- the safety page ----------------
const TABS: [string, string][] = [['journeys', 'Journeys'], ['flha', 'Hazard assessments'], ['tailgate', 'Tailgates'], ['reports', 'Near misses and incidents'], ['actions', 'Corrective actions']];
export default function Safety({ tab: initial }: { tab?: string }) {
  const { meta } = useMeta(); const { go } = useRoute();
  const review = can(meta, 'safety.review');
  const [tab, setTab] = useState(initial && TABS.some(x => x[0] === initial) ? initial : review ? 'journeys' : 'flha');
  const [forms, setForms] = useState<any[] | null>(null); const [f, setF] = useState<any>(null);
  useEffect(() => { api('/api/ops/safety').then(r => setForms(r.forms)).catch(e => toast(e.message)); if (review) api('/api/ops/safety/facts').then(setF).catch(() => {}); }, [review]);
  useEffect(() => { history.replaceState(null, '', tab === (review ? 'journeys' : 'flha') ? '/safety' : `/safety/${tab}`); }, [tab]);
  if (!meta) return null;
  const list = (forms ?? []).filter(x => tab === 'reports' ? ['near_miss', 'incident'].includes(x.kind) : x.kind === tab);
  return (
    <>
      <div className="head">
        <div><h1>Safety</h1><p>Hazard assessments signed by the crew before work starts, tailgates, near misses and incidents with the fix, and check-ins for everyone on the road.</p></div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Link to="/safety/new/near_miss" className="btn ghost sm">Report a near miss</Link>
          <Link to="/safety/new/incident" className="btn ghost sm">Report an incident</Link>
          {review && <Link to="/safety/new/tailgate" className="btn sm">Tailgate meeting</Link>}
        </div>
      </div>
      {review && f && (
        <div className="grid g4" style={{ marginBottom: 14 }}>
          <button className={`sheet stat tap ${f.journeys.overdue.length ? 'leak' : ''}`} onClick={() => setTab('journeys')}><div className="eyebrow">On the road now</div><div className="v">{f.journeys.out}</div><div className="d">{f.journeys.overdue.length ? <b style={{ color: 'var(--red)' }}>{f.journeys.overdue.length} overdue checking in</b> : `${f.journeys.travelling} driving · ${f.journeys.onSite} on site`}</div></button>
          <button className={`sheet stat tap ${f.missingFlha.length ? 'leak' : ''}`} onClick={() => setTab('flha')}><div className="eyebrow">Hazard assessments</div><div className="v">{f.flhaRate30 ?? '–'}{f.flhaRate30 != null && '%'}</div><div className="d">{f.missingFlha.length ? `${f.missingFlha.length} crew${f.missingFlha.length > 1 ? 's' : ''} working today without one` : 'of jobs in the last 30 days'}</div></button>
          <button className="sheet stat tap" onClick={() => setTab('reports')}><div className="eyebrow">Open reports</div><div className="v">{f.openReports.length}</div><div className="d">{f.actions.filter((a: any) => a.overdue).length ? `${f.actions.filter((a: any) => a.overdue).length} fix${f.actions.filter((a: any) => a.overdue).length > 1 ? 'es' : ''} past due` : `${f.actions.length} corrective action${f.actions.length === 1 ? '' : 's'} open`}</div></button>
          <div className="sheet stat"><div className="eyebrow">Days since a recordable</div><div className="v">{f.daysSinceRecordable ?? '—'}</div><div className="d">{f.daysSinceRecordable == null ? 'No medical aid or lost time on file' : 'medical aid or lost time'}</div></div>
        </div>
      )}
      <div className="filters"><div className="seg">{TABS.filter(([k]) => review || !['journeys', 'actions'].includes(k)).map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div></div>
      {tab === 'journeys' && <div className="sheet scroll-x"><div className="sheet-h"><div><h2>Journeys today</h2><div className="tiny mute">Check-in every 2 hours on site. A missed check-in reminds the driver, then alerts dispatch and #safety 15 minutes later.</div></div></div><JourneyBoard /></div>}
      {tab === 'flha' && review && f?.missingFlha.length > 0 && (
        <div className="sheet" style={{ marginBottom: 14 }}>
          <div className="sheet-h"><div><h2>Working today with no hazard assessment</h2><div className="tiny mute">Crews dispatched or on site with no FLHA on file. Operators ask for it before work starts.</div></div></div>
          <table className="log dense cards"><tbody>{f.missingFlha.map((m: any) => <tr key={m.booking_id}><td><b className="mono" data-peek={`job:${m.job_id}`}>{m.number}</b></td><td>{m.customer}</td><td className="mono small">{m.unit_no}</td><td className="small">{m.crew}</td><td className="n"><Link to={`/safety/new/flha/${m.booking_id}`} className="btn ghost sm">Start one</Link></td></tr>)}</tbody></table>
        </div>
      )}
      {tab === 'actions' && f && <div className="sheet scroll-x"><div className="sheet-h"><h2>Open corrective actions</h2></div>{f.actions.length === 0 ? <div className="empty small">Nothing open.</div> : <table className="log cards"><thead><tr><th>Fix</th><th>Who</th><th>Due</th><th>From</th></tr></thead><tbody>{f.actions.map((a: any) => <tr key={a.id} className="click" onClick={() => go(`/safety/${a.form_id}`)}><td>{a.what}</td><td className="small">{a.owner || '—'}</td><td className="small">{a.due_date ? <span className={a.overdue ? 'pill red' : ''}>{short(a.due_date)}</span> : '—'}</td><td className="mono small">{a.number}</td></tr>)}</tbody></table>}</div>}
      {!['journeys', 'actions'].includes(tab) && (
        <div className="sheet scroll-x">
          {!forms ? <Skeleton rows={8} /> : list.length === 0 ? <div className="empty small">{tab === 'flha' ? 'No hazard assessments yet. Crews start one from a job on My day.' : tab === 'tailgate' ? 'No tailgate meetings yet.' : 'Nothing reported. Near misses are worth reporting: they’re the free lessons.'}</div> : (
            <table className="log cards">
              <thead><tr><th>Form</th><th>{tab === 'reports' ? 'What happened' : tab === 'tailgate' ? 'Topic' : 'Job'}</th><th>Day</th><th>{tab === 'reports' ? 'Reported by' : 'Signed'}</th><th>Status</th></tr></thead>
              <tbody>{list.map(x => (
                <tr key={x.id} className="click" onClick={() => go(`/safety/${x.id}`)}>
                  <td><b className="mono">{x.number}</b><div className="tiny mute">{x.kind === 'incident' ? x.severity_label : x.kind_label}</div></td>
                  <td>{x.kind === 'flha' ? <><span className="mono">{x.job_number}</span> · {x.customer}<div className="tiny mute">{[x.lsd, x.unit_no, `${x.hazard_count} hazards${x.high ? ` · ${x.high} high` : ''}`].filter(Boolean).join(' · ')}</div></> : <span className="small">{x.title}</span>}</td>
                  <td className="small">{short(x.form_date)}</td>
                  <td className="small">{['near_miss', 'incident'].includes(x.kind) ? x.author : <>{x.signed} · <span className="mute">{x.crew_names.slice(0, 3).join(', ')}{x.crew_names.length > 3 ? '…' : ''}</span></>}</td>
                  <td><span className={`pill ${TONE[x.status] ?? ''}`}>{STATUS[x.status] ?? x.status}</span>{x.open_actions > 0 && <div className="tiny mute">{x.open_actions} open fix{x.open_actions > 1 ? 'es' : ''}</div>}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      )}
    </>
  );
}

// ---------------- signatures for a whole crew on one phone ----------------
function CrewSign({ crew, setCrew }: { crew: any[]; setCrew: (c: any[]) => void }) {
  const [open, setOpen] = useState<number | null>(crew.findIndex(c => !c.signature) === -1 ? null : crew.findIndex(c => !c.signature));
  const [extra, setExtra] = useState('');
  return (
    <div className="stack" style={{ gap: 8 }}>
      {crew.map((c, i) => (
        <div key={i} className={`crew-sig ${c.signature ? 'done' : ''}`}>
          <div className="row"><b>{c.name}</b><span className="tiny mute">{c.role ?? ''}</span><span className="sp" />{c.signature ? <><img src={c.signature} alt="" className="sig-mini" /><button className="linkbtn tiny" onClick={() => { setCrew(crew.map((x, j) => j === i ? { ...x, signature: '' } : x)); setOpen(i); }}>Redo</button></> : open !== i && <button className="btn ghost sm" onClick={() => setOpen(i)}>Sign</button>}</div>
          {open === i && !c.signature && <><div className="tiny mute" style={{ margin: '6px 0' }}>{c.name}: by signing you confirm you took part, understand the hazards and controls, and can stop work if it’s unsafe.</div><SignaturePad onChange={d => { if (d) { setCrew(crew.map((x, j) => j === i ? { ...x, signature: d, signed_at: new Date().toISOString() } : x)); const nx = crew.findIndex((x, j) => j > i && !x.signature); setOpen(nx === -1 ? null : nx); } }} /></>}
        </div>
      ))}
      <div className="row"><input className="input sm" placeholder="Add someone (operator rep, visitor)" value={extra} onChange={e => setExtra(e.target.value)} /><button className="btn ghost sm" disabled={!extra.trim()} onClick={() => { setCrew([...crew, { person_id: null, name: extra.trim(), role: 'visitor', signature: '' }]); setOpen(crew.length); setExtra(''); }}>Add</button></div>
    </div>
  );
}

const yn = ['yes', 'no', 'na'];
const YNL: Record<string, string> = { yes: 'Yes', no: 'No', na: 'N/A' };

// ---------------- new FLHA ----------------
export function NewFlha({ bookingId }: { bookingId: string }) {
  const { go } = useRoute();
  const [tp, setTp] = useState<any>(null); const [x, setX] = useState<any>(null); const [err, setErr] = useState('');
  const [hz, setHz] = useState<any[]>([]); const [ppe, setPpe] = useState<string[]>(['Hard hat', 'Safety glasses', 'FR coveralls', 'Steel-toe boots', 'Gloves']);
  const [checks, setChecks] = useState<Record<string, string>>({}); const [task, setTask] = useState('');
  const [muster, setMuster] = useState(''); const [wind, setWind] = useState(''); const [hospital, setHospital] = useState(''); const [permit, setPermit] = useState('');
  const [crew, setCrew] = useState<any[]>([]); const [photos, setPhotos] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      try {
        const t = await templates(); setTp(t);
        let c: any;
        if (navigator.onLine) { try { c = await api(`/api/ops/safety/context/${bookingId}`); localStorage.setItem(`sf-ctx:${bookingId}`, JSON.stringify(c)); } catch (e: any) { if (e.status) throw e; } }
        if (!c) { const s = localStorage.getItem(`sf-ctx:${bookingId}`); if (!s) throw new Error('No signal, and this job wasn’t saved to the phone yet. Open My day once with signal.'); c = JSON.parse(s); }
        if (c.existing && navigator.onLine) { go(`/safety/${c.existing.id}`); return; }
        setX(c); setHz(c.suggested); setTask(c.title ?? ''); setCrew(c.crew.map((m: any) => ({ ...m, signature: '' })));
        if (c.lat != null) setMuster('Upwind of the work, at the lease entrance');
      } catch (e: any) { setErr(e.message); }
    })();
  }, [bookingId]);
  if (err) return <div className="sheet empty">{err} <Link to="/sheets">Back to My day</Link></div>;
  if (!x || !tp) return <Skeleton rows={10} />;
  const has = (h: string) => hz.some(z => z.hazard === h);
  const toggle = (h: string, controls: string) => setHz(has(h) ? hz.filter(z => z.hazard !== h) : [...hz, { hazard: h, controls, risk: 'low' }]);
  const unanswered = tp.checks.filter((q: string) => !checks[q]).length;
  const signed = crew.filter(c => c.signature).length;
  async function save() {
    if (!hz.length) return toast('Pick at least one hazard.');
    if (!signed) return toast('Everyone on the crew signs before work starts.');
    if (signed < crew.length && !confirm(`${crew.length - signed} ${crew.length - signed === 1 ? 'person hasn’t' : 'people haven’t'} signed. Submit anyway? They can sign later.`)) return;
    setBusy(true);
    try {
      const pos = await where();
      const body = { client_id: crypto.randomUUID(), kind: 'flha', booking_id: bookingId, hazards: hz, crew, photos, ...pos, data: { task, ppe, checks, muster, wind, hospital, permit } };
      const r = await submit(body);
      localStorage.setItem(`sf-done:${bookingId}`, r.number ?? 'queued');
      if (r.queued) { toast('Saved on the phone. It uploads when you’re back in range.'); go('/sheets'); }
      else { toast(`${r.number} signed. Work safe.`); go(`/safety/${r.id}`); }
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="flha">
      {!navigator.onLine && <div className="banner offline"><span>No signal. Fill it in and sign; it uploads when you’re back in range.</span></div>}
      <div className="head"><div><div className="eyebrow">Field-level hazard assessment</div><h1>{x.number} · {x.customer}</h1><p className="mono">{[x.lsd, x.site_name, x.unit_no].filter(Boolean).join(' · ')}</p></div></div>
      {x.last && <div className="banner note"><span>Last time at this site: {x.last.number} on {short(x.last.form_date)}.</span><span className="sp" /><button className="btn ghost sm" onClick={() => { setHz(x.last.hazards); if (x.last.data.muster) setMuster(x.last.data.muster); if (x.last.data.hospital) setHospital(x.last.data.hospital); toast('Copied the hazards and plan from last time. Check them against today.'); }}>Start from it</button></div>}
      <div className="sheet"><div className="sheet-h"><h2>1. The job</h2></div><div className="sheet-b stack">
        <div className="field"><label>Task and steps</label><textarea className="input" rows={2} value={task} onChange={e => setTask(e.target.value)} placeholder="e.g. Suck out the flare knockout, haul to disposal" /></div>
      </div></div>
      <div className="sheet"><div className="sheet-h"><div><h2>2. Hazards and controls</h2><div className="tiny mute">Pre-picked from the truck type and job. Tap to add or remove; edit the controls to fit today.</div></div><span className="pill">{hz.length}</span></div><div className="sheet-b stack">
        <div className="chips">{tp.hazards.map(([h, c]: [string, string]) => <button key={h} className={`chip ${has(h) ? 'on' : ''}`} onClick={() => toggle(h, c)}>{has(h) ? '✓ ' : ''}{h}</button>)}</div>
        {hz.map((z, i) => (
          <div key={z.hazard} className="hz-row">
            <div className="row"><b>{z.hazard}</b><span className="sp" /><div className="seg risk">{['low', 'medium', 'high'].map(r => <button key={r} className={z.risk === r ? `on ${r}` : ''} onClick={() => setHz(hz.map((y, j) => j === i ? { ...y, risk: r } : y))}>{r === 'low' ? 'Low' : r === 'medium' ? 'Med' : 'High'}</button>)}</div></div>
            <textarea className="input" rows={2} value={z.controls} onChange={e => setHz(hz.map((y, j) => j === i ? { ...y, controls: e.target.value } : y))} aria-label={`Controls for ${z.hazard}`} />
          </div>
        ))}
        {hz.some(z => z.risk === 'high') && <div className="cf block"><i>!</i>A hazard is still high risk after controls. Talk to your supervisor and the operator before starting.</div>}
      </div></div>
      <div className="sheet"><div className="sheet-h"><h2>3. PPE</h2></div><div className="sheet-b"><div className="chips">{tp.ppe.map((p: string) => <button key={p} className={`chip ${ppe.includes(p) ? 'on' : ''}`} onClick={() => setPpe(ppe.includes(p) ? ppe.filter(x => x !== p) : [...ppe, p])}>{ppe.includes(p) ? '✓ ' : ''}{p}</button>)}</div></div></div>
      <div className="sheet"><div className="sheet-h"><h2>4. Before we start</h2>{unanswered > 0 && <button className="linkbtn small" onClick={() => setChecks(Object.fromEntries(tp.checks.map((q: string) => [q, checks[q] ?? 'yes'])))}>All yes</button>}</div><div className="sheet-b stack" style={{ gap: 6 }}>
        {tp.checks.map((q: string) => <div key={q} className={`pt-item ${checks[q] === 'no' ? 'bad' : checks[q] ? 'good' : ''}`}><span style={{ flex: 1 }}>{q}</span>{yn.map(v => <button key={v} className={`pt-btn ${checks[q] === v ? `on ${v === 'no' ? 'bad' : 'ok'}` : ''}`} onClick={() => setChecks({ ...checks, [q]: v })}>{YNL[v]}</button>)}</div>)}
        <div className="grid g2" style={{ gap: 10, marginTop: 6 }}>
          <div className="field"><label>Muster point</label><input className="input" value={muster} onChange={e => setMuster(e.target.value)} /></div>
          <div className="field"><label>Wind from</label><div className="chips">{['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map(w => <button key={w} className={`chip ${wind === w ? 'on' : ''}`} onClick={() => setWind(w)}>{w}</button>)}</div></div>
          <div className="field"><label>Nearest hospital / emergency plan</label><input className="input" value={hospital} onChange={e => setHospital(e.target.value)} placeholder="From the site ERP" /></div>
          <div className="field"><label>Permit or locate number</label><input className="input" value={permit} onChange={e => setPermit(e.target.value)} placeholder="Safe work permit, line locate ticket" /></div>
        </div>
        {x.lat != null && <div className="tiny mute">Site GPS for 911: <span className="mono">{x.lat.toFixed(5)}, {x.lon.toFixed(5)}</span> · {x.lsd}</div>}
      </div></div>
      <div className="sheet"><div className="sheet-h"><h2>5. Photos</h2><span className="tiny mute">optional: the site, the hazard, the permit</span></div><div className="sheet-b"><div className="row" style={{ flexWrap: 'wrap' }}>{photos.map((p, i) => <img key={i} src={p} alt="" className="thumb" onClick={() => setPhotos(photos.filter((_, j) => j !== i))} />)}<label className="btn ghost sm">Add photo<input type="file" accept="image/*" capture="environment" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) setPhotos([...photos, await shrink(f)].slice(0, 6)); }} /></label></div></div></div>
      <div className="sheet"><div className="sheet-h"><div><h2>6. Crew signs</h2><div className="tiny mute">Pass the phone around. Everyone working on this job signs.</div></div><span className={`pill ${signed === crew.length && crew.length ? 'green' : 'amber'}`}>{signed} of {crew.length}</span></div><div className="sheet-b"><CrewSign crew={crew} setCrew={setCrew} /></div></div>
      <div className="flha-f"><button className="btn ghost" onClick={() => history.back()}>Cancel</button><span className="sp" /><button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : `Submit hazard assessment`}</button></div>
    </div>
  );
}

// ---------------- near miss / incident / tailgate ----------------
export function NewReport({ kind }: { kind: string }) {
  const { go } = useRoute(); const { meta } = useMeta();
  const [tp, setTp] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [d, setD] = useState<any>({ what: '', could: '', immediate: '', fix: '', people: '', injury: '', treatment: '', operator_told: '', topic: '', notes: '', questions: '', anonymous: false, spill_substance: '', spill_volume: '' });
  const [severity, setSeverity] = useState('first_aid'); const [location, setLocation] = useState(''); const [when, setWhen] = useState(() => { const n = new Date(); n.setMinutes(n.getMinutes() - n.getTimezoneOffset()); return n.toISOString().slice(0, 16); });
  const [photos, setPhotos] = useState<string[]>([]); const [crew, setCrew] = useState<any[]>([]); const [people, setPeople] = useState<any[]>([]);
  useEffect(() => { templates().then(setTp).catch(e => toast(e.message)); if (kind === 'tailgate') api('/api/ops/board').then(b => setPeople(b.people.filter((p: any) => p.status === 'active'))).catch(() => {}); }, [kind]);
  if (!tp) return <Skeleton rows={6} />;
  const set = (k: string, v: any) => setD({ ...d, [k]: v });
  async function save() {
    setBusy(true);
    try {
      const pos = await where();
      const r = await submit({ client_id: crypto.randomUUID(), kind, severity, location, happened_at: kind === 'tailgate' ? '' : when, photos, crew, ...pos, data: d });
      if (r.queued) { toast('Saved on the phone. It uploads when you’re back in range.'); go(meta?.role === 'field' ? '/sheets' : '/safety'); }
      else { toast(kind === 'tailgate' ? `${r.number} saved.` : `${r.number} reported. Thank you. The office has been told.`); go(`/safety/${r.id}`); }
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="flha">
      <div className="head"><div><div className="eyebrow">{KIND[kind]}</div><h1>{kind === 'near_miss' ? 'Something almost went wrong' : kind === 'incident' ? 'Report an incident' : 'Tailgate meeting'}</h1><p>{kind === 'near_miss' ? 'Nobody got hurt, but it could have gone differently. Reporting it is how the next one gets prevented.' : kind === 'incident' ? 'Someone was hurt, equipment was damaged, or something spilled. Get the facts down while they’re fresh. Call 911 first if anyone needs it.' : 'Topic, what was said, and who was there.'}</p></div></div>
      <div className="sheet"><div className="sheet-b stack">
        {kind === 'tailgate' ? <>
          <div className="field"><label>Topic</label><input className="input" value={d.topic} onChange={e => set('topic', e.target.value)} list="sf-topics" placeholder="e.g. H2S awareness" /><datalist id="sf-topics">{tp.topics.map((x: string) => <option key={x} value={x} />)}</datalist></div>
          <div className="field"><label>What was covered</label><textarea className="input" rows={4} value={d.notes} onChange={e => set('notes', e.target.value)} /></div>
          <div className="field"><label>Questions or concerns raised</label><textarea className="input" rows={2} value={d.questions} onChange={e => set('questions', e.target.value)} /></div>
        </> : <>
          {kind === 'incident' && <div className="field"><label>What kind</label><div className="chips">{Object.entries(tp.severity).map(([k, l]: any) => <button key={k} className={`chip ${severity === k ? 'on' : ''}`} onClick={() => setSeverity(k)}>{l}</button>)}</div></div>}
          <div className="grid g2" style={{ gap: 10 }}>
            <div className="field"><label>When</label><input className="input" type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} /></div>
            <div className="field"><label>Where</label><input className="input" value={location} onChange={e => setLocation(e.target.value)} placeholder="LSD, lease road, yard" /></div>
          </div>
          <div className="field"><label>What happened</label><textarea className="input" rows={4} value={d.what} onChange={e => set('what', e.target.value)} placeholder="Plain words. What you saw, in order." /></div>
          {kind === 'near_miss' && <div className="field"><label>What could have happened</label><input className="input" value={d.could} onChange={e => set('could', e.target.value)} /></div>}
          {kind === 'incident' && <>
            <div className="field"><label>People involved or hurt</label><input className="input" value={d.people} onChange={e => set('people', e.target.value)} /></div>
            {['first_aid', 'medical_aid', 'lost_time'].includes(severity) && <div className="grid g2" style={{ gap: 10 }}><div className="field"><label>Injury</label><input className="input" value={d.injury} onChange={e => set('injury', e.target.value)} /></div><div className="field"><label>Treatment</label><input className="input" value={d.treatment} onChange={e => set('treatment', e.target.value)} placeholder="First aid on site, clinic, hospital" /></div></div>}
            {severity === 'spill' && <div className="grid g2" style={{ gap: 10 }}><div className="field"><label>Substance</label><input className="input" value={d.spill_substance} onChange={e => set('spill_substance', e.target.value)} placeholder="Produced water, crude, emulsion" /></div><div className="field"><label>Roughly how much</label><input className="input" value={d.spill_volume} onChange={e => set('spill_volume', e.target.value)} placeholder="e.g. 0.5 m³" /></div></div>}
            {severity === 'spill' && <div className="cf warn"><i>!</i>Tell the operator right away. Releases on a licensed site may have to be reported to the AER; the operator usually files it.</div>}
            <div className="field"><label>Operator / customer told?</label><div className="chips">{yn.slice(0, 2).map(v => <button key={v} className={`chip ${d.operator_told === v ? 'on' : ''}`} onClick={() => set('operator_told', v)}>{YNL[v]}</button>)}</div></div>
          </>}
          <div className="field"><label>What you did right away</label><input className="input" value={d.immediate} onChange={e => set('immediate', e.target.value)} placeholder="Stopped work, first aid, cleaned up" /></div>
          <div className="field"><label>How do we stop it happening again?</label><input className="input" value={d.fix} onChange={e => set('fix', e.target.value)} placeholder="Your idea counts" /></div>
          {kind === 'near_miss' && <label className="row small"><input type="checkbox" checked={d.anonymous} onChange={e => set('anonymous', e.target.checked)} /> Don’t put my name on it</label>}
          <div className="field"><label>Photos</label><div className="row" style={{ flexWrap: 'wrap' }}>{photos.map((p, i) => <img key={i} src={p} alt="" className="thumb" onClick={() => setPhotos(photos.filter((_, j) => j !== i))} />)}<label className="btn ghost sm">Add photo<input type="file" accept="image/*" capture="environment" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) setPhotos([...photos, await shrink(f)].slice(0, 6)); }} /></label></div></div>
        </>}
      </div></div>
      {kind === 'tailgate' && <div className="sheet"><div className="sheet-h"><div><h2>Who was there</h2><div className="tiny mute">Tap to add, then each person signs.</div></div><span className="pill">{crew.filter(c => c.signature).length} signed</span></div><div className="sheet-b stack">
        <div className="chips">{people.map(p => { const on = crew.some(c => c.person_id === p.id); return <button key={p.id} className={`chip ${on ? 'on' : ''}`} onClick={() => setCrew(on ? crew.filter(c => c.person_id !== p.id) : [...crew, { person_id: p.id, name: p.name, signature: '' }])}>{on ? '✓ ' : ''}{p.name}</button>; })}</div>
        {crew.length > 0 && <CrewSign key={crew.length} crew={crew} setCrew={setCrew} />}
      </div></div>}
      <div className="flha-f"><button className="btn ghost" onClick={() => history.back()}>Cancel</button><span className="sp" /><button className={`btn ${kind === 'incident' ? 'danger' : ''}`} disabled={busy} onClick={save}>{busy ? 'Sending…' : kind === 'tailgate' ? 'Save meeting' : 'Send report'}</button></div>
    </div>
  );
}

// ---------------- one form ----------------
export function SafetyPage({ id, portal }: { id: string; portal?: boolean }) {
  const [f, setF] = useState<any>(null); const [err, setErr] = useState('');
  const [note, setNote] = useState(''); const [root, setRoot] = useState(''); const [act, setAct] = useState({ what: '', owner: '', due_date: '' }); const [signing, setSigning] = useState(false); const [me, setMe] = useState({ name: '', signature: '' });
  const { meta } = useMeta();
  const base = portal ? '/api/ops/portal/safety' : '/api/ops/safety';
  const load = () => api(`${base}/${id}`).then(x => { setF(x); setNote(x.review_note ?? ''); setRoot(x.data?.root_cause ?? ''); }).catch(e => setErr(e.message));
  useEffect(() => { load(); }, [id]);
  if (err) return <div className="sheet empty">{err}</div>;
  if (!f) return <Skeleton rows={8} />;
  const incident = ['near_miss', 'incident'].includes(f.kind);
  async function review(status?: string) { try { await api(`/api/ops/safety/${f.id}/review`, { method: 'POST', json: { note, root_cause: root, status } }); toast('Saved.'); load(); } catch (e: any) { toast(e.message); } }
  const D = f.data ?? {};
  const row = (label: string, v: any) => v ? <><dt>{label}</dt><dd>{v}</dd></> : null;
  return (
    <div className="flha sf-view">
      <div className="head">
        <div><div className="eyebrow">{f.kind === 'incident' ? `Incident · ${f.severity_label}` : f.kind_label}</div><h1 className="mono">{f.number}</h1><p>{f.job_number ? <>{portal ? f.job_number : <Link to={`/jobs/${f.job_id}`}>{f.job_number}</Link>} · {f.customer} · </> : null}{[f.lsd || f.location, f.unit_no].filter(Boolean).join(' · ')}{f.lsd || f.location || f.unit_no ? ' · ' : ''}{short(f.form_date)}{f.happened_at ? ` at ${f.happened_at.slice(11)}` : ''}</p></div>
        <div className="row noprint"><span className={`pill ${TONE[f.status] ?? ''}`}>{STATUS[f.status] ?? f.status}</span><button className="btn ghost sm" onClick={() => print()}>Print / PDF</button></div>
      </div>
      {f.kind === 'flha' && <>
        <div className="sheet"><div className="sheet-h"><h2>Task</h2><span className="tiny mute">by {f.author}</span></div><div className="sheet-b">{D.task || '—'}</div></div>
        <div className="sheet"><div className="sheet-h"><h2>Hazards and controls</h2></div><table className="log cards"><thead><tr><th>Hazard</th><th>Controls</th><th>Risk after</th></tr></thead><tbody>{f.hazards.map((h: any) => <tr key={h.hazard}><td><b>{h.hazard}</b></td><td className="small">{h.controls}</td><td><span className={`pill ${h.risk === 'high' ? 'red' : h.risk === 'medium' ? 'amber' : 'green'}`}>{h.risk}</span></td></tr>)}</tbody></table></div>
        <div className="sheet"><div className="sheet-h"><h2>PPE and checks</h2></div><div className="sheet-b stack">
          <div className="chips">{(D.ppe ?? []).map((p: string) => <span key={p} className="pill">{p}</span>)}</div>
          <dl className="facts">{Object.entries(D.checks ?? {}).map(([q, v]: any) => <Fragment key={q}><dt className="small" style={{ fontWeight: 400 }}>{q}</dt><dd><span className={`pill ${v === 'no' ? 'red' : v === 'yes' ? 'green' : ''}`}>{YNL[v] ?? v}</span></dd></Fragment>)}{row('Muster point', D.muster)}{row('Wind from', D.wind)}{row('Emergency plan', D.hospital)}{row('Permit / locate', D.permit)}{f.lat != null && row('Signed at', <span className="mono small">{Number(f.lat).toFixed(5)}, {Number(f.lon).toFixed(5)}</span>)}</dl>
        </div></div>
      </>}
      {f.kind === 'tailgate' && <div className="sheet"><div className="sheet-h"><h2>{D.topic}</h2><span className="tiny mute">led by {f.author}</span></div><div className="sheet-b stack"><div style={{ whiteSpace: 'pre-wrap' }}>{D.notes}</div>{D.questions && <div className="small"><b>Raised:</b> {D.questions}</div>}</div></div>}
      {incident && <div className="sheet"><div className="sheet-h"><h2>What happened</h2><span className="tiny mute">reported by {f.author}</span></div><div className="sheet-b stack">
        <div style={{ whiteSpace: 'pre-wrap' }}>{D.what}</div>
        <dl className="facts">{row('Could have', D.could)}{row('People', D.people)}{row('Injury', D.injury)}{row('Treatment', D.treatment)}{row('Substance', D.spill_substance)}{row('Volume', D.spill_volume)}{row('Operator told', D.operator_told ? YNL[D.operator_told] : '')}{row('Done right away', D.immediate)}{row('Suggested fix', D.fix)}{!portal && row('Root cause', D.root_cause)}</dl>
      </div></div>}
      {f.photos.length > 0 && <div className="sheet"><div className="sheet-h"><h2>Photos</h2></div><div className="sheet-b row" style={{ flexWrap: 'wrap' }}>{f.photos.map((p: any) => <a key={p.id} href={p.data} target="_blank" rel="noreferrer"><img src={p.data} alt="" className="thumb lg" /></a>)}</div></div>}
      {f.kind !== 'near_miss' && f.kind !== 'incident' && <div className="sheet"><div className="sheet-h"><h2>Signed by</h2><span className="pill">{f.crew.filter((c: any) => c.signature).length}</span></div><div className="sheet-b sig-grid">{f.crew.map((c: any, i: number) => <div key={i} className="sig-cell">{c.signature ? <img src={c.signature} alt={`Signature of ${c.name}`} /> : <div className="tiny mute" style={{ height: 48 }}>Not signed yet</div>}<b className="small">{c.name}</b><span className="tiny mute">{c.signed_at ? new Date(c.signed_at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</span></div>)}</div>
        {!portal && <div className="sheet-b noprint" style={{ borderTop: '1px solid var(--rule-2)' }}>{signing ? <div className="stack"><input className="input sm" placeholder="Your name" value={me.name} onChange={e => setMe({ ...me, name: e.target.value })} /><SignaturePad onChange={s => setMe(m => ({ ...m, signature: s }))} /><div className="row"><button className="btn sm" disabled={!me.name.trim() || !me.signature} onClick={async () => { try { await api(`/api/ops/safety/${f.id}/sign`, { method: 'POST', json: me }); toast('Signed.'); setSigning(false); load(); } catch (e: any) { toast(e.message); } }}>Add signature</button><button className="btn ghost sm" onClick={() => setSigning(false)}>Cancel</button></div></div> : <button className="btn ghost sm" onClick={() => setSigning(true)}>Arrived later? Sign this</button>}</div>}
      </div>}
      {!portal && (incident || f.actions.length > 0) && <div className="sheet"><div className="sheet-h"><div><h2>Corrective actions</h2><div className="tiny mute">What changes so it doesn’t happen again, who does it, by when.</div></div></div>
        {f.actions.length > 0 && <table className="log cards"><tbody>{f.actions.map((a: any) => <tr key={a.id}><td style={{ width: 28 }}>{f.can_review ? <input type="checkbox" checked={!!a.done_at} aria-label={`Done: ${a.what}`} onChange={async e => { await api(`/api/ops/safety/actions/${a.id}`, { method: 'PATCH', json: { done: e.target.checked } }); load(); }} /> : a.done_at ? '✓' : ''}</td><td className={a.done_at ? 'mute' : ''} style={a.done_at ? { textDecoration: 'line-through' } : {}}>{a.what}</td><td className="small">{a.owner}</td><td className="small">{a.done_at ? `Done ${short(a.done_at.slice(0, 10))}` : a.due_date ? `Due ${short(a.due_date)}` : ''}</td></tr>)}</tbody></table>}
        {f.can_review && f.status !== 'closed' && <div className="sheet-b row noprint" style={{ flexWrap: 'wrap', borderTop: f.actions.length ? '1px solid var(--rule-2)' : 0 }}><input className="input sm" style={{ flex: 2, minWidth: 180 }} placeholder="Fix, e.g. add a speed sign at the corner" value={act.what} onChange={e => setAct({ ...act, what: e.target.value })} /><input className="input sm" style={{ flex: 1, minWidth: 110 }} placeholder="Who" value={act.owner} onChange={e => setAct({ ...act, owner: e.target.value })} /><input className="input sm sf-act-date" type="date" value={act.due_date} onChange={e => setAct({ ...act, due_date: e.target.value })} aria-label="Due date" /><button className="btn ghost sm" disabled={!act.what.trim()} onClick={async () => { try { await api(`/api/ops/safety/${f.id}/actions`, { method: 'POST', json: act }); setAct({ what: '', owner: '', due_date: '' }); load(); } catch (e: any) { toast(e.message); } }}>Add</button></div>}
      </div>}
      {!portal && f.can_review && <div className="sheet noprint"><div className="sheet-h"><h2>Supervisor review</h2>{f.reviewed_by && <span className="tiny mute">{f.reviewed_by} · {new Date(f.reviewed_at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}</span>}</div><div className="sheet-b stack">
        {incident && <div className="field"><label>Root cause</label><textarea className="input" rows={2} value={root} onChange={e => setRoot(e.target.value)} placeholder="Why it happened, not just what" /></div>}
        <div className="field"><label>Note</label><textarea className="input" rows={2} value={note} onChange={e => setNote(e.target.value)} /></div>
        <label className="row small"><input type="checkbox" checked={!!f.share_customer} onChange={async e => { await api(`/api/ops/safety/${f.id}/review`, { method: 'POST', json: { note, root_cause: root, status: f.status, share_customer: e.target.checked } }); load(); }} /> {f.customer ? `${f.customer} can see this in their portal` : 'Share with the customer (when it’s on their job)'}</label>
        <div className="row">{incident ? <><button className="btn ghost sm" onClick={() => review('investigating')}>Save</button><button className="btn sm" onClick={() => review('closed')}>Close it</button></> : <button className="btn sm" onClick={() => review()}>{f.status === 'reviewed' ? 'Save note' : 'Mark reviewed'}</button>}</div>
      </div></div>}
      {portal && f.review_note && <div className="sheet"><div className="sheet-b small">{f.review_note}</div></div>}
      {meta?.role === 'field' && <div className="noprint" style={{ marginTop: 12 }}><Link to="/sheets" className="btn ghost">Back to My day</Link></div>}
    </div>
  );
}

// ---------------- Home card and portal list ----------------
export function SafetyCard({ s }: { s: any }) {
  if (!s) return null;
  return (
    <div className="sheet">
      <div className="sheet-h"><h2><Link to="/safety">Safety</Link></h2>{s.journeys.overdue.length ? <span className="pill red">{s.journeys.overdue.length} overdue</span> : <span className="pill green">{s.journeys.out} on the road</span>}</div>
      <div className="sheet-b stack" style={{ gap: 8 }}>
        {s.journeys.overdue.map((o: any) => <Link key={o.id} to="/safety/journeys" className="cf block"><i>!</i><span><b>{o.name}</b> is {o.minutes} min past check-in · {o.to}</span></Link>)}
        <div className="row small"><span>Hazard assessments, 30 days</span><span className="sp" /><b>{s.flhaRate30 ?? '–'}{s.flhaRate30 != null && '%'}</b></div>
        <div className="row small"><span>Working today without one</span><span className="sp" /><b style={s.missingFlha.length ? { color: 'var(--amber)' } : {}}>{s.missingFlha.length}</b></div>
        <div className="row small"><span>Open near misses / incidents</span><span className="sp" /><b>{s.openReports.length}</b></div>
        <div className="row small"><span>Days since a recordable</span><span className="sp" /><b>{s.daysSinceRecordable ?? '—'}</b></div>
      </div>
    </div>
  );
}
export function PortalSafety() {
  const [d, setD] = useState<any>(null); const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api('/api/ops/portal/safety').then(setD).catch(() => setD({ forms: [] })); }, []);
  if (!d || !d.forms.length) return null;
  if (open) return <><button className="linkbtn small" onClick={() => setOpen(null)}>‹ All safety records</button><SafetyPage id={open} portal /></>;
  return (
    <div className="sheet" style={{ marginTop: 16 }}>
      <div className="sheet-h"><div><h2>Safety on your sites</h2><div className="tiny mute">Hazard assessments signed by the crew before work started.</div></div></div>
      <table className="log cards dense"><tbody>{d.forms.slice(0, 12).map((x: any) => <tr key={x.id} className="click" onClick={() => setOpen(x.id)}><td><b className="mono">{x.number}</b><div className="tiny mute">{x.kind === 'incident' ? x.severity_label : x.kind_label}</div></td><td className="small">{x.job_number} {x.lsd && <span className="mono mute">{x.lsd}</span>}</td><td className="small">{short(x.form_date)}</td><td className="small">{x.kind === 'incident' ? '' : `${x.signed} signed`}</td></tr>)}</tbody></table>
    </div>
  );
}
