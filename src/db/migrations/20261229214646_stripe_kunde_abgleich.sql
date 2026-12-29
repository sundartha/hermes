SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS stripe_kunde_abgleich (
  kunde TEXT PRIMARY KEY,
  gemeldet_am TIMESTAMPTZ,
  gelesen_am TIMESTAMPTZ,
  ergebnis JSONB
);

ALTER TABLE stripe_kunde_abgleich ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_kunde_abgleich FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stripe_kunde_abgleich_global ON stripe_kunde_abgleich;
CREATE POLICY stripe_kunde_abgleich_global ON stripe_kunde_abgleich USING (true) WITH CHECK (true);
