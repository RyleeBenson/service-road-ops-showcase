// Migrates a Wrangler D1 SQL export into Azure Postgres.
// Usage: DATABASE_URL=... node scripts/migrate-d1-to-pg.mjs /tmp/d1-export.sql
import fs from 'node:fs';
import readline from 'node:readline';
import pg from 'pg';

const file = process.argv[2] || '/tmp/d1-export.sql';
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');

const pool = new pg.Pool({
  connectionString: url,
  ssl: url.includes('localhost') ? false : { rejectUnauthorized: true },
});

const SKIP = new Set(['d1_migrations', 'sqlite_sequence']);
const BATCH_SIZE = 500;

async function main() {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  const batches = new Map();
  const counts = new Map();
  let total = 0;

  async function flush(table) {
    const rows = batches.get(table);
    if (!rows || rows.length === 0) return;
    batches.set(table, []);
    const sql = `INSERT INTO "${table}" VALUES ${rows.join(',')} ON CONFLICT DO NOTHING`;
    await pool.query(sql);
    counts.set(table, (counts.get(table) ?? 0) + rows.length);
    total += rows.length;
    if (total % 10000 === 0) console.log(`Migrated ${total} rows...`);
  }

  for await (const line of rl) {
    if (!line.startsWith('INSERT INTO "')) continue;
    const m = line.match(/^INSERT INTO "([^"]+)" (?:\([^)]+\) )?VALUES\s*(\(.*\));$/);
    if (!m) continue;
    const [, table, tuple] = m;
    if (SKIP.has(table)) continue;
    if (!batches.has(table)) batches.set(table, []);
    batches.get(table).push(tuple);
    if (batches.get(table).length >= BATCH_SIZE) {
      await flush(table);
    }
  }

  for (const table of batches.keys()) {
    await flush(table);
  }

  // Sync serial sequences for tables with BIGSERIAL id
  for (const table of ['ingest_runs', 'events', 'meter_readings']) {
    await pool.query(
      `SELECT setval(pg_get_serial_sequence('${table}','id'), COALESCE((SELECT MAX(id) FROM "${table}"), 1))`
    ).catch(() => {});
  }

  console.log('Migration complete:', Object.fromEntries(counts));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
