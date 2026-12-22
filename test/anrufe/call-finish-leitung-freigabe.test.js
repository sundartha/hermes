import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

async function freigegeben(grund) {
  const { store } = await makePgTestStore();
  const frei = [];
  const callFinish = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} },
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
    leitungsplaetze: { freigeben: (id) => frei.push(id) },
  });
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(call, {
    language: "de",
    status: "failed",
    failureReason: grund,
    costProfile: KOSTENPROFIL.TELNYX_BUDGET,
    callControlId: "cc_1",
    transcript: [],
  });
  await callFinish.finishCall(call);
  return { frei, id: call.id };
}

const FAELLE = [
  ["failed", true],
  ["busy", true],
  ["no-answer", true],
  ["rejected", false],
];

for (const [grund, gibtFrei] of FAELLE) {
  test(`call-finish gibt den Leitungsplatz eines Telnyx-Anrufs mit Grund ${grund} ${gibtFrei ? "frei" : "nicht frei"}`, async () => {
    const { frei, id } = await freigegeben(grund);
    assert.deepEqual(frei, gibtFrei ? [id] : []);
  });
}
