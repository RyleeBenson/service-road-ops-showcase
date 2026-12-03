-- Service Road Ops, phases 1–2: control plane + the operations core (fleet, people, customers, jobs, bookings).
--
-- Control plane (one per Service Road install): companies, memberships, connector tokens.
-- Tenant data (one D1 per company): everything below the line. Pilot Field Co is the first
-- company and its tenant tables live in this same database (binding DB); companies.db_binding names
-- the D1 binding a company's data lives in, so the next company gets its own database.

-- ================= control plane =================
CREATE TABLE companies (
  id TEXT PRIMARY KEY,                 -- slug, e.g. pilot
  name TEXT NOT NULL,
  db_binding TEXT NOT NULL DEFAULT 'DB',
  timezone TEXT NOT NULL DEFAULT 'America/Edmonton',
  settings TEXT NOT NULL DEFAULT '{}', -- JSON: day start/end, fatigue limits, auto crew sheets
  created_at TEXT NOT NULL
);

-- role: owner | dispatcher | office | field | sales
CREATE TABLE memberships (
  user_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  role TEXT NOT NULL,
  person_id TEXT,                      -- links a sign-in to an employee record in the tenant
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, company_id)
);

-- OAuth tokens for Google / Microsoft / QuickBooks / telematics, encrypted with a per-tenant key (phase 6).
CREATE TABLE connector_tokens (
  company_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, provider)
);

INSERT INTO companies (id, name, db_binding, created_at) VALUES ('pilot', 'Pilot Field Co', 'DB', '2026-11-27T00:00:00Z');
-- Everyone already signed up joins Pilot Field Co; existing roles map across (sales stays sales).
INSERT INTO memberships (user_id, company_id, role, created_at)
  SELECT id, 'pilot', CASE role WHEN 'owner' THEN 'owner' WHEN 'field' THEN 'field' ELSE 'sales' END, created_at FROM users;

-- ================= tenant =================
CREATE TABLE yards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat REAL, lon REAL,
  sample INTEGER NOT NULL DEFAULT 0
);

-- What a unit type needs from the person driving or running it.
CREATE TABLE unit_types (
  code TEXT PRIMARY KEY,               -- vac, hydrovac, pressure, picker, tractor, ...
  label TEXT NOT NULL,
  licence_class INTEGER NOT NULL DEFAULT 5,  -- Alberta class required (1 covers 1–5, 3 covers 3 and 5)
  air_brake INTEGER NOT NULL DEFAULT 0,      -- needs the Q (air brake) endorsement
  tickets TEXT NOT NULL DEFAULT '[]',        -- JSON array of required ticket names
  crew_size INTEGER NOT NULL DEFAULT 1,
  powered INTEGER NOT NULL DEFAULT 1,        -- 0 = trailer/tank/light tower: no driver of its own
  sort INTEGER NOT NULL DEFAULT 50
);

CREATE TABLE units (
  id TEXT PRIMARY KEY,
  unit_no TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  make TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', year INTEGER,
  vin TEXT NOT NULL DEFAULT '', plate TEXT NOT NULL DEFAULT '',
  yard_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',     -- active | in_shop | out_of_service | retired (assigned/available are computed)
  status_note TEXT NOT NULL DEFAULT '',
  reg_expiry TEXT, cvip_expiry TEXT,
  odometer_km INTEGER, engine_hours INTEGER,
  service_interval_days INTEGER, service_interval_km INTEGER,
  last_service_date TEXT, last_service_km INTEGER,
  service_due_date TEXT,                     -- availability is blocked from this date until serviced
  capacity TEXT NOT NULL DEFAULT '',         -- e.g. 16 m³, 35 t
  day_rate REAL,
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX units_type ON units(type);

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position TEXT NOT NULL DEFAULT '',          -- operator, swamper, supervisor, dispatcher, mechanic
  yard_id TEXT,
  phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  licence_class INTEGER,                      -- Alberta class 1–7
  air_brake INTEGER NOT NULL DEFAULT 0,
  licence_expiry TEXT,
  status TEXT NOT NULL DEFAULT 'active',      -- active | leave | inactive
  on_call TEXT NOT NULL DEFAULT '',           -- free text rota note for now
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE certifications (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL,                         -- H2S Alive, Standard First Aid, TDG, Ground Disturbance 201 ...
  issued TEXT, expires TEXT
);
CREATE INDEX certifications_person ON certifications(person_id);

CREATE TABLE time_off (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,   -- inclusive dates
  reason TEXT NOT NULL DEFAULT ''
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  operator_key TEXT NOT NULL DEFAULT '',      -- AER/Petrinex licensee name, links market data
  msa_status TEXT NOT NULL DEFAULT 'none',    -- signed | pending | none
  rate_note TEXT NOT NULL DEFAULT '',
  billing_email TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT ''
);

CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  lsd TEXT NOT NULL DEFAULT '',
  facility_id TEXT NOT NULL DEFAULT '',       -- Petrinex facility ID when known
  lat REAL, lon REAL,
  access_notes TEXT NOT NULL DEFAULT ''
);

-- status: requested | scheduled | dispatched | on_site | complete | ticketed | invoiced | cancelled
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL,
  site_id TEXT,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested',
  priority TEXT NOT NULL DEFAULT 'normal',    -- normal | urgent
  req_date TEXT NOT NULL,                     -- requested day (YYYY-MM-DD)
  req_start TEXT NOT NULL DEFAULT '07:00',    -- local HH:MM
  hours REAL NOT NULL DEFAULT 8,
  needs TEXT NOT NULL DEFAULT '[]',           -- JSON [{type, qty}]
  crew_size INTEGER NOT NULL DEFAULT 1,       -- people per powered unit
  contact_id TEXT,
  po TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX jobs_date ON jobs(req_date);
CREATE INDEX jobs_customer ON jobs(customer_id);

-- A block of a unit's time. kind: job | maintenance | reserved. start/end are local ISO 'YYYY-MM-DDTHH:MM'.
CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  job_id TEXT,
  kind TEXT NOT NULL DEFAULT 'job',
  start_at TEXT NOT NULL, end_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX bookings_unit ON bookings(unit_id, start_at);
CREATE INDEX bookings_job ON bookings(job_id);
CREATE INDEX bookings_time ON bookings(start_at, end_at);

-- Who rides with a booking. role: operator | swamper | supervisor
CREATE TABLE crew (
  booking_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  PRIMARY KEY (booking_id, person_id)
);
CREATE INDEX crew_person ON crew(person_id);

-- The timeline: one row per thing that happened, filed against every entity it touched.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,                         -- created | booked | unbooked | status | maintenance | import | note | sheet | cert
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE event_links (
  event_id INTEGER NOT NULL,
  entity TEXT NOT NULL,                       -- unit | person | customer | job | site
  entity_id TEXT NOT NULL,
  PRIMARY KEY (event_id, entity, entity_id)
);
CREATE INDEX event_links_entity ON event_links(entity, entity_id, event_id);
