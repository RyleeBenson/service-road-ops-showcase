// Creates the tables for a company approved at sign-up, in its own schema of the main database.
// Same source and conversions as scripts/pg-schema.mjs (the migrations are the one source of truth).
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_RE, type PgD1 } from '../worker/src/db/pg';

export function pgSchemaSql(dir = process.env.MIGRATIONS_DIR ?? path.resolve('migrations')): string {
  if (!fs.existsSync(dir)) throw new Error(`Migrations folder not found at ${dir}. The server image must include migrations/.`);
  const sql = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => `-- ${f}\n` + fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  return sql
    .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'BIGSERIAL PRIMARY KEY')
    .replace(/\bINTEGER\b/g, 'BIGINT')
    .replace(/\bREAL\b/g, 'DOUBLE PRECISION')
    .replace(/^(\s*)by TEXT/gm, '$1"by" TEXT')
    .replace(/^INSERT INTO memberships[\s\S]*?FROM users;\n/m, '');   // fresh schema: nothing to backfill
}

/** One transaction: the schema and every table exist afterwards, or nothing changed. */
export async function provisionSchema(db: PgD1, schema: string) {
  if (!SCHEMA_RE.test(schema)) throw new Error(`Not a company schema: ${schema}`);
  const sql = pgSchemaSql();
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`CREATE SCHEMA ${schema}`);
    await c.query(`SET LOCAL search_path TO ${schema}`);
    await c.query(sql);
    await c.query('COMMIT');
  } catch (e: any) {
    await c.query('ROLLBACK').catch(() => {});
    throw new Error(`Could not create the company's tables: ${e.message}`);
  } finally { c.release(); }
}
