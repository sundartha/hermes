SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Der Trigger aenderte bei jeder Nummer dieselbe Zeile, dadurch warteten Kunden aufeinander. Tabelle und
-- Funktionen bleiben, weil der vorige Stand sie beim Ausrollen und nach einem Rueckweg noch liest.
DROP TRIGGER IF EXISTS nummer_lebend_pflegen ON number;
