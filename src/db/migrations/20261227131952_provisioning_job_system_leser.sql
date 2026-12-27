SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON provisioning_job TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON provisioning_job;
CREATE POLICY system_leser ON provisioning_job FOR SELECT TO hermes_system_leser USING (true);
