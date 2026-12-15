import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { HTTP_OK, baueHarness, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const ALTER_S = 5;
const GESPRAECH_MIT_DAUER = {
  conversation_id: "conv_6866_zeile",
  status: "done",
  transcript: [{ role: "agent", message: "Hallo" }],
  analysis: {},
  metadata: { call_duration_secs: 3, error: null },
};

test("6866: liefert das Ende keine Anrufzeile mehr, steht der fehlende Buchungsanker im Betriebsprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
  const { el, store } = baueHarness(state);
  store.leitungsplaetze = { freigeben: () => {} };
  const fehlerLog = [];
  const protokoll = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    fehlerLog.push(teile.join(" "));
    protokoll.emit("aenderung", "log");
  });
  const beenden = store.endCallRecord;
  store.endCallRecord = (...args) => {
    state.calls.splice(state.calls.indexOf(call), 1);
    return beenden(...args);
  };

  await withFetch(
    async () => ({ ok: true, status: HTTP_OK, json: async () => GESPRAECH_MIT_DAUER }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [protokoll] }, () => fehlerLog.some((zeile) => zeile.includes("Buchungsanker ohne Anbieter-Dauer")));
    },
  );

  assert.ok(fehlerLog.some((zeile) => zeile.includes(`Buchungsanker ohne Anbieter-Dauer (call=${call.id})`)));
});
