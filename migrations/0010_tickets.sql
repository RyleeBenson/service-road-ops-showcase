-- Field tickets → customer approval → invoices. The billing loop.

-- Price book. customer_id '' = the standard rate; a customer row with the same code overrides it.
CREATE TABLE price_items (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'equipment',    -- equipment | labour | mileage | standby | material | fee
  unit_type TEXT NOT NULL DEFAULT '',        -- unit_types.code this rate applies to (equipment, standby)
  uom TEXT NOT NULL DEFAULT 'hr',            -- hr | day | km | each | m3 | L
  rate REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX price_items_cust ON price_items(customer_id, code);

-- One ticket per truck per job per day.
-- status: draft | submitted (waiting on the customer) | signed (customer approved) | approved (office) | disputed | invoiced | void
CREATE TABLE field_tickets (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  client_id TEXT,                            -- set by a phone that made the ticket offline, so a resync never duplicates it
  job_id TEXT, booking_id TEXT,
  customer_id TEXT NOT NULL,
  site_id TEXT, unit_id TEXT,
  work_date TEXT NOT NULL,
  start_at TEXT NOT NULL DEFAULT '', end_at TEXT NOT NULL DEFAULT '',
  km REAL NOT NULL DEFAULT 0,
  crew TEXT NOT NULL DEFAULT '[]',           -- JSON [{person_id,name,role}]
  po TEXT NOT NULL DEFAULT '', afe TEXT NOT NULL DEFAULT '', cost_code TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  subtotal REAL NOT NULL DEFAULT 0, gst REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  signed_name TEXT NOT NULL DEFAULT '', signature TEXT NOT NULL DEFAULT '', signed_at TEXT NOT NULL DEFAULT '', signed_via TEXT NOT NULL DEFAULT '',
  approval_token TEXT, approval_email TEXT NOT NULL DEFAULT '',
  dispute_reason TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT '', approved_at TEXT NOT NULL DEFAULT '',
  invoice_id TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX field_tickets_status ON field_tickets(status, work_date);
CREATE INDEX field_tickets_job ON field_tickets(job_id);
CREATE INDEX field_tickets_cust ON field_tickets(customer_id, work_date);
CREATE UNIQUE INDEX field_tickets_client ON field_tickets(client_id);
CREATE UNIQUE INDEX field_tickets_token ON field_tickets(approval_token);

CREATE TABLE ticket_lines (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  price_item_id TEXT,
  code TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'equipment',
  uom TEXT NOT NULL DEFAULT 'hr',
  qty REAL NOT NULL DEFAULT 0,
  rate REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  book_rate REAL,                            -- what the price book said when the line was added
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ticket_lines_ticket ON ticket_lines(ticket_id);

CREATE TABLE ticket_photos (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  data TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX ticket_photos_ticket ON ticket_photos(ticket_id);

-- Every change to a ticket, who made it and what it was.
CREATE TABLE ticket_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX ticket_log_ticket ON ticket_log(ticket_id);

-- status: draft | sent | paid | void
CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  issue_date TEXT NOT NULL, due_date TEXT NOT NULL,
  po TEXT NOT NULL DEFAULT '', afe TEXT NOT NULL DEFAULT '',
  subtotal REAL NOT NULL DEFAULT 0, gst REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  exported_at TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX invoices_cust ON invoices(customer_id, issue_date);

ALTER TABLE customers ADD COLUMN terms_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE customers ADD COLUMN requires_po INTEGER NOT NULL DEFAULT 0;
