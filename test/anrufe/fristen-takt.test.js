import { test } from "node:test";
import assert from "node:assert/strict";
import { starteFristenTakt } from "../../src/anrufe/eingang.ts";
import { loescheTakt, offeneArbeitAbwarten, stelleTakt } from "../../src/utils/eingang.ts";

const TAKT_MS = 15000;
const ANRUF = "call_fristentakt";

function starteTakt(t, { lesen = async () => {} } = {}) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const beendet = [];
  const store = {
    faelligeFristen: async ({ art }) => {
      if (art !== "hoechstdauer") return [];
      await lesen();
      return [{ callId: ANRUF, tenantId: "tenant_fristentakt", faelligAt: "x", versuche: 1 }];
    },
    leseCallUngebunden: async () => null,
    attachActiveCall: async (id) => ({ id, status: "active" }),
  };
  starteFristenTakt({ store, beende: async ({ id }) => beendet.push(id), limitJeMandant: 7, leaseMs: 9000, taktMs: TAKT_MS, uhr: { setzeTakt: stelleTakt, loescheTakt } });
  return {
    beendet,
    vergeht: (ms) => t.mock.timers.tick(ms),
    async vergehtUndWirdFertig(ms) {
      t.mock.timers.tick(ms);
      await offeneArbeitAbwarten();
    },
  };
}

test("Fristentakt: bei 15 Sekunden Abstand beendet Hermes einen faelligen Anruf nicht nach 14,999, sondern nach 15 Sekunden, und nach weiteren 15 Sekunden laeuft der naechste Takt", async (t) => {
  const { beendet, vergehtUndWirdFertig } = starteTakt(t);
  await vergehtUndWirdFertig(14_999);
  assert.deepEqual(beendet, []);
  await vergehtUndWirdFertig(1);
  assert.deepEqual(beendet, [ANRUF]);
  await vergehtUndWirdFertig(15_000);
  assert.deepEqual(beendet, [ANRUF, ANRUF]);
});

test("Fristentakt: ein Takt, der noch laeuft, wird nicht ein zweites Mal gestartet", async (t) => {
  const haelt = Promise.withResolvers();
  let begonnen = 0;
  const lesen = () => {
    begonnen += 1;
    return haelt.promise;
  };
  const { beendet, vergeht, vergehtUndWirdFertig } = starteTakt(t, { lesen });
  vergeht(TAKT_MS);
  vergeht(TAKT_MS);
  haelt.resolve();
  await offeneArbeitAbwarten();
  assert.equal(begonnen, 1);
  assert.deepEqual(beendet, [ANRUF]);
  await vergehtUndWirdFertig(TAKT_MS);
  assert.deepEqual(beendet, [ANRUF, ANRUF]);
});

test("Fristentakt: sind die Fristen in einem Takt nicht lesbar, beendet der naechste Takt den faelligen Anruf", async (t) => {
  t.mock.method(console, "error", () => {});
  let datenbankWeg = true;
  const lesen = async () => {
    if (datenbankWeg) throw new Error("db nicht erreichbar");
  };
  const { beendet, vergehtUndWirdFertig } = starteTakt(t, { lesen });
  await vergehtUndWirdFertig(TAKT_MS);
  assert.deepEqual(beendet, []);
  datenbankWeg = false;
  await vergehtUndWirdFertig(TAKT_MS);
  assert.deepEqual(beendet, [ANRUF]);
});
