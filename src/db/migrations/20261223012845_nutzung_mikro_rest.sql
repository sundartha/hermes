SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE usage ADD COLUMN IF NOT EXISTS cost_micro_cents_rem BIGINT NOT NULL DEFAULT 0;
