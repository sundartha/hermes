SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Hermes ist mit dem Transkript eines Anrufs fertig (transcript_closed_at, ISO-Text wie ended_at).
-- menu_only: ob die Gegenseite nichts gesagt hat; wird beim ersten Schliessen aus den
-- geloeschten Zeilen berechnet (NULL = unbekannt) und bleibt danach stehen (#6287).
ALTER TABLE call ADD COLUMN IF NOT EXISTS menu_only boolean;
ALTER TABLE call ADD COLUMN IF NOT EXISTS transcript_closed_at text;
