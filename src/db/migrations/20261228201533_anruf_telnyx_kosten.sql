SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS anruf_telnyx_kosten (
  call_id TEXT NOT NULL,
  bein TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kosten_mikro_usd BIGINT NOT NULL CHECK (kosten_mikro_usd >= 0),
  erfasst_am TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, bein)
);

CREATE INDEX IF NOT EXISTS anruf_telnyx_kosten_tenant_idx ON anruf_telnyx_kosten (tenant_id);

ALTER TABLE anruf_telnyx_kosten ENABLE ROW LEVEL SECURITY;
ALTER TABLE anruf_telnyx_kosten FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON anruf_telnyx_kosten;
CREATE POLICY tenant_isolation ON anruf_telnyx_kosten
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
