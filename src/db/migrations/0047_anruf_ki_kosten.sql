SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS anruf_ki_kosten (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  zweck TEXT NOT NULL CHECK (zweck IN ('zusammenfassung', 'uebersetzung', 'briefing')),
  modell TEXT NOT NULL,
  eingabe_tokens BIGINT NOT NULL,
  cache_schreib_tokens BIGINT NOT NULL,
  cache_lese_tokens BIGINT NOT NULL,
  ausgabe_tokens BIGINT NOT NULL,
  kosten_mikro_usd BIGINT NOT NULL CHECK (kosten_mikro_usd >= 0),
  erfasst_am TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS anruf_ki_kosten_call_idx ON anruf_ki_kosten (call_id);

CREATE TABLE IF NOT EXISTS anruf_ki_offen (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  zweck TEXT NOT NULL CHECK (zweck IN ('zusammenfassung', 'uebersetzung', 'briefing')),
  modell TEXT NOT NULL,
  eingabe_tokens BIGINT NOT NULL,
  cache_schreib_tokens BIGINT NOT NULL,
  cache_lese_tokens BIGINT NOT NULL,
  ausgabe_tokens BIGINT NOT NULL,
  grund TEXT NOT NULL CHECK (grund IN ('speicher', 'preis', 'nutzung')),
  erfasst_am TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS anruf_ki_offen_call_idx ON anruf_ki_offen (call_id);

ALTER TABLE anruf_ki_kosten ENABLE ROW LEVEL SECURITY;
ALTER TABLE anruf_ki_kosten FORCE ROW LEVEL SECURITY;
ALTER TABLE anruf_ki_offen ENABLE ROW LEVEL SECURITY;
ALTER TABLE anruf_ki_offen FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON anruf_ki_kosten;
CREATE POLICY tenant_isolation ON anruf_ki_kosten
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));

DROP POLICY IF EXISTS tenant_isolation ON anruf_ki_offen;
CREATE POLICY tenant_isolation ON anruf_ki_offen
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));

CREATE OR REPLACE VIEW anruf_kosten_gesamt WITH (security_invoker = true) AS
SELECT k.call_id, k.tenant_id, k.elevenlabs_mikro_usd, k.elevenlabs_geprueft_am,
    k.telnyx_minuten, k.telnyx_mikro_usd, k.gesammelt_am,
    COALESCE((SELECT sum(ki.kosten_mikro_usd) FROM anruf_ki_kosten ki
      WHERE ki.call_id = k.call_id AND ki.tenant_id = k.tenant_id), 0)::bigint AS ki_mikro_usd,
    (k.elevenlabs_mikro_usd + k.telnyx_mikro_usd + COALESCE((SELECT sum(ki.kosten_mikro_usd)
      FROM anruf_ki_kosten ki WHERE ki.call_id = k.call_id AND ki.tenant_id = k.tenant_id), 0))::bigint AS gesamt_mikro_usd
FROM anruf_kosten k
WHERE NOT EXISTS (SELECT 1 FROM anruf_ki_offen o WHERE o.call_id = k.call_id AND o.tenant_id = k.tenant_id);
