import { test } from "node:test";
import assert from "node:assert/strict";

import { waitUntil, withFetch } from "../helpers.js";
import { HTTP_OK, baueHarness, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ALTER_S = 5;
const GESPRAECH_OHNE_ANNAHME = {
  conversation_id: "conv_4755_k2",
  status: "done",
  transcript: [],
  analysis: {},
  metadata: { call_duration_secs: 0, error: null },
};

// 4755 K2: Der Test in 4755-nicht-erreicht-frist.test.js liest den Speicher von aussen und trifft den
// Zwischenstand nur unter Last. Dieser Test beobachtet den Moment des Endes selbst: sobald der Anruf
// nicht mehr aktiv ist, darf der Buchungsanker eines nie angenommenen Anrufs nicht mehr gesetzt sein.
test("4755 K2: ein beendeter Anruf ohne Annahme traegt im Moment des Endes keinen Buchungsanker mehr", async () => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
  const freigegeben = [];
  const { el, store } = baueHarness(state);
  store.leitungsplaetze = { freigeben: (id) => freigegeben.push(id) };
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
      await waitUntil(() => freigegeben.length > 0);
    },
  );

  assert.ok(ankerBeimEnde.length > 0, "das Ende wurde geschrieben");
  for (const stand of ankerBeimEnde) {
    assert.notEqual(stand.status, "active");
    assert.equal(stand.answeredAt, null, "beim Ende steht der alte Anker noch: kurz failed/no-answer mit Annahmezeit sichtbar");
  }
  assert.equal(call.answeredAt, null);
});
