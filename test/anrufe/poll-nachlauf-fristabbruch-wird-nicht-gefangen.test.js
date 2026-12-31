import { test } from "node:test";
import assert from "node:assert/strict";

import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { baueHarness, leererZustand, makeAnbieter, mitAnbieter, okAntwort, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const LAUFZEIT_S = 60;
const ABGEHOBEN_VOR_S = 30;
const EINE_ANGEFANGENE_MINUTE = 1;
const GESPRAECH = {
  conversation_id: "conv_poll_fristabbruch_5113",
  status: "done",
  transcript: [{ role: "agent", message: "Goodbye." }],
  analysis: {
    call_successful: "success",
    transcript_summary: "Done.",
    data_collection_results: { next_steps: { data_collection_id: "next_steps", value: "Bring the vehicle registration to the appointment on March 3." } },
  },
  metadata: { call_duration_secs: LAUFZEIT_S, termination_reason: "Client disconnected: 1000", error: null },
};

async function frageErgebnisAb({ state, einLauf, call }) {
  await mitAnbieter({ state, anbieter: makeAnbieter(async () => okAntwort(GESPRAECH)) }, async () => {
    await einLauf(call.id);
    await offeneArbeitAbwarten();
  });
}

test("Laeuft beim Sichern des Gespraechs die Zugriffsfrist ab, bleibt der Anruf offen und ungebucht, und die naechste Abfrage beendet und bucht ihn einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ABGEHOBEN_VOR_S, mitGespraech: true });
  const { einLauf, store, gebucht } = baueHarness(state);
  const { recordProviderCollectedFields } = store;
  store.recordProviderCollectedFields = () => {
    throw Object.assign(new Error("webhook_zustellung: Zugriffsfrist abgelaufen"), { frist: true });
  };

  await frageErgebnisAb({ state, einLauf, call });
  assert.deepEqual({ status: call.status, gebucht: [...gebucht] }, { status: "active", gebucht: [] });

  store.recordProviderCollectedFields = recordProviderCollectedFields;
  await frageErgebnisAb({ state, einLauf, call });
  assert.deepEqual({ status: call.status, gebucht }, { status: "completed", gebucht: [EINE_ANGEFANGENE_MINUTE] });
});

for (const [name, ablehnen] of [["null", () => Promise.reject(null)], ["undefined", () => Promise.reject(undefined)]]) {
  test(`Scheitert das Sichern des Gespraechs mit ${name}, endet der Anruf trotzdem und wird einmal gebucht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    const state = leererZustand();
    const call = seedAusgehenderElCall(state, { answeredVorS: ABGEHOBEN_VOR_S, mitGespraech: true });
    const { einLauf, store, gebucht } = baueHarness(state);
    store.recordProviderCollectedFields = ablehnen;

    await frageErgebnisAb({ state, einLauf, call });

    assert.deepEqual({ status: call.status, gebucht }, { status: "completed", gebucht: [EINE_ANGEFANGENE_MINUTE] });
  });
}
