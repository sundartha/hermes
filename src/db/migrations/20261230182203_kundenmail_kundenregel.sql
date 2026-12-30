SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP POLICY IF EXISTS kundenmail_global ON kundenmail;
DROP POLICY IF EXISTS tenant_isolation ON kundenmail;
CREATE POLICY tenant_isolation ON kundenmail
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
