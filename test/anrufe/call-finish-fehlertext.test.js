import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const BEENDET = "2026-01-01T10:00:37.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];

async function baue({ speicher, metering }) {
  const { store: pgStore } = await makePgTestStore();
  const store = { ...pgStore, ...speicher };
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false }, privacy: {} },
    metering,
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(call, { language: "de", status: "completed", endedAt: BEENDET, transcript: GESPRAECH });
  return { abschluss, call };
}

test("Scheitert die Abrechnung, erfaehrt der Aufrufer den Fehler, und der Anruf wird trotzdem abgeschlossen", async () => {
  const abgeschlossen = [];
  const speicher = { purgeTranscript: async (id) => abgeschlossen.push(id) };
  const metering = {
    recordVoiceMinuteMeter: async () => {
      throw new Error("Abrechnung kaputt");
    },
    reconcileVoiceBudget: async () => {},
  };
  const { abschluss, call } = await baue({ speicher, metering });
  await assert.rejects(abschluss.finishCall(call), { message: "Abrechnung kaputt" });
  assert.deepEqual(abgeschlossen, [call.id]);
});
