import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";

import { starteFristenTakt } from "../../src/anrufe/eingang.ts";

const ZEITGRENZE_MS = 120_000;
const KUNDE = "t_fristen_abfrage";
const ABGELAUFEN = "call_hoechstdauer_erreicht";
const OHNE_UEBERGABE = "call_uebergabe_ueberfaellig";

function aufbau(abfrageLesen) {
  const faellig = { hoechstdauer: [], uebergabe: [] };
  const beendet = [];
  const umgeleitet = [];
  const ereignisse = new EventEmitter();
  let ausloesen;
  starteFristenTakt({
    store: {
      faelligeFristen: async ({ art }) => (art === "abfrage" ? abfrageLesen() : (faellig[art] ?? [])),
      attachActiveCall: async (id) => ({ id, status: "active" }),
      anrufHierBewacht: (id) => !beendet.includes(id),
      setzeUebergabeFrist: async () => {},
    },
    beende: async ({ id }) => beendet.push(id),
    abfrage: { pollen: async () => {} },
    uebergabe: { umleiten: async (id) => umgeleitet.push(id) },
    nachholen: async () => ereignisse.emit("letzterSchritt"),
    limitJeMandant: 5,
    leaseMs: 9000,
    taktMs: 1000,
    uhr: {
      setzeTakt: (aufgabe) => {
        ausloesen = aufgabe;
        return { unref: () => {} };
      },
      loescheTakt: () => {},
    },
  });
  async function takt(signal) {
    const letzterSchritt = once(ereignisse, "letzterSchritt", { signal });
    ausloesen();
    await letzterSchritt;
    await new Promise((weiter) => setImmediate(weiter));
  }
  return { faellig, beendet, umgeleitet, takt };
}

for (const { lage, abfrageLesen } of [
  { lage: "hängt", abfrageLesen: () => new Promise(() => {}) },
  { lage: "scheitert", abfrageLesen: () => Promise.reject(new Error("Datenbank antwortet nicht")) },
  {
    lage: "bricht unerwartet ab",
    abfrageLesen: () => ({
      map: () => {
        throw new Error("kaputt");
      },
    }),
  },
])
  test(`Die Abfrage der Gespräche ${lage}: im nächsten Takt endet ein Anruf an seiner Höchstdauer, und eine überfällige Übergabe wird umgeleitet`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    const { faellig, beendet, umgeleitet, takt } = aufbau(abfrageLesen);
    await takt(t.signal);
    faellig.hoechstdauer = [{ callId: ABGELAUFEN, tenantId: KUNDE, versuche: 1 }];
    faellig.uebergabe = [{ callId: OHNE_UEBERGABE, tenantId: KUNDE, versuche: 1 }];
    await takt(t.signal);
    assert.deepEqual({ beendet, umgeleitet }, { beendet: [ABGELAUFEN], umgeleitet: [OHNE_UEBERGABE] });
  });
