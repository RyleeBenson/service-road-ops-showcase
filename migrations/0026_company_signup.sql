-- Company sign-up with manual approval (2026-12-01).
-- A new sign-up asks for a company workspace (plan_requests, plan='team'); Service Road approves it on the
-- admin screen, which creates the company in its own Postgres schema and makes the requester the owner.
-- 0025 was removed from master (see CHANGELOG); this is the next number.

-- Owners add people to their company by email. The person joins with that role on their first sign-in.
CREATE TABLE IF NOT EXISTS company_invites (
  company_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  invited_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (company_id, email)
);

-- What the requester asked for, and the company an approval created.
ALTER TABLE plan_requests ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/Edmonton';
ALTER TABLE plan_requests ADD COLUMN company_id TEXT;
