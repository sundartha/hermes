SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Jeder Wunsch, eine Leitung aufzulegen, steht hier, bis Telnyx das Ende bestaetigt.
-- Kein Fremdschluessel und kein Trigger an call: der Vermerk ueberlebt das Ende des Anrufs.
CREATE TABLE IF NOT EXISTS leitung_auflegen (
  leitung TEXT PRIMARY KEY,
  weg TEXT NOT NULL CHECK (weg IN ('callControl', 'texml')),
  provider TEXT,
  call_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  faellig_um TIMESTAMPTZ NOT NULL,
  lease_bis TIMESTAMPTZ,
  versuche BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS leitung_auflegen_faellig_idx ON leitung_auflegen (faellig_um);

ALTER TABLE leitung_auflegen ENABLE ROW LEVEL SECURITY;
ALTER TABLE leitung_auflegen FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leitung_auflegen_global ON leitung_auflegen;
CREATE POLICY leitung_auflegen_global ON leitung_auflegen USING (true) WITH CHECK (true);
