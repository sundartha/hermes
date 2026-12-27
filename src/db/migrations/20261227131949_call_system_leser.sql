SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON call TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON call;
CREATE POLICY system_leser ON call FOR SELECT TO hermes_system_leser USING (true);
