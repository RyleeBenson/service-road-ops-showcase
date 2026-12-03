-- CRM: the sales pipeline (prospects from AER activity through to won work) and every sales touch.
CREATE TABLE opportunities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  customer_id TEXT,                         -- set once they're a customer
  operator_key TEXT NOT NULL DEFAULT '',    -- AER licensee name: links licences, spuds, facilities
  stage TEXT NOT NULL DEFAULT 'prospect',   -- prospect | contacted | meeting | quoted | won | lost
  value REAL,                               -- estimated annual or job value ($)
  owner TEXT NOT NULL DEFAULT '',           -- salesperson
  next_step TEXT NOT NULL DEFAULT '',
  next_date TEXT,
  source TEXT NOT NULL DEFAULT 'manual',    -- aer | manual | portal | referral
  lost_reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT
);
CREATE INDEX opportunities_stage ON opportunities(stage);

CREATE TABLE sales_activities (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT,
  customer_id TEXT,
  kind TEXT NOT NULL,                       -- call | email | meeting | visit | quote | note
  at TEXT NOT NULL,
  summary TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '',
  by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sales_activities_opp ON sales_activities(opportunity_id, at);
CREATE INDEX sales_activities_at ON sales_activities(at);
