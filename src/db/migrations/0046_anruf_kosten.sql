SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS anruf_kosten (
  call_id TEXT PRIMARY KEY REFERENCES call(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  elevenlabs_mikro_usd BIGINT NOT NULL CHECK (elevenlabs_mikro_usd >= 0),
  elevenlabs_geprueft_am TIMESTAMPTZ,
  telnyx_minuten INTEGER NOT NULL CHECK (telnyx_minuten >= 0),
  telnyx_mikro_usd BIGINT NOT NULL CHECK (telnyx_mikro_usd >= 0),
  gesammelt_am TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE anruf_kosten ENABLE ROW LEVEL SECURITY;
ALTER TABLE anruf_kosten FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON anruf_kosten;
CREATE POLICY tenant_isolation ON anruf_kosten
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
