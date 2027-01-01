import assert from "node:assert/strict";
import { test } from "node:test";

import { makeFristenLauf } from "../../src/anrufe/eingang.ts";

const TAKT_MS = 15000;
const LIMIT = 5;

function makeBetrieb() {
  const betrieb = { lesenScheitert: true, beendenScheitert: false, beendet: [] };
  const hier = [
    { id: "abgelaufen_a", status: "active", twilioSid: "CA_a" },
    { id: "abgelaufen_b", status: "active", twilioSid: "CA_b" },
  ];
  const store = {
    faelligeFristen: async () => {
      if (betrieb.lesenScheitert) throw new Error("db nicht erreichbar");
      return [];
    },
    attachActiveCall: async () => null,
    leseCallUngebunden: async () => null,
  };
  const beende = async (call) => {
    if (betrieb.beendenScheitert) throw new Error("hangup weg");
    betrieb.beendet.push(call.id);
    hier.find((eintrag) => eintrag.id === call.id).status = "completed";
  };
  const abgelaufeneHier = () => hier.filter((call) => call.status === "active");
  const lauf = makeFristenLauf({ store, beende, limitJeMandant: LIMIT, leaseMs: TAKT_MS, abgelaufeneHier });
  return { betrieb, lauf };
}

test("Fristenlauf-Lesefehler: ein einzelner fehlgeschlagener Takt beendet keinen Anruf", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 0, gelesen: false });
  assert.deepEqual(betrieb.beendet, []);
});

test("Fristenlauf-Lesefehler: nach dem zweiten fehlgeschlagenen Takt endet jeder hier gebundene abgelaufene Anruf", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  await lauf.takt();
  const zweiter = await lauf.takt();
  assert.deepEqual(betrieb.beendet, ["abgelaufen_a", "abgelaufen_b"]);
  assert.deepEqual(zweiter, { beendet: 2, offen: 0, gelesen: false });
});

test("Fristenlauf-Lesefehler: ein gelungenes Lesen dazwischen setzt die Zaehlung zurueck", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  await lauf.takt();
  betrieb.lesenScheitert = false;
  assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 0, gelesen: true });
  betrieb.lesenScheitert = true;
  await lauf.takt();
  assert.deepEqual(betrieb.beendet, []);
  await lauf.takt();
  assert.deepEqual(betrieb.beendet, ["abgelaufen_a", "abgelaufen_b"]);
});

test("Fristenlauf-Lesefehler: scheitert das Beenden, beendet der naechste fehlgeschlagene Takt die Anrufe", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  betrieb.beendenScheitert = true;
  await lauf.takt();
  assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 2, gelesen: false });
  assert.deepEqual(betrieb.beendet, []);
  betrieb.beendenScheitert = false;
  assert.deepEqual(await lauf.takt(), { beendet: 2, offen: 0, gelesen: false });
  assert.deepEqual(betrieb.beendet, ["abgelaufen_a", "abgelaufen_b"]);
});
