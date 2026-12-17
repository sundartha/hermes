SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE number ADD COLUMN IF NOT EXISTS kauf_aufgegeben_at timestamptz;
