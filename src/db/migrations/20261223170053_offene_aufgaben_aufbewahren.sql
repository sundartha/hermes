SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Aufgaben verfallen ab ihrer Anlage, ob offen oder erledigt (src/store/anrufe.js).
CREATE OR REPLACE FUNCTION mandant_arbeit_tabelle() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'vorspann_zustand' THEN
    PERFORM mandant_arbeit_melden('vorspann', NEW.tenant_id, NEW.expires_at);
  ELSIF TG_TABLE_NAME = 'anruf_ki_offen' THEN
    PERFORM mandant_arbeit_melden('ki_offen', NEW.tenant_id, '-infinity');
  ELSIF TG_TABLE_NAME = 'number' THEN
    PERFORM mandant_arbeit_melden('nummer', NEW.tenant_id, '-infinity');
  ELSIF TG_TABLE_NAME = 'action_item' THEN
    PERFORM mandant_arbeit_melden('aufbewahren', NEW.tenant_id, anruf_frist_lesbar(NEW.created_at, '-infinity'));
  ELSIF TG_TABLE_NAME = 'notification' THEN
    PERFORM mandant_arbeit_melden('aufbewahren', NEW.tenant_id, anruf_frist_lesbar(NEW.at, '-infinity'));
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER mandant_arbeit_tabelle AFTER INSERT ON action_item
  FOR EACH ROW EXECUTE FUNCTION mandant_arbeit_tabelle();

-- Alte offene Aufgaben hat der Trigger nie gemeldet: jeden Kunden einmal besuchen.
INSERT INTO mandant_arbeit (art, tenant_id, ab)
  SELECT 'aufbewahren', id, '-infinity' FROM tenant
  ON CONFLICT (art, tenant_id) DO UPDATE SET ab = '-infinity';
