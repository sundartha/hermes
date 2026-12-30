SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Nie Empfaenger, Betreff, Text, HTML, Daten oder Anhang.
GRANT SELECT (id, zustellung_ab, versendet_at, entfallen_at, alarmiert_at) ON kundenmail TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON kundenmail;
CREATE POLICY system_leser ON kundenmail FOR SELECT TO hermes_system_leser USING (true);
