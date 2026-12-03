-- Plug-in connectors: every outside system (email, fuel/company cards, accounting, telematics, FieldCap) feeds
-- the same normalized tables, whether it's connected live, uploaded as a file, or running on demo data.
CREATE TABLE connectors (
  company_id TEXT NOT NULL,
  provider TEXT NOT NULL,                  -- m365, google, imap, wex, corpay, petropass, shellfleet, bankcsv, quickbooks, sage, samsara, geotab, motive, fieldcap
  status TEXT NOT NULL DEFAULT 'off',      -- off | demo | connected | error
  config TEXT NOT NULL DEFAULT '{}',
  last_sync TEXT,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, provider)
);

-- Company email, sorted by the AI and filed against customers and jobs.
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  received_at TEXT NOT NULL,
  mailbox TEXT NOT NULL DEFAULT '',        -- which company inbox (dispatch@, office@, a person)
  from_name TEXT NOT NULL DEFAULT '',
  from_addr TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  customer_id TEXT, job_id TEXT,
  category TEXT NOT NULL DEFAULT 'other',  -- request | complaint | invoice | quote | ticket | schedule | safety | other
  urgency TEXT NOT NULL DEFAULT 'normal',  -- urgent | normal | low
  needs_reply INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  amount REAL,
  state TEXT NOT NULL DEFAULT 'new',       -- new | done
  sorted_at TEXT,
  sample INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX messages_received ON messages(received_at);

-- Fuel and company card charges, matched to the employee, the truck they were on and the job that day.
CREATE TABLE card_transactions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  posted_at TEXT NOT NULL,                 -- local 'YYYY-MM-DDTHH:MM'
  card TEXT NOT NULL DEFAULT '',           -- last 4
  cardholder TEXT NOT NULL DEFAULT '',
  person_id TEXT, unit_id TEXT, job_id TEXT,
  merchant TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other',  -- fuel | parts | meals | lodging | supplies | other
  litres REAL,
  amount REAL NOT NULL,
  odometer_km INTEGER,
  flags TEXT NOT NULL DEFAULT '[]',        -- JSON ["no booking that day", ...]
  review TEXT NOT NULL DEFAULT 'open',     -- open | ok | query
  review_note TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX card_tx_posted ON card_transactions(posted_at);

-- Which card belongs to whom (and which truck, for truck-assigned fuel cards).
CREATE TABLE card_assignments (
  card TEXT PRIMARY KEY,
  person_id TEXT, unit_id TEXT,
  provider TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0
);
