import assert from "node:assert/strict";
import { test } from "node:test";

import { anweisungenBisZurueck, anspruchsabschnitteErkannt } from "./anspruchsverbindung-abschnitt.js";

const ANSPRUCH = "UPDATE call SET el_nachlauf_started_at = now()";
const TAKT = "WITH kandidaten AS (SELECT 1)";
const ZEITGRENZE = "SELECT set_config('statement_timeout', '5s', true)";

function mitschnittAus(verbindungen, geschlossen = []) {
  return {
    verbindungen: () => verbindungen,
    geschlossen: () => verbindungen.map((_anweisungen, nr) => geschlossen.includes(nr)),
    warteBis: async (_t, bedingung) => assert.ok(bedingung()),
  };
}

test("Der Abschnitt reicht von vorher bis einschliesslich zum ersten ROLLBACK", () => {
  const mitschnitt = mitschnittAus([["alt", "ROLLBACK", ZEITGRENZE, "ROLLBACK", TAKT]]);
  assert.deepEqual(anweisungenBisZurueck(mitschnitt, 0, [1]), ["ROLLBACK"]);
  assert.deepEqual(anweisungenBisZurueck(mitschnitt, 0, [2]), [ZEITGRENZE, "ROLLBACK"]);
});

test("Ohne ROLLBACK reicht der Abschnitt bis zum Ende", () => {
  const mitschnitt = mitschnittAus([["alt", ZEITGRENZE, ANSPRUCH]]);
  assert.deepEqual(anweisungenBisZurueck(mitschnitt, 0, [1]), [ZEITGRENZE, ANSPRUCH]);
});

test("Eine Takt-Anweisung nach dem ROLLBACK macht die Anspruchsverbindung nicht zum Takt", async (t) => {
  const mitschnitt = mitschnittAus([["alt", ZEITGRENZE, ANSPRUCH, "ROLLBACK", TAKT], ["alt", TAKT]]);
  assert.deepEqual(await anspruchsabschnitteErkannt(t, mitschnitt, { vorher: [1, 1], gehalten: [0, 1] }), [0]);
});

test("Eine gehaltene Verbindung, die nach dem Messpunkt nur Unbekanntes und dann COMMIT sendet, ist eingeordnet und keine Anspruchsverbindung", async (t) => {
  const mitschnitt = mitschnittAus([["BEGIN", "SELECT pg_try_advisory_xact_lock(7)", "UPDATE instanz SET gesehen = now()", "COMMIT"]]);
  assert.deepEqual(
    await anspruchsabschnitteErkannt(t, mitschnitt, { vorher: [1], gehalten: [0] }),
    [],
    "nach COMMIT ist die Verbindung eingeordnet: ohne Merkmal keine Anspruchsverbindung, und die Einordnung wartet nicht weiter auf sie",
  );
});

test("Wird eine gehaltene Verbindung ohne COMMIT oder ROLLBACK seit dem Messpunkt geschlossen, endet die Einordnung sofort mit Fehler", async (t) => {
  const mitschnitt = mitschnittAus([["BEGIN", "SELECT pg_try_advisory_xact_lock(7)"], ["alt", TAKT]], [0]);
  await assert.rejects(
    anspruchsabschnitteErkannt(t, mitschnitt, { vorher: [1, 1], gehalten: [0, 1] }),
    (fehler) => /geschlossen/.test(fehler.message) && fehler.message.includes('"nr":0') && fehler.message.includes("SELECT pg_try_advisory_xact_lock(7)"),
    "die Einordnung endet mit einem Fehler, der die geschlossene Verbindung und ihre Anweisungen seit dem Messpunkt nennt, statt keine Anspruchsverbindung zu melden",
  );
});
