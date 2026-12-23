import assert from "node:assert/strict";
import { test } from "node:test";

import { anspruchsverbindungenErkannt } from "./anspruchsverbindung.js";

const BEGINN = "BEGIN";
const ZEITGRENZE = "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)";
const KONTEXT = "SELECT set_config('app.current_tenant', $1, true)";
const ANSPRUCH = "UPDATE call SET el_nachlauf_started_at = now() WHERE id = $1";
const HOECHSTDAUER = "INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz) VALUES ($1, 'hoechstdauer', $2, $3::timestamptz, $4)";
const FAELLIG = "WITH kandidaten AS (SELECT call_id FROM anruf_frist WHERE faellig_um <= now()) SELECT call_id FROM kandidaten";
const ABSCHLUSS = "COMMIT";
const ZURUECK = "ROLLBACK";
const GEHALTEN = [0, 1];
const VORHER = [0, 0];

const mitschnittAus = (verbindungen) => ({
  verbindungen: () => verbindungen,
  warteBis: async (_t, bedingung) => assert.ok(bedingung(), JSON.stringify(verbindungen)),
});

const ergebnis = (t, verbindungen) => anspruchsverbindungenErkannt(t, mitschnittAus(verbindungen), { vorher: VORHER, gehalten: GEHALTEN });

test("Echter Anspruch mit Zeitgrenze, Mandanten-Kontext, UPDATE und COMMIT ist Anspruchsverbindung", async (t) => {
  const anspruch = [BEGINN, ZEITGRENZE, KONTEXT, ANSPRUCH, ABSCHLUSS];
  const takt = [BEGINN, KONTEXT, HOECHSTDAUER, ABSCHLUSS];
  assert.deepEqual(await ergebnis(t, [takt, anspruch]), [1]);
});

test("Verbindung mit Kontext und geschriebener Höchstdauer-Frist bleibt Takt", async (t) => {
  const takt = [BEGINN, KONTEXT, HOECHSTDAUER, ABSCHLUSS];
  assert.deepEqual(await ergebnis(t, [takt, [BEGINN, ZURUECK]]), [1]);
});

test("Verbindung mit Kontext und Fristen-Abfrage bleibt Takt", async (t) => {
  const takt = [BEGINN, KONTEXT, FAELLIG, ABSCHLUSS];
  assert.deepEqual(await ergebnis(t, [[BEGINN, ZURUECK], takt]), [0]);
});

test("Zwei Verbindungen mit nur ROLLBACK sind beide Anspruchsverbindungen", async (t) => {
  assert.deepEqual(await ergebnis(t, [[BEGINN, ZURUECK], [BEGINN, ZURUECK]]), [0, 1]);
});
