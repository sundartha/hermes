SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- anruf_schluessel verweist auf call. DROP TABLE sperrt deshalb auch call, aber erst danach. Wer einen Anruf
-- löscht, sperrt umgekehrt. Mit call zuerst blockieren sich beide nicht gegenseitig.
LOCK TABLE call IN ACCESS EXCLUSIVE MODE;

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS mandant_arbeit;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS anruf_schluessel;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS nummer_schluessel;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS offener_auftrag_schluessel;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS konsult_platz;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS nummer_lebend_zahl;
