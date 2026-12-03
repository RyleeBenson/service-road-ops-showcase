-- Audit log (route forward, Phase 2): one row per change anyone makes, and per AI question, in this company's database.
-- Written by worker/src/ops/audit.ts; owners read and export it (Settings → Audit log, /api/ops/audit.csv).
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  viewing TEXT NOT NULL DEFAULT '',
  via TEXT NOT NULL DEFAULT 'person',
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  status INTEGER NOT NULL DEFAULT 0,
  area TEXT NOT NULL DEFAULT '',
  record TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
CREATE INDEX IF NOT EXISTS audit_record ON audit(area, record);
