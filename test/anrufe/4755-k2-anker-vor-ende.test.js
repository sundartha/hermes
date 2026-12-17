import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";

import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { HTTP_OK, baueHarness, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const ALTER_S = 5;
const GESPRAECH_OHNE_ANNAHME = {
  conversation_id: "conv_4755_k2",
  status: "done",
  transcript: [],
  analysis: {},
  metadata: { call_duration_secs: 0, error: null },
};

test("4755 K2: meldet ElevenLabs Dauer 0, behaelt der beendete Anruf den Zeitpunkt aus call.answered, beim Ende und danach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
  const abgehobenUm = call.answeredAt;
  const freigegeben = [];
  const freigaben = new EventEmitter();
  const { el, store } = baueHarness(state);
  store.leitungsplaetze = {
    freigeben: (id) => {
      freigegeben.push(id);
      freigaben.emit("aenderung", "freigabe");
    },
  };
  const ankerBeimEnde = [];
  for (const schreiber of ["endCallRecord", "setCallEndedAt"]) {
    const original = store[schreiber];
    store[schreiber] = (...args) => {
      const ergebnis = original(...args);
      ankerBeimEnde.push({ status: call.status, answeredAt: call.answeredAt });
      return ergebnis;
    };
  }

  await withFetch(
    async () => ({ ok: true, status: HTTP_OK, json: async () => GESPRAECH_OHNE_ANNAHME }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [freigaben] }, () => freigegeben.length > 0);
    },
  );

  assert.ok(ankerBeimEnde.length > 0, "das Ende wurde geschrieben");
  for (const stand of ankerBeimEnde) {
    assert.notEqual(stand.status, "active");
    assert.equal(stand.answeredAt, abgehobenUm, "beim Ende gilt der Zeitpunkt aus call.answered, die Dauer von ElevenLabs aendert ihn nicht");
  }
  assert.equal(call.answeredAt, abgehobenUm, "nach dem Ende gilt weiter der Zeitpunkt aus call.answered");
});

test("4755 K2: meldet ElevenLabs fuer ein Gespraech 3 s Dauer, bleibt answeredAt der Zeitpunkt aus call.answered", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
  const abgehobenUm = call.answeredAt;
  const freigegeben = [];
  const freigaben = new EventEmitter();
  const { el, store } = baueHarness(state);
  store.leitungsplaetze = {
    freigeben: (id) => {
      freigegeben.push(id);
      freigaben.emit("aenderung", "freigabe");
    },
  };

  await withFetch(
    async () => ({
      ok: true,
      status: HTTP_OK,
      json: async () => ({ ...GESPRAECH_OHNE_ANNAHME, transcript: [{ role: "agent", message: "Hallo" }], metadata: { call_duration_secs: 3, error: null } }),
    }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [freigaben] }, () => freigegeben.length > 0);
    },
  );

  assert.notEqual(call.status, "active", "Vorbedingung: der Anruf ist beendet");
  assert.equal(call.answeredAt, abgehobenUm, "die Dauer von ElevenLabs zieht answeredAt nicht nach, es bleibt der Zeitpunkt aus call.answered");
});
