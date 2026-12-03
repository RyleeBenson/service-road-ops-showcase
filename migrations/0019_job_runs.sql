-- Scheduled job runs (route forward, Phase 2): one row per run, so a missed or failing job can raise an alert
-- (/api/health/jobs) and the jobs can move out of the web container into Azure Container Apps jobs.
CREATE TABLE IF NOT EXISTS job_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cron TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  runner TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS job_runs_cron ON job_runs(cron, started_at);
