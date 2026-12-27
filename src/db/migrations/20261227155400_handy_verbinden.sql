SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE tenant ADD COLUMN IF NOT EXISTS handy_fenster_bis TIMESTAMPTZ;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS handy_anrufer TEXT;
