// Azure entry point: runs the same Hono app as the Cloudflare Worker on Node (Azure Container Apps),
// with Postgres instead of D1, static files from dist/client, and the scheduled jobs in-process.
import { serve } from '@hono/node-server';
import worker from '../worker/src/index';
import { buildEnv } from './env';
import { JOBS, matches, runCron } from './cron';

const env: any = buildEnv();
const ctx = { waitUntil: (p: Promise<unknown>) => { p.catch(e => console.error('background task failed', e)); }, passThroughOnException() {}, props: {} } as any;

const port = Number(process.env.PORT ?? 8080);
serve({ port, fetch: (req: Request) => {
  // Behind Azure's ingress: trust its forwarded client IP like cf-connecting-ip (sign-in rate limit).
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (ip && !req.headers.get('cf-connecting-ip')) { const h = new Headers(req.headers); h.set('cf-connecting-ip', ip); req = new Request(req, { headers: h }); }
  return Promise.resolve(worker.fetch(req, env, ctx)).then(secure);
} }, () => console.log(`Service Road Ops listening on :${port}`));

// Security headers on every response (pages, assets and API). The app loads nothing from other sites:
// map tiles come through /api/tiles, fonts are bundled, MapLibre runs its worker from a blob.
const SECURITY: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; child-src blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self), payment=(), usb=()',
  'x-frame-options': 'DENY',
};
function secure(res: Response) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY)) if (!h.has(k)) h.set(k, v);
  if (!(process.env.APP_URL ?? '').startsWith('https')) h.delete('strict-transport-security');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

// ---- scheduled jobs (UTC), same as wrangler.jsonc ----
// Today they run here, so the app must stay at one replica. Once each runs as its own Azure Container Apps job
// (server/jobs.ts), set RUN_CRONS=0 on the web app and scale it to two or more replicas.
if (process.env.RUN_CRONS !== '0') {
  let last = '';
  setInterval(() => {
    const d = new Date(); const key = d.toISOString().slice(0, 16);
    if (key === last) return; last = key;
    for (const j of JOBS) if (matches(j.cron, d)) { console.log('cron', j.name); runCron(env, j.cron, 'web').catch(e => console.error('cron failed', e)); }
  }, 15_000);
}
