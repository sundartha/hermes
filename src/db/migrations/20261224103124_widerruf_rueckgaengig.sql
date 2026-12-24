SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE widerruf ADD COLUMN IF NOT EXISTS rueckgaengig_schluessel UUID;
ALTER TABLE widerruf ALTER COLUMN rueckgaengig_schluessel SET DEFAULT gen_random_uuid();
ALTER TABLE widerruf ADD COLUMN IF NOT EXISTS rueckgaengig_at TIMESTAMPTZ;
ALTER TABLE widerruf ADD COLUMN IF NOT EXISTS rueckgaengig_gemeldet_at TIMESTAMPTZ;
