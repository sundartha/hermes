SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS anruf_schluessel_pflegen();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS mandant_arbeit_anruf();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS mandant_arbeit_transkript_frist();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS mandant_arbeit_transkript_zeile();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS mandant_arbeit_tabelle();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS mandant_arbeit_melden(TEXT, TEXT, TIMESTAMPTZ);
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS nummer_schluessel_pflegen();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS nummer_lebend_pflegen();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS nummern_lebend_gesamt();
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS offener_auftrag_schluessel_pflegen();
