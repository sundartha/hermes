import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const BEENDET = "2026-01-01T10:00:37.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];

async function baue() {
  const { store } = await makePgTestStore();
  const gemeldeteMinuten = [];
  const kostenBuchungen = [];
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: true }, privacy: {} },
    metering: {
      recordVoiceMinuteMeter: (call) => gemeldeteMinuten.push(call.id),
      reconcileVoiceBudget: async (call) => kostenBuchungen.push(call.id),
    },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  return { store, abschluss, call, gemeldeteMinuten, kostenBuchungen };
}

test("abgehobener Anruf, der noch als laufend gilt, aber schon eine Endzeit trägt: finishCall rechnet ihn nicht ab", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  const { store, abschluss, call, gemeldeteMinuten, kostenBuchungen } = await baue();
  Object.assign(call, { language: "de", status: "active", answeredAt: ANGENOMMEN, endedAt: BEENDET, transcript: GESPRAECH });
  await assert.rejects(
    abschluss.finishCall(call),
    { message: "Ende nicht gespeichert" },
    "ein noch laufender Anruf gilt trotz Endzeit nicht als beendet, finishCall lehnt mit „Ende nicht gespeichert“ ab",
  );
  assert.equal((await store.leseCall(call.id)).billedAt ?? null, null, "der Anruf trägt danach kein billedAt");
  assert.deepEqual(gemeldeteMinuten, [], "kein Ereignis voice_minute");
  assert.deepEqual(kostenBuchungen, [], "keine Kostenbuchung");
});
