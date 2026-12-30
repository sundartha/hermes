SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP POLICY IF EXISTS zusammenfassung_uebersetzt_global ON zusammenfassung_uebersetzt;
DROP POLICY IF EXISTS tenant_isolation ON zusammenfassung_uebersetzt;
CREATE POLICY tenant_isolation ON zusammenfassung_uebersetzt
  USING (tenant_id = current_setting('app.current_tenant', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true));
