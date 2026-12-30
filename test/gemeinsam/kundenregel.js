const NUR_EIGENER_KUNDE = "tenant_id = current_setting('app.current_tenant', true)";

export async function verlangeEingestelltenKunden(sql, tabellen) {
  for (const tabelle of tabellen) {
    await sql(`DROP POLICY ${tabelle}_global ON ${tabelle}`);
    await sql(`CREATE POLICY tenant_isolation ON ${tabelle} USING (${NUR_EIGENER_KUNDE}) WITH CHECK (${NUR_EIGENER_KUNDE})`);
  }
}
