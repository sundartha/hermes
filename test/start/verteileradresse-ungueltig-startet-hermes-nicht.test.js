import assert from "node:assert/strict";
import { test } from "node:test";

import { startServerExpectExit } from "../helpers.js";
import { PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });

for (const { fall, adresse } of [
  { fall: "unlesbar", adresse: `verteiler ${PASSWORT_BEISPIEL}` },
  { fall: "ohne Port", adresse: `postgres://hermes:${PASSWORT_BEISPIEL}@db.test/hermes` },
]) {
  test(`Ist die Adresse des Verbindungsverteilers ${fall}, startet Hermes nicht und nennt die Einstellung, aber nicht ihren Wert`, ZEITGRENZE, async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;

    const { code, output } = await startServerExpectExit({ env: pgStartUmgebung(db.adresse, { DATABASE_POOLER_URL: adresse }) });


    assert.equal(code, 1);
    assert.match(output, /fehlt\/ungueltig: DATABASE_POOLER_URL$/m);
    assert.ok(!output.includes(PASSWORT_BEISPIEL), `Der Wert steht in der Ausgabe:\n${output}`);
  });
}
