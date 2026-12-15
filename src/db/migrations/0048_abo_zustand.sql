SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE tenant ADD COLUMN IF NOT EXISTS abo_zustand TEXT;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS stripe_endet_am BIGINT;
