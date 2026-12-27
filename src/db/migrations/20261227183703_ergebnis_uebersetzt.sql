SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE zusammenfassung_uebersetzt ADD COLUMN IF NOT EXISTS texte JSONB;
ALTER TABLE zusammenfassung_uebersetzt ALTER COLUMN text SET DEFAULT '';
