-- Quotes: built from the price book and customer rates, sent with a private link (signature optional), and an
-- accepted quote becomes the job and the customer's ticket rates in two clicks.
-- status: draft | sent | accepted | declined | void   (expired = sent and past valid_until; computed)
CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  customer_id TEXT,                          -- set for a customer, or once a prospect becomes one
  opportunity_id TEXT,                       -- the deal it belongs to (prospects have no customer yet)
  site_id TEXT, contact_id TEXT,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  est_date TEXT NOT NULL DEFAULT '',         -- when the work would start (YYYY-MM-DD), carried to the job
  hours REAL NOT NULL DEFAULT 8,             -- hours per day on the job, carried to the job
  needs TEXT NOT NULL DEFAULT '[]',          -- JSON [{type, qty}], carried to the job
  valid_until TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  subtotal REAL NOT NULL DEFAULT 0, gst REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  approval_token TEXT, sent_to TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '',
  accepted_name TEXT NOT NULL DEFAULT '', signature TEXT NOT NULL DEFAULT '', accepted_at TEXT NOT NULL DEFAULT '', accepted_via TEXT NOT NULL DEFAULT '',
  po TEXT NOT NULL DEFAULT '',
  decline_reason TEXT NOT NULL DEFAULT '',
  job_id TEXT,                               -- the job made from the accepted quote
  notes TEXT NOT NULL DEFAULT '',            -- internal, never shown to the customer
  sample INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX quotes_customer ON quotes(customer_id);
CREATE INDEX quotes_status ON quotes(status);
CREATE UNIQUE INDEX quotes_token ON quotes(approval_token);

CREATE TABLE quote_lines (
  id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL,
  price_item_id TEXT,
  code TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'equipment',
  uom TEXT NOT NULL DEFAULT 'hr',
  qty REAL NOT NULL DEFAULT 0,
  rate REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  book_rate REAL,                            -- the price book rate when the line was added
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX quote_lines_quote ON quote_lines(quote_id);
