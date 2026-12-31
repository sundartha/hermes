import { test } from "node:test";
import assert from "node:assert/strict";

import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { warteBis } from "../pg-helpers.js";
import { baueElMitStore, baueHarness, leererZustand, makeAnbieter, mitAnbieter, okAntwort, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const LAUFZEIT_S = 60;
const ZEITGRENZE_MS = 120_000;

for (const { art, geworfen } of [
  { art: "mit Fehlerobjekt", geworfen: new Error("Datenbank antwortet nicht") },
  { art: "ohne Fehlerobjekt", geworfen: null },
])
  test(`Ist der Anruf nicht lesbar, wenn ElevenLabs das Ergebnis liefert (${art}), läuft Hermes weiter, und der nächste Abruf beendet den Anruf`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    const unbehandelt = [];
    const merkeUnbehandelt = (grund) => unbehandelt.push(String(grund));
    process.on("unhandledRejection", merkeUnbehandelt);
    t.after(() => process.off("unhandledRejection", merkeUnbehandelt));

    const state = leererZustand();
    const call = seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
    const { store } = baueHarness(state);
    const el = baueElMitStore(store);
    const { leseCall } = store;
    const { promise: antwort, resolve: antworten } = Promise.withResolvers();
    const anbieter = makeAnbieter(() => antwort);
    let gescheitert = 0;

    await mitAnbieter({ state, anbieter }, async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.offen === 1);
      store.leseCall = () => {
        gescheitert += 1;
        return Promise.reject(geworfen);
      };
      antworten(okAntwort(CONVERSATION_DONE_WITH_ANALYSIS));
      await offeneArbeitAbwarten();
      await new Promise((weiter) => setImmediate(weiter));
      assert.ok(gescheitert >= 1, "Vorbedingung: das Lesen des Anrufs ist gescheitert");
      assert.deepEqual(unbehandelt, []);
      assert.equal(call.status, "active");

      store.leseCall = leseCall;
      await el.abfrageDurchLauf(call.id);
      await offeneArbeitAbwarten();
      assert.equal(call.status, "completed");
    });
  });
