SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Nur fuer Anrufe, die ElevenLabs waehlt: ueber das Nummernpaar findet die erste Telnyx-Meldung ihren Anruf,
-- danach steht ihre call_control_id in leitung.
ALTER TABLE anrufstart_marker
  ADD COLUMN IF NOT EXISTS nummern_hash TEXT,
  ADD COLUMN IF NOT EXISTS leitung TEXT;
