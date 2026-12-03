-- Access tiers for the public facility and market tool (docs/TIERS-PLAN.md), Team mode and dashboards.
-- Control-plane tables (read and written through the DB binding); like every migration it also runs on the
-- company databases, where these tables stay empty.

-- Public accounts: a username and a short profile. kind='public' means the person signed up on /explore and
-- does not join a company; kind='ops' is everyone else (staff of a company, as before).
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN profile TEXT NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'ops';
CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username);

-- Who has which paid plan. Granted by hand by the platform owner until billing is connected (source='manual');
-- a later checkout writes the same row with source='stripe'. company_id rows describe a Team.
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  company_id TEXT,
  plan TEXT NOT NULL,                       -- individual | team
  status TEXT NOT NULL DEFAULT 'active',    -- active | ended
  source TEXT NOT NULL DEFAULT 'manual',
  period_end TEXT,                          -- YYYY-MM-DD, NULL = until ended
  granted_by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS subscriptions_user ON subscriptions(user_id, status);
CREATE INDEX IF NOT EXISTS subscriptions_company ON subscriptions(company_id, status);

-- "Start Individual" / "Talk to us about Teams": a request the platform owner answers by granting a plan.
CREATE TABLE IF NOT EXISTS plan_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',      -- open | granted | declined
  created_at TEXT NOT NULL,
  answered_at TEXT,
  answered_by TEXT NOT NULL DEFAULT ''
);

-- Market or Team mode, per person per company. A company can lock everyone into Team mode (settings.teamLock).
ALTER TABLE memberships ADD COLUMN mode TEXT NOT NULL DEFAULT 'market';

-- Dashboards a person builds. company_id set = a Team dashboard (team widgets read that company's records through
-- the normal role-checked API); shared_role set = the owner published it to everyone with that role.
CREATE TABLE IF NOT EXISTS dashboards (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  company_id TEXT,
  mode TEXT NOT NULL,                       -- market | team
  name TEXT NOT NULL DEFAULT '',
  widgets TEXT NOT NULL DEFAULT '[]',
  shared_role TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dashboards_user ON dashboards(user_id, mode);
CREATE INDEX IF NOT EXISTS dashboards_company ON dashboards(company_id, shared_role);

-- Industry headlines (public RSS feeds: title, link, source, date; we link out, we don't copy articles) and
-- end-of-day share prices (filled only once the founder approves a data source).
CREATE TABLE IF NOT EXISTS news_items (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  link TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS news_items_published ON news_items(published_at);
CREATE TABLE IF NOT EXISTS stock_prices (
  symbol TEXT NOT NULL,
  day TEXT NOT NULL,
  close REAL NOT NULL,
  change_pct REAL,
  source TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (symbol, day)
);

-- AI usage per person per month for people outside a company (Individual plan cap) and cached sourced write-ups.
CREATE TABLE IF NOT EXISTS ai_usage (
  user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  questions INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, month)
);
CREATE TABLE IF NOT EXISTS writeups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  topic TEXT NOT NULL,                      -- area:<lsd or town> | operator:<name> | facility:<id>
  body TEXT NOT NULL,                       -- JSON { title, paragraphs:[{text, cites:[n]}], sources:[{n,label,url}] }
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS writeups_user ON writeups(user_id, created_at);
