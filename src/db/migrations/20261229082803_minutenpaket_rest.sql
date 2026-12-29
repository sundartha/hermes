SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS minutenpaket_rest (
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  zeitraum_ab TIMESTAMPTZ NOT NULL,
  minuten INTEGER NOT NULL CHECK (minuten >= 0),
  PRIMARY KEY (tenant_id, zeitraum_ab)
);

ALTER TABLE minutenpaket_rest ENABLE ROW LEVEL SECURITY;
ALTER TABLE minutenpaket_rest FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON minutenpaket_rest;
CREATE POLICY tenant_isolation ON minutenpaket_rest
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
