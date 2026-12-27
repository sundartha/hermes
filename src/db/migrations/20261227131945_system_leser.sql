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

-- Das Leserecht folgt je Tabelle in einer eigenen Datei: CREATE POLICY sperrt die Tabelle bis zum Ende der
-- Transaktion, und mehrere Sperren zugleich verklemmen sich mit laufenden Anrufen.
GRANT USAGE ON SCHEMA public TO hermes_system_leser;
