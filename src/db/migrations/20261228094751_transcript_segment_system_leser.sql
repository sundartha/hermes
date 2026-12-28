SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT (call_id, tenant_id) ON transcript_segment TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON transcript_segment;
CREATE POLICY system_leser ON transcript_segment FOR SELECT TO hermes_system_leser USING (true);
