SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  mandant TEXT;
BEGIN
  FOR mandant IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.current_tenant', mandant, true);
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'stream_token', encode(sha256(convert_to(stream_token, 'UTF8')), 'hex'), tenant_id FROM call
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'twilio_sid', encode(sha256(convert_to(twilio_sid, 'UTF8')), 'hex'), tenant_id FROM call WHERE twilio_sid IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'el_konversation', encode(sha256(convert_to(elevenlabs_conversation_id, 'UTF8')), 'hex'), tenant_id FROM call WHERE elevenlabs_conversation_id IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'nummer_von', encode(sha256(convert_to(from_e164, 'UTF8')), 'hex'), tenant_id FROM call WHERE status = 'active' AND from_e164 IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'nummer_an', encode(sha256(convert_to(to_e164, 'UTF8')), 'hex'), tenant_id FROM call WHERE status = 'active' AND to_e164 IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION anruf_schluessel_pflegen() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.stream_token IS NOT DISTINCT FROM NEW.stream_token
     AND OLD.tenant_id IS NOT DISTINCT FROM NEW.tenant_id
     AND OLD.twilio_sid IS NOT DISTINCT FROM NEW.twilio_sid
     AND OLD.elevenlabs_conversation_id IS NOT DISTINCT FROM NEW.elevenlabs_conversation_id
     AND OLD.from_e164 IS NOT DISTINCT FROM NEW.from_e164
     AND OLD.to_e164 IS NOT DISTINCT FROM NEW.to_e164
     AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NULL;
  END IF;
  DELETE FROM anruf_schluessel WHERE call_id = NEW.id;
  INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
    VALUES (NEW.id, 'stream_token', encode(sha256(convert_to(NEW.stream_token, 'UTF8')), 'hex'), NEW.tenant_id);
  IF NEW.twilio_sid IS NOT NULL THEN
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      VALUES (NEW.id, 'twilio_sid', encode(sha256(convert_to(NEW.twilio_sid, 'UTF8')), 'hex'), NEW.tenant_id);
  END IF;
  IF NEW.elevenlabs_conversation_id IS NOT NULL THEN
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      VALUES (NEW.id, 'el_konversation', encode(sha256(convert_to(NEW.elevenlabs_conversation_id, 'UTF8')), 'hex'), NEW.tenant_id);
  END IF;
  IF NEW.status = 'active' AND NEW.from_e164 IS NOT NULL THEN
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      VALUES (NEW.id, 'nummer_von', encode(sha256(convert_to(NEW.from_e164, 'UTF8')), 'hex'), NEW.tenant_id);
  END IF;
  IF NEW.status = 'active' AND NEW.to_e164 IS NOT NULL THEN
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      VALUES (NEW.id, 'nummer_an', encode(sha256(convert_to(NEW.to_e164, 'UTF8')), 'hex'), NEW.tenant_id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS anruf_schluessel_pflegen ON call;
CREATE TRIGGER anruf_schluessel_pflegen
  AFTER INSERT OR UPDATE OF stream_token, twilio_sid, tenant_id, elevenlabs_conversation_id, from_e164, to_e164, status ON call
  FOR EACH ROW EXECUTE FUNCTION anruf_schluessel_pflegen();

DO $$
DECLARE
  mandant TEXT;
BEGIN
  FOR mandant IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.current_tenant', mandant, true);
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'el_konversation', encode(sha256(convert_to(elevenlabs_conversation_id, 'UTF8')), 'hex'), tenant_id FROM call WHERE status = 'active' AND elevenlabs_conversation_id IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'nummer_von', encode(sha256(convert_to(from_e164, 'UTF8')), 'hex'), tenant_id FROM call WHERE status = 'active' AND from_e164 IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
    INSERT INTO anruf_schluessel (call_id, art, wert_hash, tenant_id)
      SELECT id, 'nummer_an', encode(sha256(convert_to(to_e164, 'UTF8')), 'hex'), tenant_id FROM call WHERE status = 'active' AND to_e164 IS NOT NULL
      ON CONFLICT (call_id, art) DO NOTHING;
  END LOOP;
END $$;
