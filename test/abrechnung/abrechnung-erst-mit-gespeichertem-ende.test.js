import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { makeMetering } from "../../src/billing/eingang.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const BEENDET = "2026-01-01T10:00:37.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];

async function baue() {
  const { store, db } = await makePgTestStore();
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: true }, privacy: {} },
    metering: makeMetering({ store }),
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return { store, db, abschluss, call };
}

test("Ist das Ende eines abgehobenen Anrufs nicht gespeichert, wird er nicht abgerechnet, auch wenn er schon eine Endzeit trägt", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  const { store, db, abschluss, call } = await baue();
  Object.assign(call, { language: "de", status: "active", answeredAt: ANGENOMMEN, endedAt: BEENDET, transcript: GESPRAECH });

  await assert.rejects(abschluss.finishCall(call), "der Abschluss meldet den Fehler, damit die Abrechnung nachgeholt wird");

  assert.equal((await store.leseCall(call.id)).billedAt ?? null, null, "der Anruf trägt danach kein billedAt");
  const { rows } = await db.query("SELECT kind FROM usage_event WHERE call_id = $1", [call.id]);
  assert.deepEqual(rows, [], "dem Kunden ist keine Minute gebucht");
});
