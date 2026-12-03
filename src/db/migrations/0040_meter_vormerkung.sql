SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS meter_schluessel TEXT;
ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS meter_vorgemerkt_am TIMESTAMPTZ;
