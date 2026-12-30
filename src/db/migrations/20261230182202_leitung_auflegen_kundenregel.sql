SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP POLICY IF EXISTS leitung_auflegen_global ON leitung_auflegen;
DROP POLICY IF EXISTS tenant_isolation ON leitung_auflegen;
CREATE POLICY tenant_isolation ON leitung_auflegen
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
