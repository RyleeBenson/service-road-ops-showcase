-- Company records (route forward, Phase 3): every file or note the company keeps (rate sheets, MSAs, permits,
-- tickets on paper, photos, certificates), linked to a job, truck, person or customer, with the text the AI read
-- from it, and which roles may see it. Searched by Ask (search_records) with the same role rules.
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'document',   -- document | photo | rate_sheet | msa | permit | certificate | note | email
  source TEXT NOT NULL DEFAULT 'upload',   -- upload | email | capture | phone | import
  file_id TEXT,
  body TEXT NOT NULL DEFAULT '',           -- text typed or read by the AI, used for search and answers
  job_id TEXT, unit_id TEXT, person_id TEXT, customer_id TEXT,
  roles TEXT NOT NULL DEFAULT 'owner,dispatcher,office',
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_created ON documents(created_at);
CREATE INDEX IF NOT EXISTS documents_job ON documents(job_id);
CREATE INDEX IF NOT EXISTS documents_customer ON documents(customer_id);
