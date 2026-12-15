SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS texte_erzeugt (
  bestand TEXT NOT NULL,
  sprache TEXT NOT NULL,
  schluessel_hash TEXT NOT NULL,
  werte JSONB NOT NULL,
  erzeugt_am TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (bestand, sprache, schluessel_hash)
);

ALTER TABLE texte_erzeugt ENABLE ROW LEVEL SECURITY;
ALTER TABLE texte_erzeugt FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS texte_erzeugt_global ON texte_erzeugt;
CREATE POLICY texte_erzeugt_global ON texte_erzeugt USING (true) WITH CHECK (true);
