-- Test accounts: one per role, for trying the app from every perspective with real sign-ins (not just "view as").
-- They sign in with an owner-issued link instead of an emailed code, and can be removed in one step.
ALTER TABLE users ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
CREATE TABLE test_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
