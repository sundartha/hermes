SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE kundenwunsch ADD COLUMN IF NOT EXISTS herkunft TEXT NOT NULL DEFAULT 'startseite';

COMMENT ON TABLE kundenwunsch IS 'Offen: Ein Wunsch kommt ohne Anmeldung über die Website oder als Feedback aus dem Chat. Beim Feedback steht kein Kunde in der Zeile, nur auf seinen Wunsch die E-Mail-Adresse für eine Antwort. Lesen kann ihn nur der Betreiber.';
