SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS anruf_suche_kosten (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  kosten_mikro_usd BIGINT NOT NULL CHECK (kosten_mikro_usd >= 0),
  erfasst_am TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS anruf_suche_kosten_call_idx ON anruf_suche_kosten (call_id);

ALTER TABLE anruf_suche_kosten ENABLE ROW LEVEL SECURITY;
ALTER TABLE anruf_suche_kosten FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON anruf_suche_kosten;
CREATE POLICY tenant_isolation ON anruf_suche_kosten
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));

CREATE OR REPLACE VIEW anruf_kosten_gesamt WITH (security_invoker = true) AS
SELECT k.call_id, k.tenant_id, k.elevenlabs_mikro_usd, k.elevenlabs_geprueft_am,
    k.telnyx_minuten, k.telnyx_mikro_usd, k.gesammelt_am,
    COALESCE((SELECT sum(ki.kosten_mikro_usd) FROM anruf_ki_kosten ki
      WHERE ki.call_id = k.call_id AND ki.tenant_id = k.tenant_id), 0)::bigint AS ki_mikro_usd,
    (k.elevenlabs_mikro_usd + k.telnyx_mikro_usd
      + COALESCE((SELECT sum(ki.kosten_mikro_usd) FROM anruf_ki_kosten ki
        WHERE ki.call_id = k.call_id AND ki.tenant_id = k.tenant_id), 0)
      + COALESCE((SELECT sum(s.kosten_mikro_usd) FROM anruf_suche_kosten s
        WHERE s.call_id = k.call_id AND s.tenant_id = k.tenant_id), 0))::bigint AS gesamt_mikro_usd,
    COALESCE((SELECT sum(s.kosten_mikro_usd) FROM anruf_suche_kosten s
      WHERE s.call_id = k.call_id AND s.tenant_id = k.tenant_id), 0)::bigint AS suche_mikro_usd
FROM anruf_kosten k
WHERE NOT EXISTS (SELECT 1 FROM anruf_ki_offen o WHERE o.call_id = k.call_id AND o.tenant_id = k.tenant_id);
