// Map view of one day on the board: yards, every job site (red = urgent and unfilled, amber = needs units,
// ink = covered), and a line from each truck's yard (or its previous job) to where it's going.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { makeMap, maplibregl } from '../map';
import { hm, typeLabel, type Board } from '../ops';

export function MapDay({ b, yard, onJob }: { b: Board; yard: string; onJob: (id: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [gps, setGps] = useState<{ source: any; units: any[] } | null>(null);
  const markers = useRef(new Map<string, maplibregl.Marker>());
  // Live truck positions (telematics or the demo feed), refreshed every 5 s.
  useEffect(() => {
    let alive = true;
    const tick = () => api('/api/ops/gps').then(g => { if (alive) setGps(g); }).catch(() => {});
    tick(); const iv = setInterval(tick, 5000);
    return () => { alive = false; clearInterval(iv); };
  }, []);
  useEffect(() => {
    const map = mapRef.current; if (!map || !gps) return;
    const seen = new Set<string>();
    for (const u of gps.units) {
      if (yard && b.units.find(x => x.id === u.unit_id)?.yard_id !== yard) continue;
      seen.add(u.unit_id);
      const cls = u.status === 'driving' ? 'driving' : u.status === 'on site' ? 'onsite' : u.status === 'in shop' ? 'shop' : '';
      let mk = markers.current.get(u.unit_id);
      if (!mk) {
        const wrap = document.createElement('div');
        wrap.innerHTML = `<div class="truck-pin" data-peek="unit:${u.unit_id}"></div>`;
        mk = new maplibregl.Marker({ element: wrap }).setLngLat([u.lon, u.lat]).addTo(map);
        markers.current.set(u.unit_id, mk);
      }
      const pin = mk.getElement().firstElementChild as HTMLElement;
      pin.className = `truck-pin ${cls}`;
      pin.innerHTML = `${u.unit_no.replace(/^([A-Z]+)-/, '$1')}${u.status === 'driving' ? `<span>${u.unit_no} · ${Math.round(u.speed_kmh)} km/h</span>` : ''}`;
      mk.setLngLat([u.lon, u.lat]);
    }
    for (const [id, mk] of markers.current) if (!seen.has(id)) { mk.remove(); markers.current.delete(id); }
  }, [gps, yard]);

  const data = () => {
    const units = new Map(b.units.map(u => [u.id, u]));
    const yards = new Map(b.yards.map(y => [y.id, y]));
    const jobs = b.jobs.filter(j => j.lat != null && (!yard || b.bookings.some(x => x.job_id === j.id && units.get(x.unit_id)?.yard_id === yard) || (!b.bookings.some(x => x.job_id === j.id))));
    const sites = jobs.map(j => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [j.lon, j.lat] }, properties: { id: j.id, state: j.open > 0 ? (j.priority === 'urgent' ? 'urgent' : 'open') : 'covered', label: `${j.req_start} ${j.number}` } }));
    const lines: any[] = [];
    for (const u of b.units) {
      const mine = b.bookings.filter(x => x.unit_id === u.id && x.kind === 'job' && x.lat != null).sort((a, c) => a.start_at.localeCompare(c.start_at));
      if (!mine.length || (yard && u.yard_id !== yard)) continue;
      const y = yards.get(u.yard_id);
      let from: [number, number] | null = y?.lat != null ? [y.lon!, y.lat] : null;
      for (const x of mine) { const to: [number, number] = [x.lon!, x.lat!]; if (from) lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [from, to] }, properties: { unit: u.unit_no } }); from = to; }
    }
    const yardPts = b.yards.filter(y => y.lat != null && (!yard || y.id === yard)).map(y => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [y.lon, y.lat] }, properties: { name: y.name.replace(/ yard$/, '') } }));
    return { sites: { type: 'FeatureCollection', features: sites }, lines: { type: 'FeatureCollection', features: lines }, yards: { type: 'FeatureCollection', features: yardPts }, jobs };
  };

  useEffect(() => {
    const map = makeMap(el.current!, 'road', [-114.9, 53.5], 7);
    mapRef.current = map;
    map.scrollZoom.enable();
    map.on('load', () => {
      const d = data();
      map.addSource('lines', { type: 'geojson', data: d.lines as any });
      map.addLayer({ id: 'lines', type: 'line', source: 'lines', paint: { 'line-color': '#1d1b16', 'line-width': 2, 'line-opacity': 0.45, 'line-dasharray': [2, 1.5] } });
      map.addSource('yards', { type: 'geojson', data: d.yards as any });
      map.addLayer({ id: 'yards', type: 'circle', source: 'yards', paint: { 'circle-radius': 9, 'circle-color': '#1d1b16', 'circle-stroke-color': '#fffdf8', 'circle-stroke-width': 3 } });
      // Yard names as HTML labels (the raster style has no font glyphs for map text).
      for (const f of d.yards.features as any[]) { const div = document.createElement('div'); div.textContent = f.properties.name; div.style.cssText = 'font:600 11.5px var(--sans);background:#fffdf8;border:1px solid #e3ddcf;border-radius:4px;padding:1px 6px;transform:translateY(18px)'; new maplibregl.Marker({ element: div }).setLngLat(f.geometry.coordinates).addTo(map); }
      map.addSource('sites', { type: 'geojson', data: d.sites as any });
      map.addLayer({ id: 'sites', type: 'circle', source: 'sites', paint: { 'circle-radius': 8, 'circle-color': ['match', ['get', 'state'], 'urgent', '#a8432e', 'open', '#c9861f', '#4a4436'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
      map.on('click', 'sites', (e: any) => setSel(e.features[0].properties.id));
      map.on('mouseenter', 'sites', () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', 'sites', () => (map.getCanvas().style.cursor = ''));
      const pts = [...d.sites.features, ...d.yards.features].map((f: any) => f.geometry.coordinates as [number, number]);
      if (pts.length > 1) { const bb = pts.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [180, 90, -180, -90]); map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 60, maxZoom: 10, duration: 0 }); }
    });
    return () => map.remove();
  }, []);
  useEffect(() => { // keep the map in step with live board updates
    const map = mapRef.current; if (!map || !map.isStyleLoaded() || !map.getSource('sites')) return;
    const d = data();
    (map.getSource('sites') as maplibregl.GeoJSONSource).setData(d.sites as any);
    (map.getSource('lines') as maplibregl.GeoJSONSource).setData(d.lines as any);
    (map.getSource('yards') as maplibregl.GeoJSONSource).setData(d.yards as any);
  }, [b, yard]);

  const j = sel ? b.jobs.find(x => x.id === sel) : null;
  const bks = j ? b.bookings.filter(x => x.job_id === j.id) : [];
  const noCoords = b.jobs.filter(x => x.lat == null).length;
  return (
    <div className="mapday">
      <div ref={el} style={{ position: 'absolute', inset: 0 }} />
      <div className="legend">{gps?.source && <div style={{ fontWeight: 600 }}>Trucks live · {gps.source.status === 'demo' ? 'demo GPS feed' : gps.source.provider} · <span style={{ color: 'var(--blue)' }}>driving</span> · <span style={{ color: 'var(--green)' }}>on site</span></div>}{!gps?.source && <div className="mute">Connect Samsara, Geotab or Motive to see trucks live</div>}<div><span className="dot" style={{ background: '#a8432e' }} /> Urgent, needs units</div><div><span className="dot" style={{ background: '#c9861f' }} /> Needs units or crew</div><div><span className="dot" style={{ background: '#4a4436' }} /> Covered</div><div><span className="dot" style={{ background: '#1d1b16', outline: '2px solid #fff' }} /> Yard · dashed = truck's route</div>{noCoords > 0 && <div className="mute">{noCoords} job{noCoords > 1 ? 's' : ''} without a site location</div>}</div>
      {j && (
        <div className="drawer" style={{ bottom: 'auto' }}>
          <div className="sheet-h"><div><b>{j.number} · {j.customer}</b><div className="tiny mute">{j.title}</div></div><button className="x" onClick={() => setSel(null)}>×</button></div>
          <div className="sheet-b small stack" style={{ gap: 6 }}>
            <div>{j.req_start}, {j.hours} h · <span className="mono">{j.lsd}</span></div>
            <div className="needs">{j.needs.map(n => <span key={n.type} className={`need ${n.booked >= n.qty ? 'ok' : ''}`}>{typeLabel(b.types, n.type)} {n.booked}/{n.qty}</span>)}</div>
            {bks.map(x => <div key={x.id}><b className="mono">{b.units.find(u => u.id === x.unit_id)?.unit_no}</b> {hm(x.start_at)}–{hm(x.end_at)} · {x.crew.map(c => c.name).join(', ') || 'no crew'}</div>)}
            <div className="row"><button className="btn sm" onClick={() => onJob(j.id)}>Open job</button>{j.lat != null && <a className="btn ghost sm" href={`https://www.google.com/maps/dir/?api=1&destination=${j.lat},${j.lon}`} target="_blank" rel="noreferrer">Directions</a>}</div>
          </div>
        </div>
      )}
    </div>
  );
}
