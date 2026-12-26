SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Ein Leitungsplatz besteht, solange der Anruf laeuft (Zeile 'beginn' in anruf_frist) oder das Auflegen einer
-- Leitung noch nicht bestaetigt ist (Zeile in leitung_auflegen). Die Datenbank haelt die Regel in derselben
-- Transaktion wie das Ende. Die Sperre kommt vor dem Loeschen: Von zwei gleichzeitigen Bestaetigungen sieht so
-- die zweite, dass die erste fertig ist.
CREATE OR REPLACE FUNCTION leitungsplatz_frei() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM leitungsplatz WHERE call_id = OLD.call_id ORDER BY anbieter FOR UPDATE;
  DELETE FROM leitungsplatz WHERE call_id = OLD.call_id
    AND NOT EXISTS (SELECT 1 FROM anruf_frist WHERE call_id = OLD.call_id AND art = 'beginn')
    AND NOT EXISTS (SELECT 1 FROM leitung_auflegen WHERE call_id = OLD.call_id);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Meldet sich eine Leitung erst nach dem Ende des Anrufs, zaehlt sie wieder, bis sie weg ist. DO UPDATE sperrt
-- einen vorhandenen Platz gegen ein gleichzeitiges Ende.
CREATE OR REPLACE FUNCTION leitungsplatz_offen() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
    VALUES (NEW.call_id, 'telnyx', NEW.tenant_id, 'infinity', CASE NEW.weg WHEN 'texml' THEN 'eingehend' ELSE 'ausgehend' END)
    ON CONFLICT (call_id, anbieter) DO UPDATE SET ablauf_um = EXCLUDED.ablauf_um;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Reihenfolge wie beim Ende eines Anrufs: erst leitung_auflegen, dann anruf_frist.
CREATE OR REPLACE TRIGGER leitungsplatz_offen AFTER INSERT ON leitung_auflegen
  FOR EACH ROW EXECUTE FUNCTION leitungsplatz_offen();
CREATE OR REPLACE TRIGGER leitungsplatz_frei AFTER DELETE ON leitung_auflegen
  FOR EACH ROW EXECUTE FUNCTION leitungsplatz_frei();
CREATE OR REPLACE TRIGGER leitungsplatz_frei AFTER DELETE ON anruf_frist
  FOR EACH ROW WHEN (OLD.art = 'beginn') EXECUTE FUNCTION leitungsplatz_frei();

-- Bestand. Wartende behalten ihre Frist.
DELETE FROM leitungsplatz p WHERE p.richtung <> 'wartend'
  AND NOT EXISTS (SELECT 1 FROM anruf_frist f WHERE f.call_id = p.call_id AND f.art = 'beginn')
  AND NOT EXISTS (SELECT 1 FROM leitung_auflegen a WHERE a.call_id = p.call_id);
UPDATE leitungsplatz SET ablauf_um = 'infinity' WHERE richtung <> 'wartend';
INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  SELECT call_id, 'telnyx', tenant_id, 'infinity', CASE weg WHEN 'texml' THEN 'eingehend' ELSE 'ausgehend' END
  FROM leitung_auflegen
  ON CONFLICT (call_id, anbieter) DO NOTHING;
