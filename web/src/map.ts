import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Bundle MapLibre's web worker with the app (it does all GeoJSON work: route lines, facility dots).
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
maplibregl.setWorkerUrl(workerUrl);

export type Base = 'road' | 'satellite' | 'hybrid';

export function makeMap(el: HTMLElement, base: Base = 'road', center: [number, number] = [-114.5, 53.6], zoom = 5.4) {
  const map = new maplibregl.Map({
    container: el, center, zoom, maxZoom: 18, attributionControl: false,
    style: {
      version: 8,
      sources: {
        road: { type: 'raster', tiles: [`${location.origin}/api/tiles/road/{z}/{x}/{y}`], tileSize: 256, attribution: '© Microsoft Azure Maps, © TomTom' },
        satellite: { type: 'raster', tiles: [`${location.origin}/api/tiles/satellite/{z}/{x}/{y}`], tileSize: 256, attribution: '© Microsoft Azure Maps, Imagery © Airbus, Maxar' },
        hybrid: { type: 'raster', tiles: [`${location.origin}/api/tiles/hybrid/{z}/{x}/{y}`], tileSize: 256 },
      },
      layers: [
        { id: 'road', type: 'raster', source: 'road', layout: { visibility: base === 'road' ? 'visible' : 'none' } },
        { id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: base !== 'road' ? 'visible' : 'none' } },
        { id: 'hybrid', type: 'raster', source: 'hybrid', layout: { visibility: base === 'hybrid' ? 'visible' : 'none' } },
      ],
    },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.scrollZoom.disable(); el.addEventListener('click', () => map.scrollZoom.enable(), { once: true }); // page scrolls past the map until you click it
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  return map;
}

export function setBase(map: maplibregl.Map, base: Base) {
  map.setLayoutProperty('road', 'visibility', base === 'road' ? 'visible' : 'none');
  map.setLayoutProperty('satellite', 'visibility', base !== 'road' ? 'visible' : 'none');
  map.setLayoutProperty('hybrid', 'visibility', base === 'hybrid' ? 'visible' : 'none');
}

export const COLORS = { facility: '#4a4436', licence: '#34628a', spud: '#c9861f', route: '#c9861f' };
export { maplibregl };
