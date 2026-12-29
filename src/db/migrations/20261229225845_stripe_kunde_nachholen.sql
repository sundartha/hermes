SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE stripe_kunde_abgleich
  ADD COLUMN IF NOT EXISTS versuche INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS naechster_versuch_am TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alarmiert_am TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS stripe_kunde_abgleich_offen_idx ON stripe_kunde_abgleich (naechster_versuch_am)
  WHERE gemeldet_am IS NOT NULL AND (gelesen_am IS NULL OR gelesen_am < gemeldet_am);
