import assert from "node:assert/strict";

const PFLICHTWERTE = Object.freeze({
  stream_token: "tok_legacy",
  direction: "outbound",
  status: "completed",
  started_at: "2026-01-01T00:00:00.000Z",
});
const NOT_NULL_VERLETZUNG = "23502";

const literal = (wert) => (wert === null ? "NULL" : `'${String(wert).replaceAll("'", "''")}'`);

function anrufEinfuegenSql({ id, tenantId }) {
  const werte = { id, tenant_id: tenantId, ...PFLICHTWERTE };
  const spalten = Object.keys(werte).join(", ");
  return `INSERT INTO call (${spalten}) VALUES (${Object.values(werte).map(literal).join(", ")})`;
}

const ablehnungProbeSql = (einfuegen) => `DO $probe$
DECLARE code text := 'keiner'; spalte text := '';
BEGIN
  BEGIN
    ${einfuegen};
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS code = RETURNED_SQLSTATE, spalte = COLUMN_NAME;
  END;
  RAISE EXCEPTION 'Anlegen: sqlstate=% spalte=%', code, spalte;
END $probe$`;

export async function anrufOhneMandantAbgelehnt(srv, id) {
  await assert.rejects(
    srv.sql(ablehnungProbeSql(anrufEinfuegenSql({ id, tenantId: null }))),
    (fehler) => {
      assert.equal(
        fehler.message,
        `Anlegen: sqlstate=${NOT_NULL_VERLETZUNG} spalte=tenant_id`,
        "Postgres lehnt einen Anruf ohne Mandant mit einer Not-Null-Verletzung der Spalte tenant_id ab",
      );
      return true;
    },
  );
}

export async function anrufMitMandantAnlegen(srv, { id, tenantId }) {
  await srv.sql(anrufEinfuegenSql({ id, tenantId }));
  const { rows } = await srv.sql("SELECT tenant_id FROM call WHERE id = $1", [id]);
  assert.deepEqual(rows, [{ tenant_id: tenantId }], "derselbe Anruf mit Mandant laesst sich anlegen");
}
