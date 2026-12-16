import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:00.000Z";
const BEENDET = "2026-01-01T10:05:00.000Z";
const ANRUFER = "+4915112345678";
const ANGERUFENER = "+4915199999999";

async function abschlussOhneSchalter() {
  const { store } = await makePgTestStore();
  const sprachminutenEreignisse = [];
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} },
    metering: {
      recordVoiceMinuteMeter: (call) => sprachminutenEreignisse.push(call.id),
      reconcileVoiceBudget: async () => {},
    },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  return { store, abschluss, sprachminutenEreignisse };
}

async function beendeterAnruf(store) {
  const call = store.createCall({ direction: "outbound", from: ANRUFER, to: ANGERUFENER, tenantId: BOOTSTRAP_TENANT_ID });
  call.answeredAt = ANGENOMMEN;
  await store.setCallEndedAt(call.id, "completed", BEENDET);
  return call;
}

test("beendeter Anruf mit PAYMENT_ENABLED=false: das Sprachminuten-Ereignis wird genau einmal geschrieben", async (t) => {
  t.mock.method(console, "log", () => {});
  const { store, abschluss, sprachminutenEreignisse } = await abschlussOhneSchalter();
  const call = await beendeterAnruf(store);

  await abschluss.finishCall(await store.leseCall(call.id));

  assert.deepEqual(
    sprachminutenEreignisse,
    [call.id],
    "ein beendeter Anruf schreibt sein Sprachminuten-Ereignis in den Ledger, auch wenn PAYMENT_ENABLED=false in der Konfiguration steht",
  );
  assert.ok((await store.leseCall(call.id)).billedAt, "der Anruf ist danach abgerechnet");
});
