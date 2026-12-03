-- Safety: hazard assessments (FLHA), tailgate meetings, near misses and incidents, corrective actions,
-- and journey management (check-in / check-out for crews driving to and working at remote sites).

-- kind: flha | tailgate | near_miss | incident
-- status: submitted (signed by the crew) | reviewed (a supervisor read it) | open | investigating | closed (incidents)
CREATE TABLE safety_forms (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  client_id TEXT,                            -- set by a phone that filled the form in offline, so a resync never duplicates it
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted',
  job_id TEXT, booking_id TEXT, customer_id TEXT, site_id TEXT, unit_id TEXT,
  person_id TEXT,                            -- who filled it in
  author TEXT NOT NULL DEFAULT '',
  form_date TEXT NOT NULL,                   -- the local day it applies to
  happened_at TEXT NOT NULL DEFAULT '',      -- incidents: when it happened (local YYYY-MM-DDTHH:MM)
  location TEXT NOT NULL DEFAULT '',
  lat REAL, lon REAL,
  title TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT '',         -- incidents: near_miss | first_aid | medical_aid | lost_time | property | spill | vehicle
  data TEXT NOT NULL DEFAULT '{}',           -- the answers (JSON)
  hazards TEXT NOT NULL DEFAULT '[]',        -- FLHA: [{hazard, controls, risk}]
  crew TEXT NOT NULL DEFAULT '[]',           -- who signed: [{person_id, name, signature, signed_at}]
  share_customer INTEGER NOT NULL DEFAULT 1, -- visible in the customer's portal
  reviewed_by TEXT NOT NULL DEFAULT '', reviewed_at TEXT NOT NULL DEFAULT '', review_note TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX safety_forms_kind ON safety_forms(kind, form_date);
CREATE INDEX safety_forms_job ON safety_forms(job_id);
CREATE INDEX safety_forms_booking ON safety_forms(booking_id);
CREATE UNIQUE INDEX safety_forms_client ON safety_forms(client_id);

CREATE TABLE safety_photos (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL,
  data TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX safety_photos_form ON safety_photos(form_id);

-- Corrective actions from an incident or near miss.
CREATE TABLE safety_actions (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL,
  what TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  done_at TEXT NOT NULL DEFAULT '', done_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX safety_actions_form ON safety_actions(form_id);

-- One journey per person per booking: yard → site → (working) → back.
-- status: travelling | on_site | returning | closed
CREATE TABLE journeys (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  unit_id TEXT, job_id TEXT, booking_id TEXT,
  status TEXT NOT NULL DEFAULT 'travelling',
  from_label TEXT NOT NULL DEFAULT '', to_label TEXT NOT NULL DEFAULT '',
  to_lat REAL, to_lon REAL,
  depart_at TEXT NOT NULL,                   -- UTC ISO
  eta_at TEXT NOT NULL DEFAULT '',
  arrived_at TEXT NOT NULL DEFAULT '', left_at TEXT NOT NULL DEFAULT '', closed_at TEXT NOT NULL DEFAULT '',
  last_checkin_at TEXT NOT NULL DEFAULT '',
  next_due_at TEXT NOT NULL,                 -- check in by this time or the alerts start
  interval_min INTEGER NOT NULL DEFAULT 120,
  lat REAL, lon REAL,                        -- last position the phone sent
  alert_level INTEGER NOT NULL DEFAULT 0,    -- 0 fine, 1 the person was reminded, 2 dispatch was alerted
  escalated_at TEXT NOT NULL DEFAULT '',
  safe_by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX journeys_status ON journeys(status, next_due_at);
CREATE INDEX journeys_person ON journeys(person_id, created_at);
