-- Postgres column types for migrations 0006-0008 (first applied with a converter that skipped them).
ALTER TABLE card_transactions ALTER COLUMN amount TYPE DOUBLE PRECISION, ALTER COLUMN litres TYPE DOUBLE PRECISION, ALTER COLUMN odometer_km TYPE BIGINT;
ALTER TABLE messages ALTER COLUMN amount TYPE DOUBLE PRECISION;
ALTER TABLE inspections ALTER COLUMN odometer_km TYPE BIGINT;
ALTER TABLE test_links ALTER COLUMN expires_at TYPE BIGINT;
