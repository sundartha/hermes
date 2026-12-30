SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Der Minutenlauf berechnet die Frist selbst aus dem Ende des Anrufs.
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS transcript_delete_by;
