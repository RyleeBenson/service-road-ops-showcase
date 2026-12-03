// Builds the same env the Cloudflare Worker had (bindings, endpoints, secrets from the environment) for Node on Azure.
// Shared by the web server (server/main.ts) and the scheduled-job runner (server/jobs.ts).
import fs from 'node:fs';
import path from 'node:path';
import { PgD1, emptyDb } from '../worker/src/db/pg';
import { provisionSchema } from './schema';

export function buildEnv() {
  const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };
  const dbUrl = need('DATABASE_URL');
  const db = new PgD1(dbUrl);
  // Companies approved at sign-up: one small pool per company schema, made on first use.
  const schemaPools = new Map<string, PgD1>();
  const schemaDb = (schema: string) => {
    let d = schemaPools.get(schema);
    if (!d) { d = new PgD1(dbUrl, { schema, max: 3 }); schemaPools.set(schema, d); }
    return d as any;
  };
  const root = path.resolve(process.env.STATIC_DIR ?? 'dist/client');
  const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain' };

  // Same behaviour as Cloudflare's asset binding with single-page-application fallback.
  const ASSETS = {
    async fetch(req: Request) {
      const url = new URL(req.url);
      let file = path.join(root, decodeURIComponent(url.pathname));
      if (!file.startsWith(root)) return new Response('Not found', { status: 404 });
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
      const ext = path.extname(file);
      const immutable = url.pathname.startsWith('/assets/');
      return new Response(fs.readFileSync(file), { headers: { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' } });
    },
  };

  const env: any = {
    DB: db, EXPLORER: emptyDb, ASSETS,
    schemaDb, provisionSchema: (schema: string) => provisionSchema(db, schema),
    // Second company database (the public demo company). Each company's companies.db_binding names its binding.
    ...(process.env.DEMO_DATABASE_URL ? { DEMO: new PgD1(process.env.DEMO_DATABASE_URL) } : {}),
    APP_URL: process.env.APP_URL ?? 'https://app.example.com',
    MAIL_FROM: process.env.MAIL_FROM ?? 'noreply@example.com',
    ACS_ENDPOINT: process.env.ACS_ENDPOINT ?? 'https://example-acs.canada.communication.azure.com',
    AI_ENDPOINT: process.env.AI_ENDPOINT ?? 'https://example-ai.services.ai.azure.com',
    AI_OPENAI_ENDPOINT: process.env.AI_OPENAI_ENDPOINT ?? 'https://example-ai.openai.azure.com',
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY ?? '<VAPID_PUBLIC_KEY>', // public key (same as wrangler.jsonc)
    ACS_KEY: need('ACS_KEY'), AI_KEY: need('AI_KEY'), MAPS_KEY: need('MAPS_KEY'),
    VAPID_PRIVATE_JWK: need('VAPID_PRIVATE_JWK'), ADMIN_CONTACT: need('ADMIN_CONTACT'),
    ...Object.fromEntries(['ACS_SMS_FROM', 'ACS_SMS_ENDPOINT', 'ACS_SMS_KEY', 'SMSGATE_USER', 'SMSGATE_PASS', 'SMSGATE_URL', 'SMSGATE_SIGNING_KEY', 'SMS_WEBHOOK_KEY'].map(k => [k, process.env[k]])),
  };
  return env;
}
