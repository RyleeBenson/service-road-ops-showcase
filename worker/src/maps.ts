// Azure Maps (billed to Azure): road + satellite tiles, static satellite thumbnails, and
// route optimisation (best visiting order) with real drive times. The key never reaches the browser.
import type { Env } from './env';

const ATLAS = 'https://atlas.microsoft.com';

// Map images are cached in memory on the Azure (Node) host, where the `cf` cache options do nothing, and every
// upstream call has a short timeout: on 2026-12-01 slow Azure Maps connections (10 s connect timeouts) piled up
// behind a busy map page and the app stopped answering. Identical requests in flight share one upstream call, and
// after a run of failures the proxy stops calling Azure Maps for a short pause instead of queueing more.
const IMG_TIMEOUT_MS = 3000;
const CACHE_BYTES = 48 * 1024 * 1024;
type Img = { body: ArrayBuffer; type: string; at: number };
const cache = new Map<string, Img>();
let cacheBytes = 0;
const inflight = new Map<string, Promise<Img | Response>>();
let failures = 0, pausedUntil = 0;

function remember(key: string, img: Img) {
  const old = cache.get(key); if (old) { cacheBytes -= old.body.byteLength; cache.delete(key); }
  cache.set(key, img); cacheBytes += img.body.byteLength;
  for (const [k, v] of cache) { if (cacheBytes <= CACHE_BYTES) break; cache.delete(k); cacheBytes -= v.body.byteLength; }   // oldest first
}
const answer = (img: Img) => new Response(img.body, { status: 200, headers: { 'content-type': img.type } });
const unavailable = (why: string) => new Response(why, { status: 503, headers: { 'content-type': 'text/plain', 'retry-after': '15' } });

/** One cached, time-limited map image from Azure Maps. Errors come back as non-200 Responses and are never cached. */
async function mapImage(key: string, url: string, ttlMs: number): Promise<Response> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) { cache.delete(key); cache.set(key, hit); return answer(hit); }   // refresh its place
  if (Date.now() < pausedUntil) return hit ? answer(hit) : unavailable('Map images are paused for a moment.');
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(IMG_TIMEOUT_MS), cf: { cacheTtl: Math.round(ttlMs / 1000), cacheEverything: true } } as RequestInit);
        if (!r.ok) { if (r.status >= 500) failures++; return new Response(await r.text().catch(() => ''), { status: r.status }); }
        const img = { body: await r.arrayBuffer(), type: r.headers.get('content-type') ?? 'image/png', at: Date.now() };
        failures = 0; remember(key, img); return img;
      } catch {
        if (++failures >= 5) { pausedUntil = Date.now() + 15_000; failures = 0; }
        return unavailable('Map images timed out.');
      } finally { inflight.delete(key); }
    })();
    inflight.set(key, p);
  }
  const out = await p;
  if (out instanceof Response) return hit ? answer(hit) : out.clone();
  return answer(out);
}

export async function tile(env: Env, set: 'road' | 'satellite' | 'hybrid', z: number, x: number, y: number) {
  const tilesetId = set === 'satellite' ? 'microsoft.imagery' : set === 'hybrid' ? 'microsoft.base.hybrid.road' : 'microsoft.base.road';
  const u = `${ATLAS}/map/tile?api-version=2024-04-01&tilesetId=${tilesetId}&zoom=${z}&x=${x}&y=${y}&tileSize=256&subscription-key=${env.MAPS_KEY}`;
  return mapImage(`t:${set}/${z}/${x}/${y}`, u, 86400_000 * 7);
}

export async function staticSatellite(env: Env, lat: number, lon: number, zoom = 16, w = 640, h = 360) {
  const pin = `default|coE8A33A||${lon} ${lat}`;
  const u = `${ATLAS}/map/static?api-version=2024-04-01&tilesetId=microsoft.imagery&zoom=${zoom}&center=${lon},${lat}&width=${w}&height=${h}&pins=${encodeURIComponent(pin)}&subscription-key=${env.MAPS_KEY}`;
  return mapImage(`s:${lat},${lon},${zoom},${w}x${h}`, u, 86400_000 * 30);
}

export interface Stop { key: string; name: string; lat: number; lon: number }
export interface RoutePlan {
  order: string[];                  // stop keys in visiting order
  legs: { from: string; to: string; km: number; minutes: number }[];
  totalKm: number; totalMinutes: number;
  geometry: [number, number][];     // [lon, lat]
  origin: { lat: number; lon: number; label: string };
}

/** Azure Maps Route Directions with computeBestOrder (travelling-salesman over the waypoints). */
export async function planRoute(env: Env, origin: { lat: number; lon: number; label: string }, stops: Stop[], returnToOrigin = true): Promise<RoutePlan> {
  if (stops.length === 0) throw new Error('No stops to route.');
  const pts = [origin, ...stops, ...(returnToOrigin ? [origin] : [])];
  const query = pts.map(p => `${p.lat},${p.lon}`).join(':');
  const u = `${ATLAS}/route/directions/json?api-version=1.0&query=${query}&computeBestOrder=${(returnToOrigin ? stops.length : stops.length - 1) > 1}&routeType=fastest&travelMode=truck&routeRepresentation=polyline&subscription-key=${env.MAPS_KEY}`;
  const r = await fetch(u, { signal: AbortSignal.timeout(15_000) }).catch(e => { throw new Error(e?.name === 'TimeoutError' ? 'Azure Maps didn’t answer in time. Try the route again in a minute.' : `Azure Maps route: ${e?.message}`); });
  if (!r.ok) throw new Error(`Azure Maps route ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json() as any;
  const route = j.routes[0];
  // optimizedWaypoints maps provided index -> optimized index for the intermediate points.
  // Only intermediate waypoints are reordered; indices in optimizedWaypoints are relative to them.
  const middle = returnToOrigin ? stops : stops.slice(0, -1);
  let order = stops.map(s => s.key);
  if (j.optimizedWaypoints?.length) {
    const arr: string[] = new Array(middle.length);
    for (const w of j.optimizedWaypoints) arr[w.optimizedIndex] = middle[w.providedIndex].key;
    order = returnToOrigin ? arr : [...arr, stops[stops.length - 1].key];
  }
  const names = ['origin', ...order, ...(returnToOrigin ? ['origin'] : [])];
  const legs = route.legs.map((l: any, i: number) => ({ from: names[i], to: names[i + 1], km: +(l.summary.lengthInMeters / 1000).toFixed(1), minutes: Math.round(l.summary.travelTimeInSeconds / 60) }));
  const geometry: [number, number][] = route.legs.flatMap((l: any) => l.points.map((p: any) => [p.longitude, p.latitude]));
  return {
    order, legs, origin,
    totalKm: +(route.summary.lengthInMeters / 1000).toFixed(1),
    totalMinutes: Math.round(route.summary.travelTimeInSeconds / 60),
    geometry: thin(geometry, 400),
  };
}

function thin<T>(a: T[], max: number) { if (a.length <= max) return a; const step = a.length / max; return Array.from({ length: max }, (_, i) => a[Math.floor(i * step)]).concat([a[a.length - 1]]); }
