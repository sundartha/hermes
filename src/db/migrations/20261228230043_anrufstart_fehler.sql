SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS anrufstart_fehler (
  konversation_hash TEXT PRIMARY KEY,
  grund TEXT NOT NULL,
  gemeldet_um TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS anrufstart_fehler_gemeldet_um_idx ON anrufstart_fehler (gemeldet_um);

ALTER TABLE anrufstart_fehler ENABLE ROW LEVEL SECURITY;
ALTER TABLE anrufstart_fehler FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS anrufstart_fehler_global ON anrufstart_fehler;
CREATE POLICY anrufstart_fehler_global ON anrufstart_fehler USING (true) WITH CHECK (true);
