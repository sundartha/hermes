SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE call ADD COLUMN IF NOT EXISTS minutenfaktor BIGINT NOT NULL DEFAULT 1 CHECK (minutenfaktor >= 1);
