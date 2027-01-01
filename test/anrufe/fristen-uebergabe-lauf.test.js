import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFristenLauf } from "../../src/anrufe/eingang.ts";

const TAKT_MS = 15000;
const LIMIT = 5;
const ANRUF = "call_uebergabe";
const MANDANT = "tenant_uebergabe";
const FAELLIGE_FRIST = Object.freeze({ callId: ANRUF, tenantId: MANDANT, faelligAt: "x", versuche: 1 });
const GELEERT = { callId: ANRUF, tenantId: MANDANT, faelligAt: null };

function makeBetrieb() {
  const betrieb = { umgeleitet: [], geleert: [], umleitenScheitert: false, leerenScheitert: false };
  const store = {
    faelligeFristen: async ({ art }) => (art === "uebergabe" && betrieb.geleert.length === 0 ? [FAELLIGE_FRIST] : []),
    attachActiveCall: async () => null,
    leseCallUngebunden: async () => null,
    setzeUebergabeFrist: async (frist) => {
      if (betrieb.leerenScheitert) throw new Error("schreiben verweigert");
      betrieb.geleert.push(frist);
    },
  };
  const uebergabe = {
    umleiten: async (callId) => {
      if (betrieb.umleitenScheitert) throw new Error("umleiten verweigert");
      betrieb.umgeleitet.push(callId);
    },
  };
  return { betrieb, lauf: makeFristenLauf({ store, beende: async () => {}, limitJeMandant: LIMIT, leaseMs: TAKT_MS, uebergabe }) };
}

test("Uebergabe-Lauf: eine faellige Uebergabe leitet den Anruf um und leert die Frist", async () => {
  const { betrieb, lauf } = makeBetrieb();
  await lauf.uebergabeTakt();
  assert.deepEqual(betrieb.umgeleitet, [ANRUF]);
  assert.deepEqual(betrieb.geleert, [GELEERT]);
});

test("Uebergabe-Lauf: scheitert das Umleiten, bleibt die Frist stehen, und der naechste Takt leitet um", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  betrieb.umleitenScheitert = true;
  await lauf.uebergabeTakt();
  assert.deepEqual(betrieb.geleert, []);

  betrieb.umleitenScheitert = false;
  await lauf.uebergabeTakt();
  assert.deepEqual(betrieb.umgeleitet, [ANRUF]);
  assert.deepEqual(betrieb.geleert, [GELEERT]);
});

test("Uebergabe-Lauf: scheitert nur das Leeren der Frist, bricht der Takt nicht ab, und der naechste leert sie", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  betrieb.leerenScheitert = true;
  await lauf.uebergabeTakt();
  assert.deepEqual(betrieb.umgeleitet, [ANRUF]);

  betrieb.leerenScheitert = false;
  await lauf.uebergabeTakt();
  assert.deepEqual(betrieb.geleert, [GELEERT]);
});
