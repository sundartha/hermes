import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";

const TRIGGER = "number_platform_binding_guard";

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });

async function triggerVorhanden(db) {
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM pg_trigger WHERE tgname = $1", [TRIGGER]);
  return rows[0].anzahl;
}

test("Fehlen in einer vollen Datenbank die Einträge der Migrationen und ein Trigger, legt der nächste Start den Trigger wieder an", async () => {
  const hermes = laufendesHermes();
  await hermes.db.exec(`DROP TRIGGER ${TRIGGER} ON number`);
  assert.equal(await triggerVorhanden(hermes.db), 0, "Vorbedingung: der vom Schema angelegte Trigger fehlt");
  await hermes.db.exec("DELETE FROM schema_migrations");
  await hermes.schemaErneutAnwenden();
  assert.equal(await triggerVorhanden(hermes.db), 1, "das erneut angewendete Schema legt den Trigger wieder an");
});
