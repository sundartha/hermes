import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFristenLauf } from "../../src/anrufe/eingang.ts";

const ANRUF = "call_abfrage";

function abfrageLauf(pollen) {
  const store = {
    faelligeFristen: async () => [{ callId: ANRUF, tenantId: "tenant_abfrage", faelligAt: "x", versuche: 1 }],
    attachActiveCall: async () => null,
    leseCallUngebunden: async () => null,
  };
  return makeFristenLauf({ store, beende: async () => {}, limitJeMandant: 5, leaseMs: 15000, abfrage: { pollen } });
}

test("Abfrage-Lauf: ein Anruf mit faelliger Abfrage wird abgefragt", async () => {
  const abgefragt = [];
  const lauf = abfrageLauf(async (callId) => abgefragt.push(callId));
  assert.deepEqual(await lauf.abfrageTakt(), { beendet: 0, offen: 0, gelesen: true });
  assert.deepEqual(abgefragt, [ANRUF]);
});

test("Abfrage-Lauf: scheitert der Start der Abfrage, bleibt sie offen, und der naechste Takt fragt wieder ab", async () => {
  const versucht = [];
  const lauf = abfrageLauf(async (callId) => {
    versucht.push(callId);
    throw new Error("pollen verweigert");
  });
  assert.deepEqual(await lauf.abfrageTakt(), { beendet: 0, offen: 1, gelesen: true });
  assert.deepEqual(await lauf.abfrageTakt(), { beendet: 0, offen: 1, gelesen: true });
  assert.deepEqual(versucht, [ANRUF, ANRUF]);
});
