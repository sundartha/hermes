SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON leitung_auflegen TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON leitung_auflegen;
CREATE POLICY system_leser ON leitung_auflegen FOR SELECT TO hermes_system_leser USING (true);
