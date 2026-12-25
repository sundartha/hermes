SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE account ADD COLUMN IF NOT EXISTS kauf_unbestaetigt BOOLEAN NOT NULL DEFAULT false;
