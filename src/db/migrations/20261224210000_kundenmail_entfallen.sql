SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS entfallen_at TIMESTAMPTZ;

DROP INDEX IF EXISTS kundenmail_offen_idx;
CREATE INDEX IF NOT EXISTS kundenmail_offen_idx ON kundenmail (zustellung_ab)
  WHERE versendet_at IS NULL AND freigegeben_at IS NOT NULL AND entfallen_at IS NULL;
