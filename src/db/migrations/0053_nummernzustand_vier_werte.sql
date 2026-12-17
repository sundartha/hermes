SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  mandant TEXT;
BEGIN
  FOR mandant IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.current_tenant', mandant, true);
    UPDATE number SET status = 'provisioning' WHERE status IN ('requested', 'capturing');
    UPDATE number SET status = 'released' WHERE status = 'suspended';
  END LOOP;
END $$;
