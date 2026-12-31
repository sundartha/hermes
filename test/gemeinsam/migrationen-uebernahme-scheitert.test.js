import { test } from "node:test";
import assert from "node:assert/strict";

import { startServerExpectExit } from "../helpers.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { pgStartUmgebung } from "./pg-start-umgebung.js";

const START_FRIST_MS = 90_000;
const EXIT_NACH_ABBRUCH = 1;
const TOKEN = { HERMES_DEPLOY_TOKEN: "s4-uebernahme-scheitert-deploy-token-mindestens-32" };
const ERSTE_DATEI = "0001_ausgang.sql";
const ZWEITE_DATEI = "0002_versionstabelle.sql";

async function tabelleVorhanden(verbindung, name) {
  const { rows } = await verbindung.query(
    "SELECT 1 FROM pg_class WHERE relname = $1 AND relkind = 'r'",
    [name],
  );
  return rows.length === 1;
}

test(
  "S4: scheitert 0002 bei fehlender Versionstabelle, endet der Start mit Exit 1, nennt beide Dateien und lässt nichts zurück",
  { timeout: START_FRIST_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const verbindung = await db.verbinden();
    await verbindung.query("CREATE TYPE schema_migrations AS ENUM ('kein_tabellenname')");

    const ergebnis = await startServerExpectExit({
      env: pgStartUmgebung(db.adresse, TOKEN),
    });

    assert.equal(ergebnis.code, EXIT_NACH_ABBRUCH);
    assert.ok(
      ergebnis.output.includes(ERSTE_DATEI) && ergebnis.output.includes(ZWEITE_DATEI),
      `Meldung muss ${ERSTE_DATEI} und ${ZWEITE_DATEI} nennen:\n${ergebnis.output}`,
    );
    assert.equal(await tabelleVorhanden(verbindung, "schema_migrations"), false);
    assert.equal(
      await tabelleVorhanden(verbindung, "account"),
      false,
      "0001 gehört zur selben Transaktion und ist zurückgerollt",
    );
    assert.ok(!ergebnis.output.includes(db.adresse), "Zugangsdaten stehen nicht in der Ausgabe");
  },
);
