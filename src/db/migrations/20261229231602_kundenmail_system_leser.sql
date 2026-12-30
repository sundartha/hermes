SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Nie Empfaenger, Betreff, Text oder Daten. Die Zeilenregel kundenmail_global gilt schon fuer alle Rollen.
GRANT SELECT (tenant_id, abo_kennung, anlass, vertragsschluss_at, freigegeben_at, angelegt_at) ON kundenmail TO hermes_system_leser;
