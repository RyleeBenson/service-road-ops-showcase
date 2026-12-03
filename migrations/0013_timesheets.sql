-- Timesheets and payroll: one sheet per person per day, drafted from the board, field tickets and journey
-- check-ins, confirmed by the crew, approved by the office, exported to payroll by pay period.

-- status: draft | submitted | approved | exported
CREATE TABLE timesheets (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  work_date TEXT NOT NULL,                   -- local YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'draft',
  start_at TEXT NOT NULL DEFAULT '', end_at TEXT NOT NULL DEFAULT '',   -- local YYYY-MM-DDTHH:MM
  break_min INTEGER NOT NULL DEFAULT 0,
  hours REAL NOT NULL DEFAULT 0,             -- paid hours for the day
  loa INTEGER NOT NULL DEFAULT 0,            -- living-out allowance (stayed out of town)
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'auto',       -- auto | crew | office
  submitted_at TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT '', approved_at TEXT NOT NULL DEFAULT '',
  exported_at TEXT NOT NULL DEFAULT '', export_id TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
-- Not unique: the nightly demo roll shifts dates row by row. The app keeps one sheet per person per day.
CREATE INDEX timesheets_person_day ON timesheets(person_id, work_date);
CREATE INDEX timesheets_day ON timesheets(work_date, status);

-- Where the hours went: per job / truck, and what kind of time it was.
-- kind: work | travel | standby | shop | training
CREATE TABLE timesheet_lines (
  id TEXT PRIMARY KEY,
  timesheet_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'work',
  job_id TEXT, booking_id TEXT, unit_id TEXT,
  hours REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX timesheet_lines_sheet ON timesheet_lines(timesheet_id);
CREATE INDEX timesheet_lines_job ON timesheet_lines(job_id);

CREATE TABLE pay_exports (
  id TEXT PRIMARY KEY,
  period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  people INTEGER NOT NULL DEFAULT 0,
  totals TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Hourly pay rates live apart from people, so no people endpoint can ever return them.
-- Read only by payroll (owner, office): gross pay in the export and labour cost per job.
CREATE TABLE pay_rates (
  person_id TEXT PRIMARY KEY,
  rate REAL,
  employee_no TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
