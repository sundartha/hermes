SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Nur Summen je Zeitraum, nie eine Spalte fuer Kunden. Festgehaltene Zeilen werden nie geaendert.
CREATE TABLE IF NOT EXISTS kundenkennzahl (
  zeitraum DATE NOT NULL,
  kennzahl TEXT NOT NULL,
  merkmal TEXT NOT NULL,
  auspraegung TEXT NOT NULL,
  zaehler BIGINT NOT NULL,
  nenner BIGINT NOT NULL,
  PRIMARY KEY (zeitraum, kennzahl, merkmal, auspraegung)
);

ALTER TABLE kundenkennzahl ENABLE ROW LEVEL SECURITY;
ALTER TABLE kundenkennzahl FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kundenkennzahl_global ON kundenkennzahl;
CREATE POLICY kundenkennzahl_global ON kundenkennzahl USING (true) WITH CHECK (true);

GRANT SELECT ON kundenkennzahl TO hermes_system_leser;
