SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION nummer_schluessel_pflegen() RETURNS trigger SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.e164 IS NOT NULL THEN
    DELETE FROM nummer_schluessel WHERE e164_hash = encode(sha256(convert_to(OLD.e164, 'UTF8')), 'hex');
    INSERT INTO nummer_schluessel (e164_hash, tenant_id)
      SELECT encode(sha256(convert_to(e164, 'UTF8')), 'hex'), tenant_id
        FROM number WHERE e164 = OLD.e164
        ORDER BY (status = 'active') DESC, id
        LIMIT 1
      ON CONFLICT (e164_hash) DO NOTHING;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.e164 IS NOT NULL THEN
    INSERT INTO nummer_schluessel (e164_hash, tenant_id)
      VALUES (encode(sha256(convert_to(NEW.e164, 'UTF8')), 'hex'), NEW.tenant_id)
      ON CONFLICT (e164_hash) DO UPDATE SET tenant_id = EXCLUDED.tenant_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
