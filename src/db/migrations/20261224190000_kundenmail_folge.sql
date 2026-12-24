SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS thema TEXT NOT NULL DEFAULT '';
ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS stand TEXT NOT NULL DEFAULT '';
ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS folge BIGINT NOT NULL DEFAULT 0;
UPDATE kundenmail SET thema = anlass WHERE thema = '';
