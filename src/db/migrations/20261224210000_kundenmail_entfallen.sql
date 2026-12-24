SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE kundenmail ADD COLUMN IF NOT EXISTS entfallen_at TIMESTAMPTZ;
