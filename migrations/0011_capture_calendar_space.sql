-- Capture (scan a photo, PDF or text into records), supplier costs, calendar feeds, and the shared space.

-- Every scan, kept so the office can see what the AI read and what it became.
-- kind: field_ticket | supplier_invoice | whiteboard | work_order | event | message
CREATE TABLE captures (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'review',     -- review | applied | discarded
  source TEXT NOT NULL DEFAULT 'photo',      -- photo | pdf | text
  input_text TEXT NOT NULL DEFAULT '',
  files TEXT NOT NULL DEFAULT '[]',          -- JSON [data URL], first few pages / photos
  extracted TEXT NOT NULL DEFAULT '{}',      -- what the AI read
  result TEXT NOT NULL DEFAULT '',           -- what it became, e.g. "ticket:ft-123"
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX captures_created ON captures(created_at);

-- Money going out: supplier invoices and receipts, filed against a truck and/or job.
CREATE TABLE costs (
  id TEXT PRIMARY KEY,
  vendor TEXT NOT NULL,
  ref TEXT NOT NULL DEFAULT '',              -- vendor's invoice / receipt number
  cost_date TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',    -- fuel | parts | repairs | disposal | rental | tires | other
  subtotal REAL NOT NULL DEFAULT 0, gst REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  unit_id TEXT, job_id TEXT,
  description TEXT NOT NULL DEFAULT '',
  capture_id TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX costs_date ON costs(cost_date);
CREATE INDEX costs_unit ON costs(unit_id);
CREATE INDEX costs_job ON costs(job_id);

-- Calendar subscription links (Google, Apple, Outlook). The token is the key; revoke by deleting the row.
-- kind: me (a person's own work) | company (all jobs) | unit | customer
CREATE TABLE cal_feeds (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- Team channels. roles: JSON list of roles that can see and post.
CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  roles TEXT NOT NULL DEFAULT '["owner","dispatcher","office","field","sales"]',
  sort INTEGER NOT NULL DEFAULT 0,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  parent_id TEXT,                            -- set for replies in a thread
  user_id TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL,
  author_role TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',             -- optional record it's about, e.g. "job:j-24202"
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, edited_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX posts_channel ON posts(channel_id, created_at);
CREATE INDEX posts_parent ON posts(parent_id);

-- Comment threads on any record. visibility: JSON list of roles that can read it ("customer" = the job's customer).
-- entity: job | ticket | unit | customer | invoice | person
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL,
  author_role TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT '["owner","dispatcher","office","field","sales"]',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, edited_at TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX comments_entity ON comments(entity, entity_id, created_at);

-- Where each person last read each channel (for unread counts).
CREATE TABLE space_reads (
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (user_id, channel_id)
);
