SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Stand des Ergebnisses eines beendeten Anrufs (src/begriffe/auswertung.ts): 'offen', 'fertig' oder 'nicht_moeglich'.
-- NULL: laeuft noch, war nie verbunden oder endete ohne diesen Ablauf.
ALTER TABLE call ADD COLUMN IF NOT EXISTS auswertung text;

-- Wie bisher (0057), nur ueberlebt die Frist 'abfrage' das Ende, solange das Ergebnis offen ist:
-- An ihr haengt, wann Hermes ElevenLabs wieder nach dem fertigen Gespraech fragt.
CREATE OR REPLACE FUNCTION anruf_frist_leben() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM anruf_frist WHERE call_id = OLD.id;
    DELETE FROM vorspann_zustand WHERE call_id = OLD.id;
    RETURN NULL;
  END IF;
  IF NEW.status <> 'active' THEN
    DELETE FROM anruf_frist WHERE call_id = NEW.id AND NOT (art = 'abfrage' AND NEW.auswertung IS NOT DISTINCT FROM 'offen');
    RETURN NULL;
  END IF;
  INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
    VALUES (NEW.id, 'beginn', NEW.tenant_id,
      CASE WHEN NEW.answered_at IS NOT NULL THEN anruf_frist_lesbar(NEW.answered_at, 'epoch')
           ELSE anruf_frist_lesbar(NEW.started_at, 'epoch') END, NEW.instanz)
    ON CONFLICT (call_id, art) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, faellig_um = EXCLUDED.faellig_um, instanz = EXCLUDED.instanz;
  IF NEW.answered_at IS NOT NULL THEN
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, versuche, instanz)
      VALUES (NEW.id, 'hoechstdauer', NEW.tenant_id, anruf_frist_hoechstdauer_um(NEW.answered_at, NEW.max_duration_s),
        NEW.frist_lease_bis, COALESCE(NEW.frist_versuche, 0), NEW.instanz)
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, versuche, instanz)
      VALUES (NEW.id, 'geld', NEW.tenant_id, anruf_frist_lesbar(NEW.answered_at, now()),
        NEW.frist_geld_lease_bis, COALESCE(NEW.frist_geld_versuche, 0), NEW.instanz)
      ON CONFLICT (call_id, art) DO NOTHING;
  END IF;
  UPDATE anruf_frist SET instanz = NEW.instanz WHERE call_id = NEW.id AND instanz IS DISTINCT FROM NEW.instanz;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
