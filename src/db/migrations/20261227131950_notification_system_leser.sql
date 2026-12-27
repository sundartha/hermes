SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON notification TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON notification;
CREATE POLICY system_leser ON notification FOR SELECT TO hermes_system_leser USING (true);
