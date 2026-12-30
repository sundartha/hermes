SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Niemand liest mehr, was diese Trigger mitschreiben. Eine Datei je Tabelle, damit nie mehrere viel
-- benutzte Tabellen zugleich gesperrt sind.
DROP TRIGGER IF EXISTS anruf_schluessel_pflegen ON call;
DROP TRIGGER IF EXISTS mandant_arbeit_anruf ON call;
DROP TRIGGER IF EXISTS mandant_arbeit_transkript_frist ON call;
