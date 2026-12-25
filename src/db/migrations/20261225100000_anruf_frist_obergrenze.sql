SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Frist "obergrenze": Telnyx beendet eine Leitung spaetestens an ihrer Obergrenze (ausgehend 7200 s, eingehend die
-- Hoechstdauer, hoechstens 14400 s). Kommt danach kein Ende von Telnyx, beendet Hermes den Anruf selbst, 120 s spaeter.
-- Die Zahlen stehen auch in src/begriffe/anrufdauer.ts (obergrenzeS) und muessen zusammenpassen.
ALTER TABLE anruf_frist DROP CONSTRAINT IF EXISTS anruf_frist_art_check;
ALTER TABLE anruf_frist ADD CONSTRAINT anruf_frist_art_check
  CHECK (art IN ('hoechstdauer', 'geld', 'abfrage', 'uebergabe', 'klingel', 'wiedergabe', 'elBein', 'beginn', 'obergrenze'));

CREATE OR REPLACE FUNCTION anruf_frist_obergrenze_s(richtung TEXT, dauer_s INTEGER) RETURNS integer AS $$
  SELECT CASE WHEN richtung = 'outbound' THEN 7200 ELSE LEAST(COALESCE(NULLIF(dauer_s, 0), 7200), 14400) END
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION anruf_frist_leben() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM anruf_frist WHERE call_id = OLD.id;
    DELETE FROM vorspann_zustand WHERE call_id = OLD.id;
    RETURN NULL;
  END IF;
  IF NEW.status <> 'active' THEN
    DELETE FROM anruf_frist WHERE call_id = NEW.id;
    RETURN NULL;
  END IF;
  INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
    VALUES (NEW.id, 'beginn', NEW.tenant_id,
      CASE WHEN NEW.answered_at IS NOT NULL THEN anruf_frist_lesbar(NEW.answered_at, 'epoch')
           ELSE anruf_frist_lesbar(NEW.started_at, 'epoch') END, NEW.instanz)
    ON CONFLICT (call_id, art) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, faellig_um = EXCLUDED.faellig_um, instanz = EXCLUDED.instanz;
  IF NEW.answered_at IS NULL
      OR COALESCE(NULLIF(NEW.max_duration_s, 0), 7200) > anruf_frist_obergrenze_s(NEW.direction, NEW.max_duration_s) THEN
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
      VALUES (NEW.id, 'obergrenze', NEW.tenant_id,
        anruf_frist_lesbar(COALESCE(NEW.answered_at, NEW.started_at), 'epoch')
          + (anruf_frist_obergrenze_s(NEW.direction, NEW.max_duration_s) + 120) * interval '1 second', NEW.instanz)
      ON CONFLICT (call_id, art) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, faellig_um = EXCLUDED.faellig_um, instanz = EXCLUDED.instanz;
  ELSE
    DELETE FROM anruf_frist WHERE call_id = NEW.id AND art = 'obergrenze';
  END IF;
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

-- Bereits laufende Anrufe bekommen die Frist nachtraeglich; der Trigger feuert nur bei Status, Abheben und Instanz.
INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
SELECT id, 'obergrenze', tenant_id,
  anruf_frist_lesbar(COALESCE(answered_at, started_at), 'epoch')
    + (anruf_frist_obergrenze_s(direction, max_duration_s) + 120) * interval '1 second', instanz
FROM call
WHERE status = 'active'
  AND (answered_at IS NULL OR COALESCE(NULLIF(max_duration_s, 0), 7200) > anruf_frist_obergrenze_s(direction, max_duration_s))
ON CONFLICT (call_id, art) DO NOTHING;
