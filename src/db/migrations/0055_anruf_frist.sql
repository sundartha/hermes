SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS anruf_frist (
  call_id TEXT NOT NULL,
  art TEXT NOT NULL CHECK (art IN ('hoechstdauer', 'geld', 'abfrage', 'uebergabe', 'klingel', 'wiedergabe', 'elBein', 'beginn')),
  tenant_id TEXT NOT NULL,
  faellig_um TIMESTAMPTZ NOT NULL,
  lease_bis TIMESTAMPTZ,
  versuche BIGINT NOT NULL DEFAULT 0,
  instanz TEXT,
  PRIMARY KEY (call_id, art)
);

CREATE INDEX IF NOT EXISTS anruf_frist_faellig_idx ON anruf_frist (art, faellig_um);

ALTER TABLE anruf_frist ENABLE ROW LEVEL SECURITY;
ALTER TABLE anruf_frist FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS anruf_frist_global ON anruf_frist;
CREATE POLICY anruf_frist_global ON anruf_frist USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION anruf_frist_lesbar(wert TEXT, ersatz TIMESTAMPTZ) RETURNS timestamptz AS $$
  SELECT CASE WHEN wert IS NOT NULL AND pg_input_is_valid(wert, 'timestamptz') THEN wert::timestamptz ELSE ersatz END
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION anruf_frist_hoechstdauer_um(abgehoben TEXT, dauer_s INTEGER) RETURNS timestamptz AS $$
  SELECT CASE WHEN abgehoben IS NOT NULL AND pg_input_is_valid(abgehoben, 'timestamptz')
    THEN abgehoben::timestamptz + COALESCE(NULLIF(dauer_s, 0), 7200) * interval '1 second'
    ELSE now() END
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION anruf_frist_uebernehmen(
  p_call_id TEXT, p_art TEXT, p_tenant_id TEXT, p_instanz TEXT,
  p_at TIMESTAMPTZ, p_lease TIMESTAMPTZ, p_versuche BIGINT, p_loeschen_bei_null BOOLEAN,
  p_standard_at TIMESTAMPTZ
) RETURNS void SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_at TIMESTAMPTZ := COALESCE(p_at, p_standard_at);
BEGIN
  IF v_at IS NOT NULL THEN
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, versuche, instanz)
      VALUES (p_call_id, p_art, p_tenant_id, v_at, p_lease, p_versuche, p_instanz)
      ON CONFLICT (call_id, art) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, faellig_um = EXCLUDED.faellig_um,
        lease_bis = EXCLUDED.lease_bis, versuche = EXCLUDED.versuche, instanz = EXCLUDED.instanz;
  ELSIF p_loeschen_bei_null THEN
    DELETE FROM anruf_frist WHERE call_id = p_call_id AND art = p_art;
  ELSE
    UPDATE anruf_frist SET lease_bis = p_lease, versuche = p_versuche WHERE call_id = p_call_id AND art = p_art;
  END IF;
END;
$$ LANGUAGE plpgsql;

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

DROP TRIGGER IF EXISTS anruf_frist_leben ON call;
CREATE TRIGGER anruf_frist_leben AFTER INSERT OR UPDATE OF status, answered_at, instanz OR DELETE ON call
  FOR EACH ROW EXECUTE FUNCTION anruf_frist_leben();

CREATE OR REPLACE FUNCTION anruf_frist_spiegel() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' OR (OLD.frist_hoechstdauer_at, OLD.frist_lease_bis, OLD.frist_versuche)
      IS DISTINCT FROM (NEW.frist_hoechstdauer_at, NEW.frist_lease_bis, NEW.frist_versuche) THEN
    PERFORM anruf_frist_uebernehmen(NEW.id, 'hoechstdauer', NEW.tenant_id, NEW.instanz,
      NEW.frist_hoechstdauer_at, NEW.frist_lease_bis, NEW.frist_versuche, false,
      CASE WHEN NEW.answered_at IS NOT NULL THEN anruf_frist_hoechstdauer_um(NEW.answered_at, NEW.max_duration_s) END);
  END IF;
  IF TG_OP = 'INSERT' OR (OLD.frist_geld_at, OLD.frist_geld_lease_bis, OLD.frist_geld_versuche)
      IS DISTINCT FROM (NEW.frist_geld_at, NEW.frist_geld_lease_bis, NEW.frist_geld_versuche) THEN
    PERFORM anruf_frist_uebernehmen(NEW.id, 'geld', NEW.tenant_id, NEW.instanz,
      NEW.frist_geld_at, NEW.frist_geld_lease_bis, NEW.frist_geld_versuche, false,
      CASE WHEN NEW.answered_at IS NOT NULL THEN anruf_frist_lesbar(NEW.answered_at, now()) END);
  END IF;
  IF TG_OP = 'INSERT' OR (OLD.frist_abfrage_at, OLD.frist_abfrage_lease_bis, OLD.frist_abfrage_versuche)
      IS DISTINCT FROM (NEW.frist_abfrage_at, NEW.frist_abfrage_lease_bis, NEW.frist_abfrage_versuche) THEN
    PERFORM anruf_frist_uebernehmen(NEW.id, 'abfrage', NEW.tenant_id, NEW.instanz,
      NEW.frist_abfrage_at, NEW.frist_abfrage_lease_bis, NEW.frist_abfrage_versuche, true, NULL);
  END IF;
  IF TG_OP = 'INSERT' OR (OLD.frist_uebergabe_at, OLD.frist_uebergabe_lease_bis, OLD.frist_uebergabe_versuche)
      IS DISTINCT FROM (NEW.frist_uebergabe_at, NEW.frist_uebergabe_lease_bis, NEW.frist_uebergabe_versuche) THEN
    PERFORM anruf_frist_uebernehmen(NEW.id, 'uebergabe', NEW.tenant_id, NEW.instanz,
      NEW.frist_uebergabe_at, NEW.frist_uebergabe_lease_bis, NEW.frist_uebergabe_versuche, true, NULL);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS anruf_frist_spiegel ON call;
CREATE TRIGGER anruf_frist_spiegel AFTER INSERT OR UPDATE OF
    frist_hoechstdauer_at, frist_lease_bis, frist_versuche,
    frist_geld_at, frist_geld_lease_bis, frist_geld_versuche,
    frist_abfrage_at, frist_abfrage_lease_bis, frist_abfrage_versuche,
    frist_uebergabe_at, frist_uebergabe_lease_bis, frist_uebergabe_versuche ON call
  FOR EACH ROW EXECUTE FUNCTION anruf_frist_spiegel();

CREATE OR REPLACE FUNCTION anruf_frist_vorspann_uebernehmen(
  p_call_id TEXT, p_art TEXT, p_tenant_id TEXT, p_at TIMESTAMPTZ, p_lease TIMESTAMPTZ, p_versuche BIGINT
) RETURNS void SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  anruf_status TEXT;
  anruf_instanz TEXT;
BEGIN
  IF p_at IS NULL THEN
    DELETE FROM anruf_frist WHERE call_id = p_call_id AND art = p_art;
    RETURN;
  END IF;
  SELECT status, instanz INTO anruf_status, anruf_instanz FROM call WHERE id = p_call_id;
  IF FOUND AND anruf_status <> 'active' THEN
    RETURN;
  END IF;
  PERFORM anruf_frist_uebernehmen(p_call_id, p_art, p_tenant_id, anruf_instanz, p_at, p_lease, p_versuche, true, NULL);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION anruf_frist_vorspann_spiegel() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (OLD.frist_klingel_at, OLD.frist_klingel_lease_bis, OLD.frist_klingel_versuche)
      IS DISTINCT FROM (NEW.frist_klingel_at, NEW.frist_klingel_lease_bis, NEW.frist_klingel_versuche) THEN
    PERFORM anruf_frist_vorspann_uebernehmen(NEW.call_id, 'klingel', NEW.tenant_id,
      NEW.frist_klingel_at, NEW.frist_klingel_lease_bis, NEW.frist_klingel_versuche);
  END IF;
  IF TG_OP = 'INSERT' OR (OLD.frist_wiedergabe_at, OLD.frist_wiedergabe_lease_bis, OLD.frist_wiedergabe_versuche)
      IS DISTINCT FROM (NEW.frist_wiedergabe_at, NEW.frist_wiedergabe_lease_bis, NEW.frist_wiedergabe_versuche) THEN
    PERFORM anruf_frist_vorspann_uebernehmen(NEW.call_id, 'wiedergabe', NEW.tenant_id,
      NEW.frist_wiedergabe_at, NEW.frist_wiedergabe_lease_bis, NEW.frist_wiedergabe_versuche);
  END IF;
  IF TG_OP = 'INSERT' OR (OLD.frist_el_bein_at, OLD.frist_el_bein_lease_bis, OLD.frist_el_bein_versuche)
      IS DISTINCT FROM (NEW.frist_el_bein_at, NEW.frist_el_bein_lease_bis, NEW.frist_el_bein_versuche) THEN
    PERFORM anruf_frist_vorspann_uebernehmen(NEW.call_id, 'elBein', NEW.tenant_id,
      NEW.frist_el_bein_at, NEW.frist_el_bein_lease_bis, NEW.frist_el_bein_versuche);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS anruf_frist_vorspann_spiegel ON vorspann_zustand;
CREATE TRIGGER anruf_frist_vorspann_spiegel AFTER INSERT OR UPDATE ON vorspann_zustand
  FOR EACH ROW EXECUTE FUNCTION anruf_frist_vorspann_spiegel();

CREATE OR REPLACE FUNCTION anruf_frist_vorspann_ende() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM anruf_frist WHERE call_id = OLD.call_id AND art IN ('klingel', 'wiedergabe', 'elBein');
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS anruf_frist_vorspann_ende ON vorspann_zustand;
CREATE TRIGGER anruf_frist_vorspann_ende AFTER DELETE ON vorspann_zustand
  FOR EACH ROW EXECUTE FUNCTION anruf_frist_vorspann_ende();

REVOKE EXECUTE ON FUNCTION anruf_frist_uebernehmen(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, BIGINT, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION anruf_frist_vorspann_uebernehmen(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, BIGINT) FROM PUBLIC;

DO $$
DECLARE
  mandant TEXT;
BEGIN
  FOR mandant IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.current_tenant', mandant, true);
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, versuche, instanz)
      SELECT c.id, a.art, c.tenant_id, a.at, a.lease, COALESCE(a.versuche, 0), c.instanz
        FROM call c
        CROSS JOIN LATERAL (VALUES
          ('beginn', CASE WHEN c.answered_at IS NOT NULL THEN anruf_frist_lesbar(c.answered_at, 'epoch')
                          ELSE anruf_frist_lesbar(c.started_at, 'epoch') END, NULL::timestamptz, 0::bigint),
          ('hoechstdauer', COALESCE(c.frist_hoechstdauer_at, CASE WHEN c.answered_at IS NOT NULL
                          THEN anruf_frist_hoechstdauer_um(c.answered_at, c.max_duration_s) END),
                          c.frist_lease_bis, c.frist_versuche),
          ('geld', COALESCE(c.frist_geld_at, CASE WHEN c.answered_at IS NOT NULL
                          THEN anruf_frist_lesbar(c.answered_at, now()) END),
                          c.frist_geld_lease_bis, c.frist_geld_versuche),
          ('abfrage', c.frist_abfrage_at, c.frist_abfrage_lease_bis, c.frist_abfrage_versuche),
          ('uebergabe', c.frist_uebergabe_at, c.frist_uebergabe_lease_bis, c.frist_uebergabe_versuche)
        ) AS a(art, at, lease, versuche)
        WHERE c.tenant_id = mandant AND c.status = 'active' AND a.at IS NOT NULL
        ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, lease_bis = EXCLUDED.lease_bis,
          versuche = EXCLUDED.versuche, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz;
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, versuche, instanz)
      SELECT v.call_id, a.art, v.tenant_id, a.at, a.lease, a.versuche, c.instanz
      FROM vorspann_zustand v
      LEFT JOIN call c ON c.id = v.call_id AND c.tenant_id = mandant
      CROSS JOIN LATERAL (VALUES
        ('klingel', v.frist_klingel_at, v.frist_klingel_lease_bis, v.frist_klingel_versuche),
        ('wiedergabe', v.frist_wiedergabe_at, v.frist_wiedergabe_lease_bis, v.frist_wiedergabe_versuche),
        ('elBein', v.frist_el_bein_at, v.frist_el_bein_lease_bis, v.frist_el_bein_versuche)
      ) AS a(art, at, lease, versuche)
      WHERE v.tenant_id = mandant AND a.at IS NOT NULL AND (c.id IS NULL OR c.status = 'active')
      ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, lease_bis = EXCLUDED.lease_bis,
        versuche = EXCLUDED.versuche, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz;
  END LOOP;
END $$;
