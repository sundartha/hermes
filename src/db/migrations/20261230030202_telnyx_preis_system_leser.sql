SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Das Zielland der Anrufe folgt aus der Vorwahl. Die Preisliste gilt fuer alle Kunden und hat keine Zeilenregel.
GRANT SELECT (land, zielvorwahl, genau) ON telnyx_preis TO hermes_system_leser;
