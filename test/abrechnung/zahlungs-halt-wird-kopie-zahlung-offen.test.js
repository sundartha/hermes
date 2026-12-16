import assert from "node:assert/strict";
import { test } from "node:test";

import { HTTP_FORBIDDEN, BASIS_ENV, aufbau, rufe, anrufeVon } from "../helpers/ausgehende-sperren.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HALT_UEBERTRAGEN_VERSION = 49;
const VERSION_VERGESSEN_SQL = "DELETE FROM schema_migrations WHERE version = $1";
const BESTAND_SETZEN_SQL = "UPDATE tenant SET stripe_billing_hold = $2, abo_zustand = $3 WHERE id = $1";
const KOPIE_LESEN_SQL = "SELECT abo_zustand FROM tenant WHERE id = $1";

const BESTAND = [
  { name: "halt", halt: "payment_failed", kopie: null },
  { name: "haltkopie", halt: "payment_failed", kopie: "aktiv" },
  { name: "ohnehalt", halt: null, kopie: null },
];

async function bestandVorDerMigration() {
  const seed = aufbau(BESTAND.map(({ name }) => ({ name })));
  const mandanten = vorspannMandantenUmgebung(seed.tenants.map((eintrag) => eintrag.id));
  const erster = await starteHermesAufPglite({ env: { ...BASIS_ENV, ...mandanten }, seed });
  let srv;
  try {
    for (const { name, halt, kopie } of BESTAND) await erster.sql(BESTAND_SETZEN_SQL, [`t-${name}`, halt, kopie]);
    await erster.sql(VERSION_VERGESSEN_SQL, [HALT_UEBERTRAGEN_VERSION]);
    srv = await erster.neustart();
  } finally {
    if (!srv) await erster.stop();
  }
  return srv;
}

async function kopieVon(srv, name) {
  const { rows } = await srv.sql(KOPIE_LESEN_SQL, [`t-${name}`]);
  return rows[0].abo_zustand;
}

test("Kriterium 16b: nach der Migration hat ein Mandant mit Zahlungs-Halt und leerer Kopie die Kopie zahlung_offen und place_call wird mit abo abgelehnt", async () => {
  const srv = await bestandVorDerMigration();
  try {
    assert.equal(
      await kopieVon(srv, "halt"),
      "zahlung_offen",
      "ein gesetzter Zahlungs-Halt bei leerer Kopie wird beim Start in die Kopie zahlung_offen übertragen",
    );
    const antwort = await rufe(srv, "halt");
    assert.equal(antwort.status, HTTP_FORBIDDEN, JSON.stringify(antwort.body));
    assert.equal(antwort.body.reason, "abo", "der übertragene Halt sperrt mit Grund abo");
    assert.deepEqual(await anrufeVon(srv, "halt"), []);
  } finally {
    await srv.stop();
  }
});

test("Kriterium 16b: die Migration lässt eine schon gefüllte Kopie und einen Mandanten ohne Halt unverändert", async () => {
  const srv = await bestandVorDerMigration();
  try {
    assert.equal(await kopieVon(srv, "haltkopie"), "aktiv", "eine gefüllte Kopie bleibt trotz Halt");
    assert.equal(await kopieVon(srv, "ohnehalt"), null, "ohne Halt bleibt die Kopie leer");
  } finally {
    await srv.stop();
  }
});
