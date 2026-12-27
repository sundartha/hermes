SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON action_item TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON action_item;
CREATE POLICY system_leser ON action_item FOR SELECT TO hermes_system_leser USING (true);
