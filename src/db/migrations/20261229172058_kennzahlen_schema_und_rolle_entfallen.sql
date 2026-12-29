SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- squawk-ignore ban-drop-schema
DROP SCHEMA IF EXISTS kennzahlen CASCADE;

DO $$
BEGIN
  DROP ROLE IF EXISTS kennzahlen_leser;
EXCEPTION WHEN insufficient_privilege OR dependent_objects_still_exist THEN
  RAISE NOTICE 'Rolle kennzahlen_leser bleibt stehen: %', SQLERRM;
END
$$;
