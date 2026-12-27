import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPostgresBisAustritt } from "../anrufe/hermes-mit-postgres.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { mitGestartetemHermes, pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const OHNE_PORTAL = { SESSION_SECRET: "" };

const vererbeSystemrolleAn = (rolle) =>
  mitVerbindung(process.env[POSTGRES_VARIABLE], (verwaltung) => verwaltung.query(`GRANT ${SYSTEM_LESER} TO ${rolle} WITH INHERIT TRUE`));

test("Erbt die Anmeldung von Hermes nach einem gelungenen Start die Systemrolle, endet der nächste Start auch ohne Portal mit Exit-Code 1 und nennt die Rolle, sonst sähe Hermes ohne Wechsel alle Kunden", async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitGestartetemHermes(db.adresse, OHNE_PORTAL, () => vererbeSystemrolleAn(db.rolle));

  const { code, output } = await starteHermesAufPostgresBisAustritt(db.adresse, pgStartUmgebung(db.adresse, OHNE_PORTAL));

  assert.equal(code, 1, `erwartet Exit-Code 1, Ausgabe:\n${output}`);
  assert.ok(output.includes(SYSTEM_LESER), `die Ausgabe nennt ${SYSTEM_LESER}, war:\n${output}`);
});
