SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP POLICY IF EXISTS anruf_frist_global ON anruf_frist;
DROP POLICY IF EXISTS tenant_isolation ON anruf_frist;
CREATE POLICY tenant_isolation ON anruf_frist
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
