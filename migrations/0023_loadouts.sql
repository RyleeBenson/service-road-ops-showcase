-- Load lists: what goes out with each booking (extra trucks or trailers, tagged equipment, parts and supplies), the
-- offer each crew member gets, and each person's usual kit. When a crew member accepts, the trucks are booked onto the
-- job, the equipment is checked out to them for the job, parts move onto the truck, and a confirmation goes out.
CREATE TABLE IF NOT EXISTS loadout_items (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  job_id TEXT,
  kind TEXT NOT NULL,                       -- unit | asset | item
  ref_id TEXT NOT NULL,                     -- units.id, assets.id or items.id
  qty REAL NOT NULL DEFAULT 1,
  from_place TEXT,                          -- items: where the stock comes from (a location or bin asset)
  status TEXT NOT NULL DEFAULT 'planned',   -- planned | out | returned
  booking_ref TEXT,                         -- kind=unit: the booking created for it on accept
  note TEXT NOT NULL DEFAULT '',
  added_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS loadout_items_booking ON loadout_items(booking_id);

CREATE TABLE IF NOT EXISTS dispatch_offers (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',      -- sent | accepted | declined | changes
  note TEXT NOT NULL DEFAULT '',            -- the change they asked for, or why they declined
  sent_at TEXT NOT NULL,
  responded_at TEXT NOT NULL DEFAULT '',
  via TEXT NOT NULL DEFAULT '',             -- app | text | dispatch
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dispatch_offers_booking ON dispatch_offers(booking_id, person_id);

-- The gear a person usually takes: added to their load list automatically when they're booked.
CREATE TABLE IF NOT EXISTS person_kit (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL,                       -- asset | item
  ref_id TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  from_place TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS person_kit_person ON person_kit(person_id);
