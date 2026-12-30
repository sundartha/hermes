SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Wie lange die Zählung dieser Zeile gilt. Der Standard ist das Fenster der Anmeldung: So schreiben Server mit altem Code weiter.
ALTER TABLE login_bremse ADD COLUMN IF NOT EXISTS fenster_ms BIGINT NOT NULL DEFAULT 60000;
