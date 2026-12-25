SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Nur fuer die Zeile 'beginn', die jeder laufende Anruf hat: wann Hermes Telnyx das naechste Mal nach der Leitung
-- fragt (NULL: sofort), und bei welcher Nachfrage sie zuletzt lebte.
ALTER TABLE anruf_frist
  ADD COLUMN IF NOT EXISTS nachfrage_um TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lebte_um TIMESTAMPTZ;
