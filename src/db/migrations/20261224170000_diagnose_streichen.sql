SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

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
  IF NEW.ended_at IS NOT NULL AND NEW.result IS NOT NULL AND jsonb_exists(NEW.result, 'evidence')
      AND (v_ende_neu OR OLD.result IS NULL OR NOT jsonb_exists(OLD.result, 'evidence')) THEN
    PERFORM mandant_arbeit_melden('belege', NEW.tenant_id, v_ende);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS mandant_arbeit_anruf ON call;
CREATE TRIGGER mandant_arbeit_anruf AFTER INSERT OR UPDATE OF status, ended_at, result ON call
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_anruf();

DELETE FROM mandant_arbeit WHERE art = 'diagnose';
