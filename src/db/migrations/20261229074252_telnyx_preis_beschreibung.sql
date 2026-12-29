SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE telnyx_preis ADD COLUMN IF NOT EXISTS beschreibung TEXT;
