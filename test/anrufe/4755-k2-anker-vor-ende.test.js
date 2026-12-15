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

test("4755 K2: ein beendeter Anruf ohne Annahme traegt im Moment des Endes keinen Buchungsanker mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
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
    assert.equal(stand.answeredAt, null, "beim Ende steht der alte Anker noch: kurz failed/no-answer mit Annahmezeit sichtbar");
  }
  assert.equal(call.answeredAt, null);
});

test("4755 K2: ein beendeter Anruf mit Gespraech schreibt den Buchungsanker genau einmal und erst nach dem Ende", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
  const freigegeben = [];
  const freigaben = new EventEmitter();
  const { el, store } = baueHarness(state);
  store.leitungsplaetze = {
    freigeben: (id) => {
      freigegeben.push(id);
      freigaben.emit("aenderung", "freigabe");
    },
  };
  const schritte = [];
  const nachziehen = store.trueUpAnsweredAt;
  store.trueUpAnsweredAt = (...args) => {
    schritte.push(`anker:${call.status}`);
    return nachziehen(...args);
  };
  const beenden = store.endCallRecord;
  store.endCallRecord = (...args) => {
    schritte.push("ende");
    return beenden(...args);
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

  assert.equal(schritte.filter((schritt) => schritt.startsWith("anker:")).length, 1);
  assert.ok(schritte.indexOf("ende") < schritte.findIndex((schritt) => schritt.startsWith("anker:")));
});
