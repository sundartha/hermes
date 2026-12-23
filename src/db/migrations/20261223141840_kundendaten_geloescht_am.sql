SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE tenant ADD COLUMN IF NOT EXISTS kundendaten_geloescht_am TEXT;
