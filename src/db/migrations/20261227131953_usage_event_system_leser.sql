SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON usage_event TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON usage_event;
CREATE POLICY system_leser ON usage_event FOR SELECT TO hermes_system_leser USING (true);
