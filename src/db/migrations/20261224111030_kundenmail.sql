SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS kundenmail (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  anlass TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  abo_kennung TEXT NOT NULL,
  sprache TEXT NOT NULL,
  plan_slug TEXT,
  vertragsschluss_at TIMESTAMPTZ NOT NULL,
  angelegt_at TIMESTAMPTZ NOT NULL,
  freigegeben_at TIMESTAMPTZ,
  zustellung_ab TIMESTAMPTZ NOT NULL,
  empfaenger TEXT,
  betreff TEXT,
  text TEXT,
  versendet_at TIMESTAMPTZ,
  anbieter_kennung TEXT,
  alarmiert_at TIMESTAMPTZ,
  UNIQUE (anlass, abo_kennung)
);

CREATE INDEX IF NOT EXISTS kundenmail_offen_idx ON kundenmail (zustellung_ab)
  WHERE versendet_at IS NULL AND freigegeben_at IS NOT NULL;

ALTER TABLE kundenmail ENABLE ROW LEVEL SECURITY;
ALTER TABLE kundenmail FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kundenmail_global ON kundenmail;
CREATE POLICY kundenmail_global ON kundenmail USING (true) WITH CHECK (true);
