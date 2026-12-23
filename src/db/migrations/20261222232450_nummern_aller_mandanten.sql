SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION nummern_aller_mandanten() RETURNS SETOF number SECURITY INVOKER AS $$
DECLARE
  mandant_id TEXT;
  vorher TEXT := current_setting('app.current_tenant', true);
BEGIN
  FOR mandant_id IN SELECT t.id FROM tenant t ORDER BY t.id LOOP
    PERFORM set_config('app.current_tenant', mandant_id, true);
    RETURN QUERY SELECT n.* FROM number n WHERE n.tenant_id = mandant_id;
  END LOOP;
  PERFORM set_config('app.current_tenant', COALESCE(vorher, ''), true);
  RETURN;
END;
$$ LANGUAGE plpgsql;
