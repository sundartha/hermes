SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS minutenpaket (
  rechnung TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  auftrag UUID NOT NULL,
  paket TEXT NOT NULL,
  minuten INTEGER NOT NULL CHECK (minuten > 0),
  preis_cents INTEGER NOT NULL CHECK (preis_cents > 0),
  zustimmung_wortlaut TEXT NOT NULL,
  bestellt_at TIMESTAMPTZ NOT NULL,
  bezahlt_at TIMESTAMPTZ,
  storniert_at TIMESTAMPTZ,
  UNIQUE (tenant_id, auftrag)
);

ALTER TABLE minutenpaket ENABLE ROW LEVEL SECURITY;
ALTER TABLE minutenpaket FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON minutenpaket;
CREATE POLICY tenant_isolation ON minutenpaket
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));

GRANT SELECT ON minutenpaket TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON minutenpaket;
CREATE POLICY system_leser ON minutenpaket FOR SELECT TO hermes_system_leser USING (true);
