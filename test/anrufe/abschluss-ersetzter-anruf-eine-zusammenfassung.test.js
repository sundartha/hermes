import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];

test("Ersetzt die Datenbank den Anruf mit fertiger Zusammenfassung, fragt der Abschluss das Modell nicht noch einmal", async () => {
  const { store } = await makePgTestStore();
  let modellAufrufe = 0;
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false }, privacy: {} },
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => {
      modellAufrufe += 1;
      return { summary: "doppelt", actionItems: [] };
    },
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const alt = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(alt, { language: "de", status: "completed", transcript: GESPRAECH });
  const calls = store.load().calls;
  calls.splice(calls.indexOf(alt), 1, { ...alt, summary: "Fertig zusammengefasst" });
  await abschluss.finishCall(alt);
  assert.equal(modellAufrufe, 0);
});
