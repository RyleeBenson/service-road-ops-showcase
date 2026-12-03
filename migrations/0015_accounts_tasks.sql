-- Sales engine, part 1: contacts as people, follow-up tasks, and email filed against accounts automatically.

-- Contacts become people at a customer or a prospect (opportunity): title, which sites they look after, last touch.
-- customer_id stays NOT NULL from 0003: a prospect's contact has customer_id '' and opportunity_id set.
ALTER TABLE contacts ADD COLUMN opportunity_id TEXT;
ALTER TABLE contacts ADD COLUMN site_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE contacts ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE contacts ADD COLUMN last_touch TEXT NOT NULL DEFAULT '';
ALTER TABLE contacts ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE contacts ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
CREATE INDEX contacts_customer ON contacts(customer_id);
CREATE INDEX contacts_email ON contacts(email);

-- Follow-ups with a due date and an owner. A push reminder goes out on the morning they are due.
-- source: manual | email (from a sorted email that needs a reply) | suggestion (an accepted AI next step) | service (a site due for service)
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL,                    -- local YYYY-MM-DD
  owner_user_id TEXT,                        -- control-plane user; NULL = unassigned (anyone in sales/office)
  customer_id TEXT, opportunity_id TEXT, contact_id TEXT, job_id TEXT, message_id TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  done_at TEXT NOT NULL DEFAULT '', done_by TEXT NOT NULL DEFAULT '',
  reminded_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX tasks_due ON tasks(done_at, due_date);
CREATE INDEX tasks_customer ON tasks(customer_id);

-- Sales activities can name the contact, and point at the email they were filed from (auto = filed by the app).
ALTER TABLE sales_activities ADD COLUMN contact_id TEXT;
ALTER TABLE sales_activities ADD COLUMN message_id TEXT;
ALTER TABLE sales_activities ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
CREATE INDEX sales_activities_cust ON sales_activities(customer_id, at);
CREATE INDEX sales_activities_msg ON sales_activities(message_id);
