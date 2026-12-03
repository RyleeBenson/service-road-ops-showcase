import { useEffect, useRef, useState } from 'react';
import { api, mins, title, when } from '../api';
import { makeMap, COLORS, maplibregl } from '../map';
import { Link, useRoute, Skeleton, toast, Icon } from '../ui';

export function Reports() {
  const [rows, setRows] = useState<any[] | null>(null);
  const { go } = useRoute();
  useEffect(() => { api('/api/reports').then(d => setRows(d.reports)); }, []);
  return (
    <>
      <div className="head"><div><h1>Reports</h1></div><Link to="/dispatch" className="btn">{Icon.ask} New dispatch</Link></div>
      <div className="sheet">{!rows ? <Skeleton rows={6} /> : rows.length === 0 ? <div className="empty">No reports yet.</div> : (
        <table className="log cards"><thead><tr><th>Report</th><th className="n">When</th><th className="n">AI cost</th></tr></thead>
          <tbody>{rows.map(r => <tr key={r.id} className="click" onClick={() => go(`/r/${r.id}`)}><td><div>{r.title}</div><div className="tiny mute">{r.question.slice(0, 140)}</div></td><td className="n small mute">{when(r.created_at)}</td><td className="n small mute">${r.cost_usd.toFixed(3)}</td></tr>)}</tbody></table>)}
      </div>
    </>
  );
}

export default function ReportPage({ id }: { id: string }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [to, setTo] = useState('');
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => { api(`/api/reports/${id}`).then(setD).catch(e => setErr(e.message)); }, [id]);

  const r = d?.report;
  const evNum = new Map<string, number>((d?.evidence ?? []).map((e: any, i: number) => [e.id, i + 1]));
  const Cite = ({ ids }: { ids: string[] }) => <>{ids.map(i => evNum.get(i)).filter(Boolean).map(n => <a key={n} href={`#ev-${n}`}><sup className="cite">[{n}]</sup></a>)}</>;

  useEffect(() => {
    if (!r || !el.current) return;
    const map = makeMap(el.current, 'hybrid');
    map.on('load', () => {
      const b = new maplibregl.LngLatBounds();
      if (r.route?.geometry?.length) {
        map.addSource('route', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: r.route.geometry } } });
        map.addLayer({ id: 'route-casing', type: 'line', source: 'route', paint: { 'line-color': '#1d1b16', 'line-width': 7, 'line-opacity': .5 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
        map.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': COLORS.route, 'line-width': 4 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
        r.route.geometry.forEach((c: [number, number]) => b.extend(c));
      }
      r.stops.forEach((s: any, i: number) => {
        const m = document.createElement('div');
        m.style.cssText = 'width:26px;height:26px;border-radius:50%;background:#1d1b16;color:#fffdf8;display:grid;place-items:center;font:700 12px -apple-system,sans-serif;border:2px solid #e8a33a;box-shadow:0 2px 6px rgba(0,0,0,.3)';
        m.textContent = String(i + 1);
        new maplibregl.Marker({ element: m }).setLngLat([s.lon, s.lat]).setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(`<b>${s.name.replace(/</g, '&lt;')}</b>${(s.lsd ?? '').replace(/</g, '&lt;')}`)).addTo(map);
        b.extend([s.lon, s.lat]);
      });
      if (r.origin) {
        const o = document.createElement('div'); o.style.cssText = 'width:14px;height:14px;border-radius:3px;background:#34628a;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)';
        new maplibregl.Marker({ element: o }).setLngLat([r.origin.lon, r.origin.lat]).addTo(map); b.extend([r.origin.lon, r.origin.lat]);
      }
      if (!b.isEmpty()) map.fitBounds(b, { padding: 50, maxZoom: 12, duration: 0 });
    });
    return () => map.remove();
  }, [r]);

  async function send() {
    const list = to.split(/[,\s]+/).filter(Boolean);
    if (!list.length) return;
    try { const res = await api(`/api/reports/${id}/send`, { method: 'POST', json: { to: list } }); toast(`Sent to ${res.sent.join(', ')}`); setTo(''); }
    catch (e) { toast((e as Error).message); }
  }

  if (err) return <div className="empty"><h1>Couldn't open that report</h1><p>{err}</p></div>;
  if (!r) return <Skeleton rows={10} />;
  const gmapsAll = r.stops.length ? `https://www.google.com/maps/dir/?api=1${r.origin ? `&origin=${r.origin.lat},${r.origin.lon}` : ''}&destination=${r.origin ? `${r.origin.lat},${r.origin.lon}` : `${r.stops.at(-1).lat},${r.stops.at(-1).lon}`}&waypoints=${r.stops.map((s: any) => `${s.lat},${s.lon}`).join('|')}` : '';

  return (
    <>
      <div className="head">
        <div style={{ maxWidth: 760 }}>
          <Link to="/reports" className="small mute">← Reports</Link>
          <h1 style={{ marginTop: 6 }}>{r.title}</h1>
          <p style={{ color: 'var(--ink-2)' }}>{r.summary}</p>
          <div className="row wrap small mute" style={{ marginTop: 8 }}>
            {r.route && <span className="pill amber">{r.stops.length} stops · {r.route.totalKm} km · {mins(r.route.totalMinutes)} driving</span>}
            <span className="pill">{d.evidence.length} cited records</span>
            {r.unverified.length > 0 && <span className="pill red">{r.unverified.length} unverified claims removed</span>}
            <span>{when(r.generated_at)} · AI cost ${r.models.usd.toFixed(3)}</span>
          </div>
        </div>
        <div className="row wrap">
          {gmapsAll && <a className="btn" href={gmapsAll} target="_blank" rel="noreferrer">{Icon.pin} Open route in Maps</a>}
        </div>
      </div>

      <div className="mapwrap" style={{ height: 380, minHeight: 300, marginBottom: 14 }}><div ref={el} style={{ position: 'absolute', inset: 0 }} /></div>

      <div className="grid report-grid">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Recommended order</h2>{r.route && <span className="tiny mute">from {r.route.origin.label} · round trip · Azure Maps truck routing</span>}</div>
            {r.stops.length === 0 && <div className="empty small">No stops: this was a research question, or nothing in the data had a verified location.</div>}
            {r.stops.map((s: any, i: number) => {
              const leg = r.route?.legs?.[i];
              return (
                <div key={s.evidence}>
                  {leg && <div className="leg" style={{ paddingTop: 10 }}>↓ {leg.km} km · {mins(leg.minutes)}</div>}
                  <div className="stop">
                    <div className="num">{i + 1}</div>
                    <div className="stack" style={{ gap: 6 }}>
                      <div><b>{s.name}</b><div className="small mute">{title(s.operator ?? '')} · <span className="mono">{s.lsd}</span></div></div>
                      <div>{s.why}<Cite ids={s.cites} /></div>
                      {s.contacts.length ? s.contacts.map((c: any) => (
                        <div className="contact" key={c.cite}>{Icon.phone}<div className="sp"><b>{c.name}</b> <span className="mute">{c.role}</span><Cite ids={[c.cite]} /><div className="tiny">{c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>} {c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}</div></div></div>
                      )) : <div className="tiny faint">No contact on file for this site yet.</div>}
                      <div className="row wrap"><a className="btn sm" href={`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}`} target="_blank" rel="noreferrer">Navigate</a><span className="tiny mono mute">{s.lat.toFixed(5)}, {s.lon.toFixed(5)}</span></div>
                    </div>
                    <div className="pic"><img src={`/api/sat?lat=${s.lat}&lon=${s.lon}&z=16`} alt={`Satellite view of ${s.name}`} loading="lazy" /></div>
                  </div>
                </div>
              );
            })}
            {r.route?.legs?.length > r.stops.length && <div className="leg" style={{ padding: '6px 16px 14px 64px' }}>↓ {r.route.legs.at(-1).km} km · {mins(r.route.legs.at(-1).minutes)} back to {r.route.origin.label}</div>}
          </div>
          {r.findings.length > 0 && <div className="sheet"><div className="sheet-h"><h2>Findings</h2></div><ul className="sheet-b" style={{ margin: 0, paddingLeft: 34, display: 'grid', gap: 8 }}>{r.findings.map((f: any, i: number) => <li key={i}>{f.text}<Cite ids={f.cites} /></li>)}</ul></div>}
          {r.next_actions.length > 0 && <div className="sheet"><div className="sheet-h"><h2>Next actions</h2></div><ul className="sheet-b" style={{ margin: 0, paddingLeft: 34, display: 'grid', gap: 8 }}>{r.next_actions.map((f: any, i: number) => <li key={i}>{f.text}<Cite ids={f.cites} /></li>)}</ul></div>}
        </div>

        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet"><div className="sheet-h"><h2>Send to a teammate</h2></div>
            <div className="sheet-b stack"><input className="input" placeholder="name@company.com" value={to} onChange={e => setTo(e.target.value)} /><button className="btn ghost" onClick={send}>{Icon.send} Email + notify</button><div className="tiny faint">They need to have signed up first.</div></div>
          </div>
          {(r.gaps.length > 0 || r.unverified.length > 0) && (
            <div className="sheet"><div className="sheet-h"><h2>Not in the data</h2></div>
              <div className="sheet-b stack small">
                {r.gaps.map((g: string, i: number) => <div key={i} className="mute">• {g}</div>)}
                {r.unverified.map((g: string, i: number) => <div key={'u' + i} style={{ color: 'var(--red)' }}>✕ Removed (no evidence): {g}</div>)}
              </div>
            </div>
          )}
          <div className="sheet"><div className="sheet-h"><h2>Evidence</h2><span className="tiny mute">{d.evidence.length} records</span></div>
            <ol className="sheet-b evid" style={{ margin: 0, paddingLeft: 34 }}>
              {d.evidence.map((e: any, i: number) => (
                <li key={e.id} id={`ev-${i + 1}`}><div>{e.label}</div><div className="tiny mute">{e.url ? <a href={e.url} target="_blank" rel="noreferrer">{e.source}</a> : e.source} · <span className="mono">{e.id}</span></div></li>
              ))}
            </ol>
          </div>
          <div className="tiny faint" style={{ padding: '0 4px' }}>Request: "{r.question}"<br />Models: {r.models.calls.map((c: any) => c.model).join(' → ')} · {r.models.calls.reduce((a: number, c: any) => a + c.in + c.out, 0).toLocaleString()} tokens</div>
        </div>
      </div>
    </>
  );
}
