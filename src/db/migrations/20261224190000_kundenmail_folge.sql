SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS thema TEXT;
ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS stand TEXT NOT NULL DEFAULT '';
ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS folge INTEGER NOT NULL DEFAULT 0;
UPDATE kundenmail SET thema = anlass WHERE thema IS NULL;
ALTER TABLE kundenmail ALTER COLUMN thema SET NOT NULL;

ALTER TABLE kundenmail DROP CONSTRAINT IF EXISTS kundenmail_anlass_abo_kennung_key;
CREATE UNIQUE INDEX IF NOT EXISTS kundenmail_thema_abo_folge_key ON kundenmail (thema, abo_kennung, folge);
