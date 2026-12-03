-- Owner's numbers: finance page, profit by job/truck/customer, forecasting, scheduled AI reports, FieldCap import.

-- What a truck costs to own per day whether it works or not (payment or depreciation, insurance, registration).
-- Owner-only setting on the truck page; used for profit by truck and job.
ALTER TABLE units ADD COLUMN daily_cost REAL;

-- When an invoice was paid: days-to-pay per customer, DSO and the cash forecast.
ALTER TABLE invoices ADD COLUMN paid_at TEXT NOT NULL DEFAULT '';

-- FieldCap tickets (table from 0001) gain what the merge needs: their ticket number, truck, service line,
-- the customer and unit they matched, and the app ticket they duplicate (counted once, the app's wins).
ALTER TABLE tickets ADD COLUMN ticket_no TEXT NOT NULL DEFAULT '';
ALTER TABLE tickets ADD COLUMN unit_no TEXT NOT NULL DEFAULT '';
ALTER TABLE tickets ADD COLUMN service TEXT NOT NULL DEFAULT '';
ALTER TABLE tickets ADD COLUMN customer_id TEXT;
ALTER TABLE tickets ADD COLUMN unit_id TEXT;
ALTER TABLE tickets ADD COLUMN dup_of TEXT;
ALTER TABLE tickets ADD COLUMN batch_id TEXT;
ALTER TABLE tickets ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
CREATE INDEX tickets_date ON tickets(work_date);

-- Every FieldCap file that came in, by upload or by email to the import address.
CREATE TABLE import_batches (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'fieldcap',
  source TEXT NOT NULL DEFAULT 'upload',     -- upload | email
  file TEXT NOT NULL DEFAULT '',
  from_addr TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '',
  rows INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- "Every weekday at 6, send me X." One row per person per report.
-- type: daily_ops | weekly_owner | weekly_customer | payroll_period
-- cadence: daily | weekdays | weekly (dow 0=Sunday) | period_end (the morning after each pay period closes)
CREATE TABLE report_schedules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,                     -- control-plane user who owns the schedule
  type TEXT NOT NULL,
  customer_id TEXT,                          -- weekly_customer only
  recipients TEXT NOT NULL DEFAULT '[]',     -- weekly_customer: customer contact emails (JSON)
  cadence TEXT NOT NULL DEFAULT 'daily',
  dow INTEGER NOT NULL DEFAULT 1,
  at_time TEXT NOT NULL DEFAULT '06:00',     -- local HH:MM in the company's timezone
  channels TEXT NOT NULL DEFAULT '["email","push"]',
  active INTEGER NOT NULL DEFAULT 1,
  approved INTEGER NOT NULL DEFAULT 0,       -- weekly_customer: an owner approved the first send
  auto_send INTEGER NOT NULL DEFAULT 0,      -- weekly_customer: after the first approval, send without review
  last_run_at TEXT NOT NULL DEFAULT '',
  next_run_at TEXT NOT NULL DEFAULT '',      -- UTC ISO
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX report_schedules_due ON report_schedules(active, next_run_at);

-- Each report written: the facts, the AI write-up, its citations, who it went to.
-- status: sent | awaiting_approval | declined | failed
CREATE TABLE report_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT,
  type TEXT NOT NULL,
  customer_id TEXT,
  period_from TEXT NOT NULL DEFAULT '', period_to TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  facts TEXT NOT NULL DEFAULT '{}',
  sources TEXT NOT NULL DEFAULT '[]',        -- JSON [{ref, label, url}]
  recipients TEXT NOT NULL DEFAULT '[]',     -- JSON [{email, user_id, channel, delivered}]
  status TEXT NOT NULL DEFAULT 'sent',
  error TEXT NOT NULL DEFAULT '',
  ai INTEGER NOT NULL DEFAULT 1,             -- 0 = the AI was unavailable and the facts were sent as written
  approved_by TEXT NOT NULL DEFAULT '', approved_at TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX report_runs_sched ON report_runs(schedule_id, created_at);
