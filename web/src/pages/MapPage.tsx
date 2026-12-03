import { useEffect, useRef, useState } from 'react';
import { api, title, when } from '../api';
import { makeMap, setBase, COLORS, maplibregl, type Base } from '../map';
import { useRoute, Icon } from '../ui';

interface Sel { kind: string; p: any; lng: number; lat: number }

export default function MapPage() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [base, setB] = useState<Base>('hybrid');
  const [layers, setLayers] = useState({ facility: true, licence: true, spud: true });
  const [sel, setSel] = useState<Sel | null>(null);
  const [count, setCount] = useState({ facilities: 0, activity: 0 });
  const { go } = useRoute();

  useEffect(() => {
    const map = makeMap(el.current!, 'hybrid');
    mapRef.current = map;
    map.on('load', async () => {
      map.addSource('fac', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'fac', type: 'circle', source: 'fac', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 2.5, 12, 6], 'circle-color': '#fffdf8', 'circle-stroke-color': COLORS.facility, 'circle-stroke-width': 1.6 } });
      const act = await api('/api/geo/activity?days=30');
      setCount(c => ({ ...c, activity: act.features.length }));
      map.addSource('act', { type: 'geojson', data: act });
      map.addLayer({ id: 'licence', type: 'circle', source: 'act', filter: ['==', ['get', 'kind'], 'licence'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 12, 8], 'circle-color': COLORS.licence, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.2 } });
      map.addLayer({ id: 'spud', type: 'circle', source: 'act', filter: ['==', ['get', 'kind'], 'spud'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 4.5, 12, 9], 'circle-color': COLORS.spud, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.4 } });
      for (const id of ['fac', 'licence', 'spud']) {
        map.on('click', id, (e: any) => { const f = e.features![0]; const [lng, lat] = (f.geometry as any).coordinates; setSel({ kind: id === 'fac' ? 'facility' : id, p: f.properties, lng, lat }); });
        map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
        map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
      }
      const loadFac = async () => {
        if (map.getZoom() < 8.5) { (map.getSource('fac') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: [] }); setCount(c => ({ ...c, facilities: 0 })); return; }
        const b = map.getBounds();
        const d = await api(`/api/geo/facilities?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`);
        (map.getSource('fac') as maplibregl.GeoJSONSource).setData(d); setCount(c => ({ ...c, facilities: d.features.length }));
      };
      map.on('moveend', loadFac);
    });
    return () => map.remove();
  }, []);

  useEffect(() => { const m = mapRef.current; if (m?.isStyleLoaded()) setBase(m, base); }, [base]);
  useEffect(() => {
    const m = mapRef.current; if (!m?.isStyleLoaded()) return;
    for (const [k, id] of [['facility', 'fac'], ['licence', 'licence'], ['spud', 'spud']] as const) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', layers[k] ? 'visible' : 'none');
  }, [layers]);

  function locate() {
    navigator.geolocation?.getCurrentPosition(p => mapRef.current?.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 10 }));
  }

  const ask = (q: string) => go(`/dispatch?q=${encodeURIComponent(q)}`);

  return (
    <>
      <div className="head" style={{ marginBottom: 12 }}><div><h1>Map</h1><p>Zoom in past township level to see every facility. Blue = new licence, amber = spudded in the last 30 days.</p></div></div>
      <div className="mapwrap">
        <div ref={el} style={{ position: 'absolute', inset: 0 }} />
        <div className="map-ctl">
          <div className="seg">{(['road', 'hybrid', 'satellite'] as Base[]).map(b => <button key={b} className={base === b ? 'on' : ''} onClick={() => setB(b)}>{b[0].toUpperCase() + b.slice(1)}</button>)}</div>
          <div className="seg">
            {(['facility', 'licence', 'spud'] as const).map(k => <button key={k} className={layers[k] ? 'on' : ''} onClick={() => setLayers({ ...layers, [k]: !layers[k] })}>{k === 'facility' ? 'Facilities' : k === 'licence' ? 'Licences' : 'Spuds'}</button>)}
          </div>
          <div className="seg"><button onClick={locate} title="My location" style={{ display: 'flex' }}>{Icon.locate}</button></div>
        </div>
        <div className="legend">
          <div className="row"><span className="dot" style={{ background: COLORS.spud }} /> Spudded (AER ST49)</div>
          <div className="row"><span className="dot" style={{ background: COLORS.licence }} /> New licence (AER ST1)</div>
          <div className="row"><span className="dot" style={{ background: '#fff', border: `1.6px solid ${COLORS.facility}` }} /> Facility (Petrinex){count.facilities ? ` · ${count.facilities} in view` : ' · zoom in'}</div>
        </div>
        {sel && (
          <div className="drawer">
            <img src={`/api/sat?lat=${sel.lat}&lon=${sel.lng}&z=16`} alt="Satellite view of the site" />
            <div style={{ padding: 14, overflow: 'auto' }} className="stack">
              <div className="row"><span className={`pill ${sel.kind === 'spud' ? 'amber' : sel.kind === 'licence' ? 'blue' : ''}`}>{sel.kind === 'spud' ? 'Spudded' : sel.kind === 'licence' ? 'New licence' : sel.p.type}</span><span className="sp" /><button className="btn ghost sm" onClick={() => setSel(null)}>Close</button></div>
              <div><b style={{ fontSize: 16 }}>{sel.p.name}</b><div className="small mute">{title(sel.p.operator)}</div></div>
              <table className="log small"><tbody>
                <tr><td className="mute">Location</td><td className="mono">{sel.p.lsd}</td></tr>
                {sel.kind === 'facility' && <><tr><td className="mute">Facility ID</td><td className="mono">{sel.p.id}</td></tr><tr><td className="mute">Status</td><td>{sel.p.status}</td></tr></>}
                {sel.kind === 'licence' && <><tr><td className="mute">Licence</td><td className="mono">{sel.p.id}</td></tr><tr><td className="mute">Issued</td><td>{when(sel.p.date)}</td></tr><tr><td className="mute">Target</td><td>{sel.p.substance} · {sel.p.field}</td></tr></>}
                {sel.kind === 'spud' && <><tr><td className="mute">Spud</td><td>{when(sel.p.date)}</td></tr><tr><td className="mute">Contractor</td><td>{sel.p.contractor || '—'} {sel.p.rig ? `· rig ${sel.p.rig}` : ''}</td></tr></>}
                <tr><td className="mute">GPS</td><td className="mono">{sel.lat.toFixed(5)}, {sel.lng.toFixed(5)}</td></tr>
              </tbody></table>
              <div className="row wrap">
                <a className="btn sm" href={`https://www.google.com/maps/dir/?api=1&destination=${sel.lat},${sel.lng}`} target="_blank" rel="noreferrer">Navigate</a>
                <button className="btn ghost sm" onClick={() => go(`/operators/${encodeURIComponent(String(sel.p.operator).toUpperCase())}`)}>Operator</button>
                <button className="btn ghost sm" onClick={() => ask(`Plan a site-visit day around ${sel.p.lsd} (${sel.p.name}, ${sel.p.operator}): nearby active facilities and new drilling within 30 km, with contacts and the best order.`)}>Plan a day here</button>
              </div>
              {sel.kind !== 'facility' && <div className="tiny faint">Location is the LSD centre from the AER legal land description (about ±250 m).</div>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
