SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Spaetestens 24 Stunden nach dem Ende eines Anrufs loescht der Minutenlauf sein Transkript
-- (src/store/anrufe.js). Anrufe, die vor dem Einspielen endeten, haben keine Frist und behalten ihre Zeilen.
ALTER TABLE call ADD COLUMN IF NOT EXISTS transcript_delete_by timestamptz;

-- Eigene Funktion, damit ein Neulauf der Migration mandant_arbeit sie nicht ueberschreibt.
CREATE OR REPLACE FUNCTION mandant_arbeit_transkript_frist() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ende TIMESTAMPTZ := anruf_frist_lesbar(NEW.ended_at, '-infinity');
BEGIN
  IF NEW.status <> 'active' AND NEW.ended_at IS NOT NULL
      AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.ended_at IS DISTINCT FROM NEW.ended_at) THEN
    NEW.transcript_delete_by := v_ende + interval '24 hours';
    PERFORM mandant_arbeit_melden('transkript', NEW.tenant_id, COALESCE(NEW.transcript_delete_by, '-infinity'));
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS mandant_arbeit_transkript_frist ON call;
CREATE TRIGGER mandant_arbeit_transkript_frist BEFORE INSERT OR UPDATE OF status, ended_at ON call
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_transkript_frist();

-- Eine Zeile, die nach dem Schliessen eintrifft, ist sofort faellig.
CREATE OR REPLACE FUNCTION mandant_arbeit_transkript_zeile() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_anruf call%ROWTYPE;
BEGIN
  SELECT * INTO v_anruf FROM call WHERE id = NEW.call_id AND tenant_id = NEW.tenant_id;
  IF FOUND AND v_anruf.transcript_closed_at IS NOT NULL THEN
    PERFORM mandant_arbeit_melden('transkript', NEW.tenant_id, '-infinity');
  ELSIF FOUND AND v_anruf.status <> 'active' AND v_anruf.transcript_delete_by IS NOT NULL THEN
    PERFORM mandant_arbeit_melden('transkript', NEW.tenant_id, v_anruf.transcript_delete_by);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS mandant_arbeit_transkript_zeile ON transcript_segment;
CREATE TRIGGER mandant_arbeit_transkript_zeile AFTER INSERT ON transcript_segment
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_transkript_zeile();

-- Einmal jeden Kunden besuchen: geschlossene Transkripte mit Zeilen aus dem Nachlauf sind faellig.
INSERT INTO mandant_arbeit (art, tenant_id, ab)
  SELECT 'transkript', id, '-infinity' FROM tenant
  ON CONFLICT (art, tenant_id) DO UPDATE SET ab = '-infinity';
