SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON number TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON number;
CREATE POLICY system_leser ON number FOR SELECT TO hermes_system_leser USING (true);
