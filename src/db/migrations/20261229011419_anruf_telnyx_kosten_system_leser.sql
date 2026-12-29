SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON anruf_telnyx_kosten TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON anruf_telnyx_kosten;
CREATE POLICY system_leser ON anruf_telnyx_kosten FOR SELECT TO hermes_system_leser USING (true);
