// Where a company's data lives. `companies.db_binding` is either the name of a database binding set up at
// boot (`DB` for Pilot Field Co, `DEMO` for the demo company), or `schema:co_…` for a company created by
// sign-up approval: its own schema inside the main database, with the same tables as a company database.
import type { Env } from '../env';

export function companyDb(env: Env, binding: string): D1Database | undefined {
  if (binding.startsWith('schema:')) return env.schemaDb?.(binding.slice('schema:'.length));
  return (env as any)[binding] as D1Database | undefined;
}
