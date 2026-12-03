-- Email routing rules: which incoming mail gets forwarded to whom (in-app + push; email copy optional).
CREATE TABLE email_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  match_category TEXT NOT NULL DEFAULT '',   -- request | complaint | invoice | quote | safety | schedule | ticket | '' (any)
  match_urgency TEXT NOT NULL DEFAULT '',    -- urgent | '' (any)
  match_text TEXT NOT NULL DEFAULT '',       -- optional keyword in subject/body
  forward_role TEXT NOT NULL DEFAULT '',     -- owner | dispatcher | office | sales
  forward_person TEXT,                       -- a specific employee (people.id)
  email_copy INTEGER NOT NULL DEFAULT 0,     -- also send an email copy to signed-up members
  active INTEGER NOT NULL DEFAULT 1,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
ALTER TABLE messages ADD COLUMN routed_to TEXT NOT NULL DEFAULT '';   -- "Dispatch (Dana)" etc.
ALTER TABLE messages ADD COLUMN routed_rule TEXT NOT NULL DEFAULT '';

-- Truck positions from telematics (Samsara, Geotab, Motive) or the demo feed.
CREATE TABLE unit_positions (
  unit_id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL,
  speed_kmh DOUBLE PRECISION, heading DOUBLE PRECISION,
  status TEXT NOT NULL DEFAULT '',            -- driving | on site | at yard | parked
  place TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'demo'
);

-- What the AI may use, per role and per employee. Missing row = default for the role.
CREATE TABLE ai_policy (
  scope TEXT NOT NULL,                       -- role | user
  key TEXT NOT NULL,                         -- role name or user id
  enabled INTEGER NOT NULL DEFAULT 1,
  areas TEXT NOT NULL DEFAULT '[]',          -- JSON list of allowed data areas
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);
