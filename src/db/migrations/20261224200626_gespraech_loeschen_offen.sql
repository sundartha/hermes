SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE anruf_kosten ADD COLUMN IF NOT EXISTS elevenlabs_loeschen_offen BOOLEAN NOT NULL DEFAULT false;
