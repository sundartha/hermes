SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Niemand liest mehr, was diese Trigger mitschreiben. Eine Datei je Tabelle, damit nie mehrere viel
-- benutzte Tabellen zugleich gesperrt sind.
DROP TRIGGER IF EXISTS mandant_arbeit_tabelle ON number;
DROP TRIGGER IF EXISTS nummer_schluessel_pflegen ON number;
