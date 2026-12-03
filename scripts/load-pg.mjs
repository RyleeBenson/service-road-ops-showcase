// Loads a `wrangler d1 export --no-schema` SQL dump into Postgres (schema from scripts/pg-schema.mjs first).
//   DATABASE_URL=postgres://... node scripts/load-pg.mjs dump.sql
import fs from 'node:fs';
import readline from 'node:readline';
import pg from 'pg';
const url = process.env.DATABASE_URL; if (!url) throw new Error('DATABASE_URL');
const db = new pg.Client({ connectionString: url, ssl: url.includes('127.0.0.1') || url.includes('localhost') ? false : { rejectUnauthorized: true } });
await db.connect();
const skip = /^INSERT INTO "(d1_migrations|sqlite_sequence|_cf_[A-Z_a-z]+)"/;
const rl = readline.createInterface({ input: fs.createReadStream(process.argv[2]), crlfDelay: Infinity });
let buf = [], n = 0, tables = new Map();
const flush = async () => { if (!buf.length) return; await db.query('BEGIN'); try { for (const s of buf) await db.query(s); await db.query('COMMIT'); } catch (e) { await db.query('ROLLBACK'); throw new Error(e.message + ' :: ' + buf.find(Boolean).slice(0, 200)); } buf = []; };
for await (const line of rl) {
  if (!line.startsWith('INSERT INTO') || skip.test(line)) continue;
  const t = line.match(/^INSERT INTO "([a-z_]+)"/)[1]; tables.set(t, (tables.get(t) ?? 0) + 1);
  buf.push(line.replace(/char\((\d+)\)/g, 'chr($1)').replace(/;\s*$/, '') + ' ON CONFLICT DO NOTHING');
  if (buf.length >= 2000) { await flush(); n += 2000; if (n % 20000 === 0) console.log(n, 'rows'); }
}
await flush();
for (const t of ['events', 'ingest_runs', 'meter_readings']) await db.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), (SELECT COALESCE(MAX(id),1) FROM ${t}))`).catch(() => {});
console.log(Object.fromEntries(tables));
await db.end();
