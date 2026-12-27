SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Diese Rolle liest ueber alle Kunden und schreibt nichts. Sie gilt fuer den ganzen Server: Eine andere
-- Datenbank kann sie im selben Moment anlegen, oder ein Verwalter hat sie schon angelegt.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hermes_system_leser') THEN
    CREATE ROLE hermes_system_leser NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END $$;

DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'hermes_system_leser', 'SET') THEN
    GRANT hermes_system_leser TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
  END IF;
END $$;

-- Mit Vererbung saehe Hermes auch ohne Wechsel alle Kunden.
DO $$
BEGIN
  IF pg_has_role(current_user, 'hermes_system_leser', 'USAGE')
    AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '% erbt die Rolle hermes_system_leser und saehe ohne Wechsel alle Kunden. Die Mitgliedschaft braucht INHERIT FALSE.', current_user;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO hermes_system_leser;

GRANT SELECT ON action_item TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON action_item;
CREATE POLICY system_leser ON action_item FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON anruf_ki_offen TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON anruf_ki_offen;
CREATE POLICY system_leser ON anruf_ki_offen FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON anruf_kosten TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON anruf_kosten;
CREATE POLICY system_leser ON anruf_kosten FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON call TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON call;
CREATE POLICY system_leser ON call FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON notification TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON notification;
CREATE POLICY system_leser ON notification FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON number TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON number;
CREATE POLICY system_leser ON number FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON provisioning_job TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON provisioning_job;
CREATE POLICY system_leser ON provisioning_job FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON usage_event TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON usage_event;
CREATE POLICY system_leser ON usage_event FOR SELECT TO hermes_system_leser USING (true);

GRANT SELECT ON vorspann_zustand TO hermes_system_leser;
DROP POLICY IF EXISTS system_leser ON vorspann_zustand;
CREATE POLICY system_leser ON vorspann_zustand FOR SELECT TO hermes_system_leser USING (true);
