SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE notification ADD COLUMN IF NOT EXISTS reason TEXT;
