// Roads and LSDs: find any legal subdivision's GPS point (official Alberta Township System grid), and road
// conditions, roadwork, closures and highway cameras from Alberta 511 along each truck's route today.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { Link, toast, Skeleton } from '../ui';
import { useMeta, can } from '../ops';

export function RoadList({ r, compact }: { r: any; compact?: boolean }) {
  const bad = r.conditions.filter((c: any) => c.bad);
  const show = compact ? bad.slice(0, 4) : bad;
  const clear = r.conditions.filter((c: any) => !c.bad);
  return (
    <div className="roads">
      {clear.length > 0 && <div className="road"><span className="road-c">{clear[0].condition}</span><span className="small">{[...new Set(clear.map((c: any) => c.road))].join(', ')}</span></div>}
      {show.map((c: any, i: number) => <div key={i} className={`road ${c.bad ? 'bad' : ''}`}><span className="road-c">{c.condition}{c.also ? `, ${c.also}` : ''}</span><span className="small"><b>{c.road}</b> {c.where}</span>{c.visibility && c.visibility !== 'Good' && <span className="tiny mute">Visibility {c.visibility}</span>}</div>)}
      {r.events.slice(0, compact ? 2 : 8).map((e: any, i: number) => <div key={'e' + i} className="road rev"><span className="road-c">{String(e.type).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (x: string) => x.toUpperCase())}</span><span className="small">{e.details || e.what}</span></div>)}
      {!compact && r.cameras.length > 0 && <div className="small" style={{ marginTop: 6 }}>Cameras: {r.cameras.map((c: any, i: number) => <span key={i}>{i ? ' · ' : ''}<a href={c.url} target="_blank" rel="noreferrer">{c.where}</a></span>)}</div>}
      {r.conditions.length === 0 && r.events.length === 0 && <div className="small mute">No reports on this route.</div>}
      <div className="tiny mute" style={{ marginTop: 4 }}>Alberta 511 · updated {r.conditions[0]?.updated ?? 'today'}</div>
    </div>
  );
}

/** For a job page / crew sheet stop. */
export function RoadReport({ jobId, compact }: { jobId: string; compact?: boolean }) {
  const [r, setR] = useState<any>(null); const [err, setErr] = useState('');
  useEffect(() => { api(`/api/ops/roads/report?job=${jobId}`).then(setR).catch(e => setErr(e.message)); }, [jobId]);
  if (err) return compact ? null : <div className="sheet"><div className="sheet-h"><h2>Road report</h2></div><div className="sheet-b small mute">{err}</div></div>;
  if (!r) return compact ? null : <div className="sheet"><div className="sheet-h"><h2>Road report</h2></div><Skeleton rows={2} /></div>;
  if (compact) return <div className={`road-mini ${r.alerts ? 'bad' : ''}`}><b>Roads:</b> {r.alerts ? `${r.alerts} alert${r.alerts > 1 ? 's' : ''}` : r.worst ?? 'no reports'}<RoadList r={r} compact /></div>;
  return <div className="sheet"><div className="sheet-h"><div><h2>Road report</h2><div className="tiny mute">{r.from} → {r.to}</div></div>{r.alerts > 0 ? <span className="pill amber">{r.alerts} alert{r.alerts > 1 ? 's' : ''}</span> : <span className="pill green">Clear</span>}</div><div className="sheet-b"><RoadList r={r} /></div></div>;
}

export default function Roads() {
  const { meta } = useMeta();
  const [q, setQ] = useState(''); const [hit, setHit] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [today, setToday] = useState<any>(null);
  useEffect(() => { api('/api/ops/roads/report').then(setToday).catch(e => setToday({ routes: [], error: e.message })); }, []);
  async function find(v = q) { if (!v.trim()) return; setBusy(true); try { setHit(await api(`/api/ops/roads/lsd?q=${encodeURIComponent(v)}`)); } catch (e: any) { toast(e.message); setHit(null); } finally { setBusy(false); } }
  if (!meta) return null;
  return (
    <>
      <div className="head"><div><h1>Roads and LSDs</h1><p>Find the GPS point for any LSD, and see road conditions, roadwork and closures on every route your trucks drive today.</p></div>{can(meta, 'customers.write') && <button className="btn ghost sm" onClick={async () => { try { const r = await api('/api/ops/roads/lsd/backfill', { method: 'POST' }); toast(`${r.filled} site${r.filled === 1 ? '' : 's'} got GPS from their LSD.`); } catch (e: any) { toast(e.message); } }}>Fill in missing site GPS</button>}</div>
      <div className="sheet" style={{ marginBottom: 14 }}>
        <div className="sheet-h"><h2>LSD finder</h2><span className="tiny mute">Government of Alberta township grid (ATS v4.1)</span></div>
        <div className="sheet-b stack" style={{ gap: 12 }}>
          <div className="row"><input className="input" style={{ maxWidth: 340 }} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && find()} placeholder="10-09-053-13W5, NE-09-053-13W5 or a UWI" inputMode="text" autoCapitalize="characters" /><button className="btn" disabled={busy || !q.trim()} onClick={() => find()}>{busy ? 'Finding…' : 'Find'}</button></div>
          {hit && <div className="lsd-hit">
            <div><div className="eyebrow">LSD</div><b className="mono" style={{ fontSize: 20 }}>{hit.lsd}</b></div>
            <div><div className="eyebrow">GPS (centre)</div><b className="mono">{hit.lat.toFixed(5)}, {hit.lon.toFixed(5)}</b> <button className="linkbtn tiny" onClick={() => { navigator.clipboard.writeText(`${hit.lat.toFixed(5)}, ${hit.lon.toFixed(5)}`); toast('Copied.'); }}>Copy</button></div>
            <div className="row" style={{ flexWrap: 'wrap' }}><a className="btn sm" href={hit.directions} target="_blank" rel="noreferrer">Directions</a><a className="btn ghost sm" href={`https://www.google.com/maps/search/?api=1&query=${hit.lat},${hit.lon}`} target="_blank" rel="noreferrer">Satellite</a></div>
            <img className="lsd-sat" src={`/api/sat?lat=${hit.lat}&lon=${hit.lon}`} alt="Satellite view" onError={e => ((e.target as HTMLImageElement).style.display = 'none')} />
            {hit.sites.length > 0 && <div className="small">Your sites here: {hit.sites.map((s: any) => <Link key={s.id} to={`/customers/${s.customer_id}`}>{s.customer} · {s.name}</Link>)}</div>}
            {hit.facilities.length > 0 && <div className="small mute">Facilities nearby: {hit.facilities.slice(0, 4).map((f: any) => `${f.name} (${f.lsd})`).join(' · ')}</div>}
          </div>}
        </div>
      </div>
      <div className="sheet">
        <div className="sheet-h"><div><h2>Today’s routes</h2><div className="tiny mute">Yard to site for every truck booked today · Alberta 511, the same source as AMA road reports</div></div></div>
        {!today ? <Skeleton rows={5} /> : today.routes.length === 0 ? <div className="empty small">{today.error || 'No booked jobs with a site location today.'}</div> : today.routes.map((r: any) => (
          <div key={r.job_id} className="route">
            <div className="row" style={{ gap: 8 }}><Link to={`/jobs/${r.job_id}`}><b className="mono">{r.number}</b></Link><span className="small">{r.customer}</span><span className="tiny mute">{r.yard} → <span className="mono">{r.lsd}</span></span><span className="sp" />{r.alerts > 0 ? <span className="pill amber">{r.alerts} alert{r.alerts > 1 ? 's' : ''}</span> : <span className="pill green">{r.worst ?? 'Clear'}</span>}</div>
            <RoadList r={r} compact />
          </div>
        ))}
      </div>
    </>
  );
}
