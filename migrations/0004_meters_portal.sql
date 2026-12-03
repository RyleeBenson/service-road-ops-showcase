-- Service by km and engine hours (not only by date), meter history, and the customer portal role.
ALTER TABLE units ADD COLUMN service_interval_hours INTEGER;
ALTER TABLE units ADD COLUMN last_service_hours INTEGER;

-- Odometer / engine-hour readings: typed in by the shop or a driver now, from telematics (Samsara/Geotab/Motive) later.
CREATE TABLE meter_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  at TEXT NOT NULL,
  odometer_km INTEGER,
  engine_hours INTEGER,
  source TEXT NOT NULL DEFAULT 'manual',      -- manual | pretrip | telematics
  by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX meter_readings_unit ON meter_readings(unit_id, at);

-- A customer contact who signs in sees only their own company's jobs (role 'customer').
ALTER TABLE memberships ADD COLUMN customer_id TEXT;
