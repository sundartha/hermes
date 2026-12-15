SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS zusammenfassung_uebersetzt (
  call_id TEXT NOT NULL REFERENCES call(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  sprache TEXT NOT NULL,
  text TEXT NOT NULL,
  erzeugt_am TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, sprache)
);

ALTER TABLE zusammenfassung_uebersetzt ENABLE ROW LEVEL SECURITY;
ALTER TABLE zusammenfassung_uebersetzt FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS zusammenfassung_uebersetzt_global ON zusammenfassung_uebersetzt;
CREATE POLICY zusammenfassung_uebersetzt_global ON zusammenfassung_uebersetzt USING (true) WITH CHECK (true);
