import { test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { applySchema } from "../../src/db/migrate.ts";

const RLS_AUSNAHMEN = Object.freeze({
  account: "identity(sub)->tenant-Resolver, laeuft VOR app.current_tenant (schema.sql)",
  session: "Sitzungs-Aufloesung, laeuft VOR app.current_tenant",
  audit_log:
    "append-only, privilegierter Insert-Pfad; laut schema.sql NIE ueber " +
    "portalStore/Kunden-Reads exponiert",
});

async function rlsInventar(db) {
  const { rows } = await db.query(`
    SELECT c.relname AS tabelle,
           c.relrowsecurity AS enabled,
           c.relforcerowsecurity AS forced,
           (SELECT count(*) FROM pg_policies p
             WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND EXISTS (SELECT 1 FROM information_schema.columns col
                    WHERE col.table_schema = 'public'
                      AND col.table_name = c.relname
                      AND col.column_name = 'tenant_id')
     ORDER BY c.relname`);
  return rows.map((zeile) => ({
    tabelle: zeile.tabelle,
    enabled: zeile.enabled === true,
    forced: zeile.forced === true,
    policies: Number(zeile.policies),
  }));
}

const abgeschirmt = (eintrag) => eintrag.enabled && eintrag.forced && eintrag.policies > 0;

async function schemaInventar() {
  const db = await neueTestdatenbank();
  await applySchema({ query: (text, parameter) => db.query(text, parameter), exec: (sql) => db.exec(sql) });
  return { inventar: await rlsInventar(db) };
}

test("SEC-P6-7: jede Tabelle mit tenant_id hat FORCE + Policy oder steht begruendet in der Ausnahmeliste", async () => {
  const { inventar } = await schemaInventar();
  assert.ok(inventar.length > 0, "das Inventar ist leer - die Abfrage misst nichts");
  const ungeschuetzt = inventar
    .filter((eintrag) => !abgeschirmt(eintrag) && !(eintrag.tabelle in RLS_AUSNAHMEN))
    .map((eintrag) => `${eintrag.tabelle} (enabled=${eintrag.enabled} forced=${eintrag.forced} policies=${eintrag.policies})`);
  assert.deepEqual(
    ungeschuetzt,
    [],
    "Tabellen mit tenant_id ohne FORCE+Policy und ohne begruendete Ausnahme",
  );
});
