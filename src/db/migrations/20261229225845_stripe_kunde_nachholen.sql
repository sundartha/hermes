SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE stripe_kunde_abgleich
  ADD COLUMN IF NOT EXISTS versuche BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS naechster_versuch_am TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alarmiert_am TIMESTAMPTZ;
