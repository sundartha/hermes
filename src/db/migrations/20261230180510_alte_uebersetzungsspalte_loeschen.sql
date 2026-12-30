SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- squawk-ignore ban-drop-column
ALTER TABLE zusammenfassung_uebersetzt DROP COLUMN IF EXISTS text;
