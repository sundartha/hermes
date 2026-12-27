SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Warum die Telnyx-Kosten eines beendeten Anrufs nicht bestimmbar sind (src/begriffe/kosten-unbestimmbar.ts):
-- 'annahme_unklar', 'zeiten_unbrauchbar' oder 'kein_minutenpreis'. NULL: kein solcher Grund bekannt.
ALTER TABLE call ADD COLUMN IF NOT EXISTS kosten_unbestimmbar TEXT;
