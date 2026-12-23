SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS mandant_arbeit (
  art TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  ab TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (art, tenant_id)
);

ALTER TABLE mandant_arbeit ENABLE ROW LEVEL SECURITY;
ALTER TABLE mandant_arbeit FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mandant_arbeit_global ON mandant_arbeit;
CREATE POLICY mandant_arbeit_global ON mandant_arbeit USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION mandant_arbeit_melden(p_art TEXT, p_tenant_id TEXT, p_ab TIMESTAMPTZ)
RETURNS void SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO mandant_arbeit (art, tenant_id, ab)
    VALUES (p_art, p_tenant_id, COALESCE(p_ab, '-infinity'))
    ON CONFLICT (art, tenant_id) DO UPDATE SET ab = LEAST(mandant_arbeit.ab, EXCLUDED.ab);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION mandant_arbeit_anruf() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ende TIMESTAMPTZ := anruf_frist_lesbar(NEW.ended_at, '-infinity');
  v_neu BOOLEAN := TG_OP = 'INSERT';
  v_ende_neu BOOLEAN := TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.ended_at IS DISTINCT FROM NEW.ended_at;
BEGIN
  IF v_neu THEN
    PERFORM mandant_arbeit_melden('anrufe', NEW.tenant_id, '-infinity');
  END IF;
  IF NEW.status <> 'active' AND v_ende_neu THEN
    PERFORM mandant_arbeit_melden('kosten', NEW.tenant_id, v_ende);
    PERFORM mandant_arbeit_melden('sprachminute', NEW.tenant_id, v_ende);
    PERFORM mandant_arbeit_melden('aufbewahren', NEW.tenant_id, v_ende);
  END IF;
  IF NEW.diagnostic AND NEW.ended_at IS NOT NULL
      AND (v_ende_neu OR OLD.diagnostic IS DISTINCT FROM NEW.diagnostic) THEN
    PERFORM mandant_arbeit_melden('diagnose', NEW.tenant_id, v_ende);
  END IF;
  IF NEW.ended_at IS NOT NULL AND NEW.result IS NOT NULL AND jsonb_exists(NEW.result, 'evidence')
      AND (v_ende_neu OR OLD.result IS NULL OR NOT jsonb_exists(OLD.result, 'evidence')) THEN
    PERFORM mandant_arbeit_melden('belege', NEW.tenant_id, v_ende);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS mandant_arbeit_anruf ON call;
CREATE TRIGGER mandant_arbeit_anruf AFTER INSERT OR UPDATE OF status, ended_at, diagnostic, result ON call
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_anruf();

CREATE OR REPLACE FUNCTION mandant_arbeit_tabelle() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'vorspann_zustand' THEN
    PERFORM mandant_arbeit_melden('vorspann', NEW.tenant_id, NEW.expires_at);
  ELSIF TG_TABLE_NAME = 'anruf_ki_offen' THEN
    PERFORM mandant_arbeit_melden('ki_offen', NEW.tenant_id, '-infinity');
  ELSIF TG_TABLE_NAME = 'number' THEN
    PERFORM mandant_arbeit_melden('nummer', NEW.tenant_id, '-infinity');
  ELSIF TG_TABLE_NAME = 'action_item' THEN
    IF NEW.done THEN
      PERFORM mandant_arbeit_melden('aufbewahren', NEW.tenant_id, anruf_frist_lesbar(NEW.created_at, '-infinity'));
    END IF;
  ELSIF TG_TABLE_NAME = 'notification' THEN
    PERFORM mandant_arbeit_melden('aufbewahren', NEW.tenant_id, anruf_frist_lesbar(NEW.at, '-infinity'));
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS mandant_arbeit_tabelle ON vorspann_zustand;
CREATE TRIGGER mandant_arbeit_tabelle AFTER INSERT OR UPDATE OF expires_at ON vorspann_zustand
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_tabelle();

DROP TRIGGER IF EXISTS mandant_arbeit_tabelle ON anruf_ki_offen;
CREATE TRIGGER mandant_arbeit_tabelle AFTER INSERT ON anruf_ki_offen
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_tabelle();

DROP TRIGGER IF EXISTS mandant_arbeit_tabelle ON number;
CREATE TRIGGER mandant_arbeit_tabelle AFTER INSERT OR UPDATE OF status, e164 ON number
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_tabelle();

DROP TRIGGER IF EXISTS mandant_arbeit_tabelle ON action_item;
CREATE TRIGGER mandant_arbeit_tabelle AFTER INSERT OR UPDATE OF done ON action_item
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_tabelle();

DROP TRIGGER IF EXISTS mandant_arbeit_tabelle ON notification;
CREATE TRIGGER mandant_arbeit_tabelle AFTER INSERT ON notification
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_tabelle();

REVOKE EXECUTE ON FUNCTION mandant_arbeit_melden(TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;

INSERT INTO mandant_arbeit (art, tenant_id, ab)
  SELECT a.art, t.id, '-infinity'
  FROM tenant t
  CROSS JOIN (VALUES ('anrufe'), ('aufbewahren'), ('belege'), ('diagnose'), ('ki_offen'),
                     ('kosten'), ('nummer'), ('sprachminute'), ('vorspann')) AS a(art)
  ON CONFLICT (art, tenant_id) DO UPDATE SET ab = '-infinity';
