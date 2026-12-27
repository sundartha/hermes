SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT ON vorspann_zustand TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON vorspann_zustand;
CREATE POLICY system_leser ON vorspann_zustand FOR SELECT TO hermes_system_leser USING (true);
