SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Niemand liest mehr, was diese Trigger mitschreiben. Eine Datei je Tabelle, damit nie mehrere viel
-- benutzte Tabellen zugleich gesperrt sind.
DROP TRIGGER IF EXISTS offener_auftrag_schluessel_pflegen ON provisioning_job;
