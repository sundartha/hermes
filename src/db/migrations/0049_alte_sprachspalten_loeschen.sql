SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- squawk-ignore ban-drop-column
ALTER TABLE settings DROP COLUMN IF EXISTS language;
-- squawk-ignore ban-drop-column
ALTER TABLE number DROP COLUMN IF EXISTS language;
-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS default_language;
