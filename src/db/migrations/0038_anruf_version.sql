SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE call ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION call_version_hochzaehlen() RETURNS trigger AS $$
BEGIN
  NEW.version = OLD.version + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS call_version_hochzaehlen ON call;
CREATE TRIGGER call_version_hochzaehlen BEFORE UPDATE ON call
  FOR EACH ROW EXECUTE FUNCTION call_version_hochzaehlen();
