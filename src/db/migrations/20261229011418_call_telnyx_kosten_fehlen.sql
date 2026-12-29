SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Wann Hermes gezählt hat, dass zu diesem Anruf ein Telnyx-Betrag fehlt. NULL: noch nicht gezählt.
ALTER TABLE call ADD COLUMN IF NOT EXISTS telnyx_kosten_fehlen_gemeldet_am TIMESTAMPTZ;
