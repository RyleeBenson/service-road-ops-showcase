-- Owner home: the AI morning brief, written once per day per company and role.
CREATE TABLE briefs (
  company_id TEXT NOT NULL,
  day TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  numbers TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  PRIMARY KEY (company_id, day, role)
);

-- Pre-trip / post-trip inspections from the phone. A failed one takes the unit out of service.
CREATE TABLE inspections (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  person_id TEXT,
  kind TEXT NOT NULL DEFAULT 'pretrip',     -- pretrip | posttrip
  at TEXT NOT NULL,
  passed INTEGER NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',         -- JSON [{item, ok, note}]
  odometer_km INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  photo TEXT,                               -- small JPEG data URL of a defect
  author TEXT NOT NULL DEFAULT ''
);
CREATE INDEX inspections_unit ON inspections(unit_id, at);
