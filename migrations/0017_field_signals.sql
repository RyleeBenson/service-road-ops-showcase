-- Field signals (docs/FIELD-SIGNALS-PLAN.md): files kept out of the main tables, observations from phones,
-- tags and (later) telematics and cameras, job photos, AI job summaries and day reports, tagged assets and inventory.

-- Files: photos and other uploads. data holds a data URL until blob storage is configured (BLOB_SAS_URL);
-- then blob_key names the object and data is empty.
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL DEFAULT 'image/jpeg',
  bytes INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL DEFAULT '',
  blob_key TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- One row per thing that physically happened: a clock tap, a tag scan, a photo, a truck event.
CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                       -- clock | scan | photo | telematics | camera | policy
  action TEXT NOT NULL DEFAULT '',          -- clock: start | arrived | leaving | end; scan: take | return | problem | count | view
  at TEXT NOT NULL,                         -- UTC ISO
  work_date TEXT NOT NULL DEFAULT '',       -- local YYYY-MM-DD
  person_id TEXT, user_id TEXT NOT NULL DEFAULT '',
  job_id TEXT, booking_id TEXT, unit_id TEXT, asset_id TEXT,
  lat REAL, lon REAL, accuracy REAL,
  distance_m REAL,                          -- clock: how far from the booked site
  note TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS observations_person_day ON observations(person_id, work_date);
CREATE INDEX IF NOT EXISTS observations_job ON observations(job_id);

CREATE TABLE IF NOT EXISTS job_photos (
  id TEXT PRIMARY KEY,
  job_id TEXT, booking_id TEXT,
  file_id TEXT NOT NULL,
  person_id TEXT, author TEXT NOT NULL DEFAULT '',
  taken_at TEXT NOT NULL,                   -- UTC ISO
  work_date TEXT NOT NULL DEFAULT '',
  lat REAL, lon REAL,
  caption TEXT NOT NULL DEFAULT '',
  matched_by TEXT NOT NULL DEFAULT '',      -- chosen | booking | site | none
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_photos_job ON job_photos(job_id, work_date);

-- The pinned summary at the top of a job's story. Rebuilt on request, never sent anywhere.
CREATE TABLE IF NOT EXISTS job_summaries (
  id TEXT PRIMARY KEY,                      -- the job id
  lines TEXT NOT NULL DEFAULT '[]',         -- [{text, cites:[entry ids]}]
  entries INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- The day's job report drafted from photos and records. A person approves it; office shares it with the customer.
CREATE TABLE IF NOT EXISTS job_reports (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',     -- draft | approved | shared
  title TEXT NOT NULL DEFAULT '',
  sections TEXT NOT NULL DEFAULT '[]',      -- [{text, photos:[photo ids], cites:[entry ids]}]
  flags TEXT NOT NULL DEFAULT '[]',         -- [text]
  created_by TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT '', approved_at TEXT NOT NULL DEFAULT '',
  shared_by TEXT NOT NULL DEFAULT '', shared_at TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_reports_job ON job_reports(job_id, work_date);

-- Anything with a QR / NFC label: trucks, trailers, tools, parts bins, lockboxes, yard locations.
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,                -- printed on the label; the label opens /t/<code>
  kind TEXT NOT NULL DEFAULT 'tool',        -- unit | trailer | tool | bin | lockbox | location
  name TEXT NOT NULL,
  unit_id TEXT,                             -- kind=unit: the fleet unit
  home_id TEXT,                             -- where it lives when not out (an asset of kind location)
  holder_person_id TEXT, job_id TEXT,       -- who has it and on which job, while out
  out_at TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'in',        -- in | out | problem | retired
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- Inventory: items, quantity per place (a location asset or a truck), and every movement.
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  uom TEXT NOT NULL DEFAULT 'each',
  min_qty REAL NOT NULL DEFAULT 0,
  reorder_qty REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  supplier TEXT NOT NULL DEFAULT '',
  bin_id TEXT,                              -- the labelled bin it lives in, if any
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stock (
  id TEXT PRIMARY KEY,                      -- item_id|place_id
  item_id TEXT NOT NULL,
  place_id TEXT NOT NULL,                   -- asset id (location or bin) or unit id
  qty REAL NOT NULL DEFAULT 0,
  counted_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stock_moves (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  from_place TEXT, to_place TEXT,           -- null from = received; null to = used on a job
  qty REAL NOT NULL,
  job_id TEXT, person_id TEXT,
  kind TEXT NOT NULL DEFAULT 'move',        -- receive | move | use | count
  actor TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  sample INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS stock_moves_item ON stock_moves(item_id, at);
