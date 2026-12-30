-- Laufende Anrufe sperren vorspann_zustand vor call (LADEN_SQL in src/store/vorspann-zustand.js), diese Migration umgekehrt.
-- Postgres loest eine Verklemmung nach 1 s auf und bricht den ab, der sie bemerkt: Das waere der Anruf.
-- Zweimal 400 ms bleiben darunter, also gibt immer die Migration auf. Die Reihenfolge zu drehen hilft nicht:
-- setze in src/store/vorspann-fristen-sql.js sperrt call zuerst.
SET LOCAL lock_timeout = '400ms';
SET LOCAL statement_timeout = '30s';

-- Wie bisher (20261226055725), nur ohne die alten Spalten: Lease und Versuche beginnen mit den Standardwerten NULL und 0.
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
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
      VALUES (NEW.id, 'hoechstdauer', NEW.tenant_id, anruf_frist_hoechstdauer_um(NEW.answered_at, NEW.max_duration_s), NEW.instanz)
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
      VALUES (NEW.id, 'geld', NEW.tenant_id, anruf_frist_lesbar(NEW.answered_at, now()), NEW.instanz)
      ON CONFLICT (call_id, art) DO NOTHING;
  END IF;
  UPDATE anruf_frist SET instanz = NEW.instanz WHERE call_id = NEW.id AND instanz IS DISTINCT FROM NEW.instanz;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS anruf_frist_spiegel ON call;
DROP TRIGGER IF EXISTS anruf_frist_vorspann_spiegel ON vorspann_zustand;

-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS anruf_frist_spiegel;
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS anruf_frist_vorspann_spiegel;
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS anruf_frist_vorspann_uebernehmen;
-- squawk-ignore ban-drop-function
DROP FUNCTION IF EXISTS anruf_frist_uebernehmen;

-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_hoechstdauer_at;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_at;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_abfrage_at;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_abfrage_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_abfrage_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_uebergabe_at;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_uebergabe_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_uebergabe_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_klingel_at;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_klingel_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_klingel_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_wiedergabe_at;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_wiedergabe_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_wiedergabe_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_el_bein_at;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_el_bein_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_el_bein_versuche;
