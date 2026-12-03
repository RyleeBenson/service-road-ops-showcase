-- Text messages (control plane). One Service Road sending number serves every company; each message records which
-- company and record it belongs to, so a reply finds its way back to the right job and dispatcher.
CREATE TABLE IF NOT EXISTS sms_messages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL,                  -- out | in
  phone TEXT NOT NULL,                      -- the other party, E.164 (+17805551234)
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'logged',    -- logged (no provider set) | queued | sent | delivered | undelivered | failed | received | blocked
  provider_sid TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL DEFAULT '{}',       -- JSON: { kind, job_id, booking_id, person_id, ... }
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sms_messages_phone ON sms_messages(phone, created_at);
CREATE INDEX IF NOT EXISTS sms_messages_company ON sms_messages(company_id, created_at);
CREATE INDEX IF NOT EXISTS sms_messages_sid ON sms_messages(provider_sid);

-- Numbers that replied STOP. Nothing is sent to them until they reply START.
CREATE TABLE IF NOT EXISTS sms_optouts (
  phone TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
