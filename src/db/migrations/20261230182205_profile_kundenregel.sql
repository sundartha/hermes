SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP POLICY IF EXISTS profile_global ON profile;
DROP POLICY IF EXISTS tenant_isolation ON profile;
CREATE POLICY tenant_isolation ON profile
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
