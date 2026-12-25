SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Zeitpunkt des ersten Auflegewunsches. Er bleibt, wenn der Wunsch wiederholt wird, und gilt als Ende des Anrufs,
-- sobald Telnyx das Ende der Leitung bestaetigt.
ALTER TABLE leitung_auflegen ADD COLUMN IF NOT EXISTS gewollt_um TIMESTAMPTZ NOT NULL DEFAULT now();
