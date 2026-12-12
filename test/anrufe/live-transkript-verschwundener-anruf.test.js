import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { CONV_ID, baueHarness, isoVor, makeAnbieter, mitAnbieter, okAntwort } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;

const GESPRAECH = {
  conversation_id: CONV_ID,
  status: "in-progress",
  transcript: [{ role: "agent", message: "Guten Tag." }],
  analysis: null,
  metadata: { call_duration_secs: 3 },
};

test("live-transkript-verschwundener-anruf: verschwindet der Anruf während des Abrufs, bleibt der Takt ohne Fehler und schreibt nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anker = isoVor(3);
  const call = seedCall({ id: "call_verschwunden", answeredAt: anker, startedAt: anker, elevenlabsConversationId: CONV_ID });
  const state = seedState({ calls: [call] });
  const { el, store } = baueHarness(state);
  let verschwunden = false;
  let abfragenDanach = 0;
  const beobachtet = new EventEmitter();
  const abfrage = store.leseCall;
  store.leseCall = (id) => {
    if (verschwunden) {
      abfragenDanach++;
      beobachtet.emit("aenderung");
    }
    return abfrage(id);
  };
  const anbieter = makeAnbieter(async () => {
    state.calls = state.calls.filter((eintrag) => eintrag.id !== call.id);
    verschwunden = true;
    return okAntwort(GESPRAECH);
  });
  const abgelehnt = [];
  const merke = (grund) => {
    abgelehnt.push(grund);
    beobachtet.emit("aenderung");
  };
  process.on("unhandledRejection", merke);
  const haeltProzessWach = fs.watch(import.meta.dirname, { persistent: true });
  t.after(() => haeltProzessWach.close());
  try {
    await mitAnbieter({ state, anbieter }, async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [beobachtet] }, () => abgelehnt.length > 0 || abfragenDanach >= 2).finally(() => haeltProzessWach.close());
    });
  } finally {
    process.off("unhandledRejection", merke);
  }
  assert.deepEqual(abgelehnt, []);
  assert.equal(state.calls.length, 0);
});
