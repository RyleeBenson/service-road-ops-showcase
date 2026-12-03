// Facilities: browse every Petrinex facility in Alberta on a map, like browsing listings. Pick one for its whole page
// (operator, drilling nearby, whether we work there and who to call, who else is visiting), ask the AI about it,
// and build a site-visit route for any day with the best driving order.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { makeMap, setBase, maplibregl, type Base } from '../map';
import { toast, useRoute, Icon } from '../ui';
import { openAsk } from '../ask';

interface Fac { id: string; name: string; operator: string; operator_name: string; type: string; subtype?: string; status: string; lsd: string; lat: number; lon: number; planned: { who: string; day: string }[] }
const COPPER = '#b8743f';
const fmtDay = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
const todayStr = () => new Date().toLocaleDateString('en-CA');
const gmaps = (stops: { lat: number; lon: number }[]) => `https://www.google.com/maps/dir/${stops.map(s => `${s.lat},${s.lon}`).join('/')}`;

export default function Sites() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [base, setB] = useState<Base>('hybrid');
  const [list, setList] = useState<Fac[]>([]);
  const [zoomedOut, setZoomedOut] = useState(true);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<'browse' | 'route'>('browse');
  const [day, setDay] = useState(todayStr());
  const [route, setRoute] = useState<any>(null);
  const [plan, setPlan] = useState<any>(null);
  const [onlyActive, setOnlyActive] = useState(true);

  const shown = useMemo(() => list.filter(f => !onlyActive || /^active/i.test(f.status)), [list, onlyActive]);

  // map
  useEffect(() => {
    const map = makeMap(el.current!, 'hybrid', [-115.2, 53.4], 8.6);
    mapRef.current = map;
    map.on('load', () => {
      map.addSource('fac', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'fac', type: 'circle', source: 'fac', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 4, 13, 9],
        'circle-color': ['case', ['get', 'planned'], COPPER, '#ffffff'],
        'circle-stroke-color': ['case', ['get', 'sel'], '#111', COPPER], 'circle-stroke-width': ['case', ['get', 'sel'], 3, 1.6] } });
      map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': COPPER, 'line-width': 4, 'line-opacity': 0.9 } });
      map.on('click', 'fac', (e: any) => setSel(e.features[0].properties.id));
      map.on('mouseenter', 'fac', () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', 'fac', () => (map.getCanvas().style.cursor = ''));
      const load = async () => {
        if (map.getZoom() < 8.2) { setZoomedOut(true); setList([]); return; }
        setZoomedOut(false);
        const b = map.getBounds();
        try { const d = await api(`/api/ops/sites?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`); setList(d.facilities); } catch (e: any) { toast(e.message); }
      };
      map.on('moveend', load); load();
    });
    return () => map.remove();
  }, []);
  useEffect(() => { const m = mapRef.current; if (m?.isStyleLoaded()) setBase(m, base); }, [base]);
  useEffect(() => {
    const src = mapRef.current?.getSource('fac') as maplibregl.GeoJSONSource | undefined; if (!src) return;
    src.setData({ type: 'FeatureCollection', features: shown.map(f => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [f.lon, f.lat] }, properties: { id: f.id, planned: f.planned.length > 0, sel: f.id === sel } })) } as any);
  }, [shown, sel]);

  // search: jump the map to the results
  async function search(e: React.FormEvent) {
    e.preventDefault(); if (!q.trim()) return;
    try {
      const d = await api(`/api/ops/sites?q=${encodeURIComponent(q.trim())}`);
      if (!d.facilities.length) { toast('No facility matches that. Try a name, operator, LSD or facility ID.'); return; }
      setList(d.facilities); setZoomedOut(false);
      const b = new maplibregl.LngLatBounds(); d.facilities.forEach((f: Fac) => b.extend([f.lon, f.lat]));
      mapRef.current?.fitBounds(b, { padding: 60, maxZoom: 13 });
    } catch (err: any) { toast(err.message); }
  }

  // route
  const loadRoute = () => api(`/api/ops/sites/route?day=${day}`).then(setRoute).catch(() => {});
  useEffect(() => { loadRoute(); setPlan(null); }, [day]);
  useEffect(() => {
    const src = mapRef.current?.getSource('route') as maplibregl.GeoJSONSource | undefined; if (!src) return;
    src.setData({ type: 'FeatureCollection', features: plan?.geometry ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: plan.geometry }, properties: {} }] : [] } as any);
  }, [plan]);
  async function addToRoute(id: string, d = day) {
    try { await api('/api/ops/sites/route', { method: 'POST', json: { facility_id: id, day: d } }); toast(`Added to your route for ${fmtDay(d)}.`); if (d === day) loadRoute(); setPlan(null); } catch (e: any) { toast(e.message); }
  }
  async function remove(id: string) { await api(`/api/ops/sites/route/${id}`, { method: 'DELETE' }).catch(e => toast(e.message)); loadRoute(); setPlan(null); }
  async function optimize() {
    try { const p = await api('/api/ops/sites/route/optimize', { method: 'POST', json: { day } }); setPlan(p); loadRoute(); toast(`Best order: ${p.totalKm} km, about ${Math.round(p.totalMinutes / 60 * 10) / 10} h driving from ${p.from}.`); } catch (e: any) { toast(e.message); }
  }
  const fly = (f: { lat: number; lon: number }) => mapRef.current?.flyTo({ center: [f.lon, f.lat], zoom: Math.max(mapRef.current.getZoom(), 12.5) });

  return (
    <div className="fx">
      <div className="fx-map">
        <div ref={el} style={{ position: 'absolute', inset: 0 }} />
        <form className="fx-search" onSubmit={search}>
          <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search facilities: name, operator, LSD, ID" aria-label="Search facilities" />
          <button className="btn">Find</button>
        </form>
        <div className="fx-ctl">
          <div className="seg">{(['road', 'hybrid', 'satellite'] as Base[]).map(b => <button key={b} className={base === b ? 'on' : ''} onClick={() => setB(b)}>{b[0].toUpperCase() + b.slice(1)}</button>)}</div>
          <button className="btn ghost sm fx-locate" onClick={() => navigator.geolocation?.getCurrentPosition(p => mapRef.current?.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 11 }))} title="My location">{Icon.locate}</button>
        </div>
        {zoomedOut && <div className="fx-hint">Zoom in to see facilities, or search above.</div>}
      </div>

      <aside className="fx-side">
        <div className="seg fx-tabs">
          <button className={tab === 'browse' ? 'on' : ''} onClick={() => setTab('browse')}>In view{shown.length ? ` · ${shown.length}` : ''}</button>
          <button className={tab === 'route' ? 'on' : ''} onClick={() => setTab('route')}>My route{route?.stops?.length ? ` · ${route.stops.length}` : ''}</button>
        </div>

        {tab === 'browse' ? <>
          <label className="row small fx-filter"><input type="checkbox" checked={onlyActive} onChange={e => setOnlyActive(e.target.checked)} />Active only</label>
          <div className="fx-list">
            {shown.slice(0, 60).map(f => (
              <button key={f.id} className={`fx-card ${sel === f.id ? 'on' : ''}`} onClick={() => { setSel(f.id); fly(f); }}>
                <img src={`/api/sat?lat=${f.lat}&lon=${f.lon}&z=15`} alt="" loading="lazy" />
                <div className="fx-card-b">
                  <b>{f.name}</b>
                  <span>{f.operator_name}</span>
                  <span className="tiny mute">{f.subtype || f.type} · {f.lsd}</span>
                  {f.planned.length > 0 && <span className="fx-flag">On {f.planned[0].who.split(' ')[0]}’s route {fmtDay(f.planned[0].day)}</span>}
                </div>
              </button>))}
            {!zoomedOut && !shown.length && <p className="mute small" style={{ padding: 16 }}>No facilities here. Move the map or turn off Active only.</p>}
          </div>
        </> : (
          <div className="fx-route">
            <div className="row" style={{ gap: 8 }}><input className="input sm" type="date" value={day} onChange={e => setDay(e.target.value)} aria-label="Route day" /><span className="sp" />
              <button className="btn sm" disabled={(route?.stops?.length ?? 0) < 2} onClick={optimize}>Best order</button></div>
            {plan && <p className="small" style={{ margin: 0 }}><b>{plan.totalKm} km</b> · about {Math.round(plan.totalMinutes / 6) / 10} h driving, from and back to {plan.from}</p>}
            <ol className="fx-stops">
              {route?.stops?.map((s: any, i: number) => (
                <li key={s.id}>
                  <span className="fx-n">{i + 1}</span>
                  <button className="fx-stop-b" onClick={() => { setSel(s.facility_id); fly(s); }}><b>{s.name}</b><span className="tiny mute">{s.operator_name} · {s.lsd}</span>
                    {s.alsoPlanned?.length > 0 && <span className="fx-flag">Also on {s.alsoPlanned.map((o: any) => `${o.who.split(' ')[0]}’s (${fmtDay(o.day)})`).join(', ')} route</span>}</button>
                  <button className="btn ghost sm" onClick={() => remove(s.id)} aria-label={`Remove ${s.name}`}>Remove</button>
                </li>))}
            </ol>
            {!route?.stops?.length && <p className="mute small">Nothing planned for {fmtDay(day)}. Open a facility and tap Add to route.</p>}
            {route?.stops?.length > 0 && <div className="row wrap" style={{ gap: 8 }}>
              <a className="btn sm" href={gmaps(route.stops)} target="_blank" rel="noreferrer">Open in Google Maps</a>
              <button className="btn ghost sm" onClick={() => openAsk(`Plan my site visits for ${fmtDay(day)}: ${route.stops.map((s: any) => `${s.name} (${s.lsd})`).join('; ')}. Who should I talk to at each, what have we done there, and what's new nearby?`)}>Ask AI to brief me</button>
            </div>}
          </div>
        )}

        {sel && <FacilitySheet id={sel} day={day} onClose={() => setSel(null)} onAdd={addToRoute} />}
      </aside>
    </div>
  );
}

function FacilitySheet({ id, day, onClose, onAdd }: { id: string; day: string; onClose: () => void; onAdd: (id: string, day: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [addDay, setAddDay] = useState(day);
  const { go } = useRoute();
  useEffect(() => { setD(null); api(`/api/ops/sites/facility/${encodeURIComponent(id)}`).then(setD).catch(e => toast(e.message)); }, [id]);
  if (!d) return <div className="fx-sheet"><p className="mute small" style={{ padding: 20 }}>Loading…</p></div>;
  const f = d.facility;
  const ask = (q: string) => openAsk(q);
  return (
    <div className="fx-sheet" role="dialog" aria-label={f.name}>
      <div className="fx-hero"><img src={`/api/sat?lat=${f.lat}&lon=${f.lon}&z=17`} alt={`Satellite view of ${f.name}`} /><button className="fx-close" onClick={onClose} aria-label="Close">×</button></div>
      <div className="fx-body">
        <div className="row wrap" style={{ gap: 6 }}><span className={`pill ${/^active/i.test(f.status) ? 'green' : ''}`}>{f.status}</span><span className="pill">{f.subtype || f.type}</span></div>
        <h2>{f.name}</h2>
        <p className="mute" style={{ margin: 0 }}>{f.operator_name}</p>

        <div className="fx-actions">
          <a className="btn" href={`https://www.google.com/maps/dir/?api=1&destination=${f.lat},${f.lon}`} target="_blank" rel="noreferrer">Directions</a>
          <button className="btn ghost" onClick={() => ask(`Tell me about ${f.name} (${f.id}, ${f.lsd}), operated by ${f.operator_name}: what we've done there or nearby, who to call, and new drilling around it.`)}>{Icon.spark} Ask AI</button>
        </div>
        <div className="fx-addroute">
          <input className="input sm" type="date" value={addDay} onChange={e => setAddDay(e.target.value)} aria-label="Day to visit" />
          <button className="btn sm" onClick={() => onAdd(f.id, addDay)}>Add to route</button>
        </div>
        {d.planned.length > 0 && <div className="fx-note">{d.planned.map((p: any, i: number) => <div key={i}><b>{p.who}</b> {p.mine ? 'have' : 'has'} it on {p.mine ? 'your' : 'their'} route {fmtDay(p.day)}{p.note ? ` · “${p.note}”` : ''}</div>)}</div>}

        <section><h3>Contacts</h3>
          {d.ours.contacts.length ? d.ours.contacts.map((c: any) => (
            <div key={c.id} className="fx-contact"><div><b>{c.name}</b><div className="tiny mute">{c.role}</div></div><span className="sp" />
              {c.phone && <a className="btn ghost sm" href={`tel:${c.phone}`}>Call</a>}{c.email && <a className="btn ghost sm" href={`mailto:${c.email}`}>Email</a>}</div>))
            : <p className="small mute" style={{ margin: 0 }}>{d.ours.sites.length ? 'No contacts on file for this customer yet.' : 'We don’t work here yet, so there’s no contact on file.'} <button className="linkish" onClick={() => ask(`Who operates ${f.name} (${f.operator_name}) and who should we contact about field services there?`)}>Ask AI who to call</button></p>}
        </section>

        {d.ours.sites.length > 0 && <section><h3>We work here</h3>
          {d.ours.sites.map((s: any) => <div key={s.id} className="small"><b>{s.customer}</b> · {s.name}{s.access_notes ? <div className="tiny mute">Access: {s.access_notes}</div> : null}</div>)}
          {d.ours.jobs.map((j: any) => <button key={j.id} className="fx-row" onClick={() => go(`/jobs/${j.id}`)}><span>{j.number} · {j.title}</span><span className="tiny mute">{String(j.req_start ?? '').slice(0, 10)} · {j.status}</span></button>)}
        </section>}

        <section><h3>Drilling within 15 km</h3>
          {d.drilling.spuds.length + d.drilling.licences.length === 0 ? <p className="small mute" style={{ margin: 0 }}>No new licences or spuds nearby.</p> : <>
            {d.drilling.spuds.map((s: any) => <div key={s.uwi} className="fx-row"><span><span className="pill amber">Spudded</span> {s.licensee}</span><span className="tiny mute">{String(s.activity_at).slice(0, 10)} · {s.km} km{s.rig ? ` · rig ${s.rig}` : ''}</span></div>)}
            {d.drilling.licences.map((l: any) => <div key={l.licence} className="fx-row"><span><span className="pill blue">Licence</span> {l.licensee}</span><span className="tiny mute">{String(l.issued_date).slice(0, 10)} · {l.km} km · {l.substance}</span></div>)}</>}
        </section>

        <section><h3>Details</h3>
          <table className="log small"><tbody>
            <tr><td className="mute">Facility ID</td><td className="mono">{f.id}</td></tr>
            <tr><td className="mute">Location</td><td className="mono">{f.lsd}</td></tr>
            <tr><td className="mute">GPS</td><td className="mono">{f.lat?.toFixed(5)}, {f.lon?.toFixed(5)}</td></tr>
            <tr><td className="mute">Operator</td><td><button className="linkish" onClick={() => go(`/operators/${encodeURIComponent(f.operator)}`)}>{f.operator_name}</button></td></tr>
          </tbody></table>
        </section>

        {d.nearby.length > 0 && <section><h3>Nearby facilities</h3>
          {d.nearby.map((n: any) => <div key={n.id} className="fx-row"><span>{n.name}</span><span className="tiny mute">{n.km} km</span></div>)}</section>}
        <p className="tiny faint">Facility data from Petrinex; drilling from AER ST1 and ST49, refreshed every morning.</p>
      </div>
    </div>
  );
}
