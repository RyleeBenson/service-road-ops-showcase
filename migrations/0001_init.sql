-- Solutions Hub schema. Every fact the AI can cite lives in a table with a source and a stable key.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'sales',          -- owner | sales | field
  created_at TEXT NOT NULL
);

CREATE TABLE login_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  subscription TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Petrinex facility list (public). Source: Petrinex Alberta facility infrastructure, snapshot 2026-10-08.
CREATE TABLE facilities (
  id TEXT PRIMARY KEY,               -- e.g. ABBT0030001
  name TEXT NOT NULL,
  operator TEXT NOT NULL,
  type TEXT NOT NULL,
  subtype TEXT NOT NULL,
  status TEXT NOT NULL,
  lsd TEXT NOT NULL,
  lat REAL,
  lon REAL
);
CREATE INDEX facilities_operator ON facilities(operator);
CREATE INDEX facilities_latlon ON facilities(lat, lon);

-- AER ST1: well licences issued daily (public).
CREATE TABLE licences (
  licence TEXT PRIMARY KEY,
  issued_date TEXT NOT NULL,
  well_name TEXT NOT NULL,
  uwi TEXT NOT NULL,
  licensee TEXT NOT NULL,
  field TEXT NOT NULL,
  field_centre TEXT NOT NULL,
  purpose TEXT NOT NULL,
  well_type TEXT NOT NULL,
  substance TEXT NOT NULL,
  drilling TEXT NOT NULL,
  projected_depth_m REAL,
  zone TEXT NOT NULL,
  surface_lsd TEXT NOT NULL,
  lat REAL,
  lon REAL,
  source_file TEXT NOT NULL
);
CREATE INDEX licences_licensee ON licences(licensee);
CREATE INDEX licences_date ON licences(issued_date);

-- AER ST49: daily spud / drilling activity (public).
CREATE TABLE spuds (
  uwi TEXT NOT NULL,
  licence TEXT NOT NULL,
  well_name TEXT NOT NULL,
  contractor TEXT NOT NULL,
  rig TEXT NOT NULL,
  activity_at TEXT NOT NULL,
  field_centre TEXT NOT NULL,
  licensee TEXT NOT NULL,
  lat REAL,
  lon REAL,
  source_file TEXT NOT NULL,
  PRIMARY KEY (uwi, activity_at)
);
CREATE INDEX spuds_licensee ON spuds(licensee);

CREATE TABLE ingest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  file TEXT NOT NULL,
  rows INTEGER NOT NULL,
  ran_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);

-- FieldCap tickets, imported from a FieldCap export until API access is granted.
CREATE TABLE tickets (
  id TEXT PRIMARY KEY,
  customer TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  facility_id TEXT NOT NULL DEFAULT '',
  crew TEXT NOT NULL DEFAULT '',
  work_date TEXT NOT NULL,
  hours REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  imported_at TEXT NOT NULL,
  imported_by TEXT NOT NULL
);

-- Dispatch reports produced by the agent. evidence = JSON array of cited records.
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  question TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,           -- JSON report
  evidence TEXT NOT NULL,       -- JSON evidence ledger
  route TEXT NOT NULL DEFAULT '', -- JSON route geometry + order
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  sent_to TEXT NOT NULL DEFAULT ''
);
CREATE INDEX reports_user ON reports(user_id, created_at);
