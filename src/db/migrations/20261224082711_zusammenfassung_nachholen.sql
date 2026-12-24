SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Belegung eines Zusammenfassungsversuchs (src/store/anrufe.js): Wer sie setzt, darf das Modell fuer diesen Anruf
-- aufrufen. Nach einem Fehlschlag wird sie geleert, nach 5 Minuten gilt sie als verwaist.
ALTER TABLE call ADD COLUMN IF NOT EXISTS summary_attempt_at timestamptz;
-- Zaehlt die Belegungen: Ein Fehler, der jedes Mal wieder auftritt, kostet nur eine feste Zahl bezahlter Modellaufrufe.
ALTER TABLE call ADD COLUMN IF NOT EXISTS summary_attempts integer NOT NULL DEFAULT 0;

-- Der Lauf besucht den Kunden 2 Minuten nach dem Ende eines Anrufs, um einen nie gelaufenen oder gescheiterten
-- Abschluss nachzuholen. Die Frist zum Loeschen (24 Stunden) bleibt die Obergrenze.
CREATE OR REPLACE FUNCTION mandant_arbeit_transkript_frist() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ende TIMESTAMPTZ := anruf_frist_lesbar(NEW.ended_at, '-infinity');
BEGIN
  IF NEW.status <> 'active' AND NEW.ended_at IS NOT NULL
      AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.ended_at IS DISTINCT FROM NEW.ended_at) THEN
    NEW.transcript_delete_by := v_ende + interval '24 hours';
    PERFORM mandant_arbeit_melden('transkript', NEW.tenant_id, v_ende + interval '2 minutes');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION mandant_arbeit_transkript_zeile() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_anruf call%ROWTYPE;
BEGIN
  SELECT * INTO v_anruf FROM call WHERE id = NEW.call_id AND tenant_id = NEW.tenant_id;
  IF FOUND AND v_anruf.transcript_closed_at IS NOT NULL THEN
    PERFORM mandant_arbeit_melden('transkript', NEW.tenant_id, '-infinity');
  ELSIF FOUND AND v_anruf.status <> 'active' AND v_anruf.transcript_delete_by IS NOT NULL THEN
    PERFORM mandant_arbeit_melden('transkript', NEW.tenant_id, v_anruf.transcript_delete_by - interval '23 hours 58 minutes');
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Einmal jeden Kunden besuchen: Anrufe, die bisher erst nach 24 Stunden dran waren, sind jetzt nach 2 Minuten dran.
INSERT INTO mandant_arbeit (art, tenant_id, ab)
  SELECT 'transkript', id, '-infinity' FROM tenant
  ON CONFLICT (art, tenant_id) DO UPDATE SET ab = '-infinity';
