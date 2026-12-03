-- Site-visit routes (facility browser): each person plans the facilities they'll visit on a day. Everyone who can
-- browse facilities sees who else has a facility on their route, so two salespeople don't call on the same site.
CREATE TABLE IF NOT EXISTS route_stops (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  facility_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  operator TEXT NOT NULL DEFAULT '',
  lsd TEXT NOT NULL DEFAULT '',
  lat REAL, lon REAL,
  note TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS route_stops_user_day ON route_stops(user_id, day);
CREATE INDEX IF NOT EXISTS route_stops_facility ON route_stops(facility_id, day);
