import assert from "node:assert/strict";
import { test } from "node:test";

import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makePgTestStore } from "../pg-helpers.js";

const NUMMER = "+4915112345678";
const DEADLOCK_DETAIL = `Process 11 waits for ShareLock on transaction 501; blocked by process 22. Process 22: UPDATE call SET status = 'cancelled' WHERE to = '${NUMMER}'`;

async function protokollBeimScheitern(fehler) {
  const { store: pgStore } = await makePgTestStore();
  const store = {
    ...pgStore,
    addNotification: async () => {
      throw fehler;
    },
  };
  const callFinish = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {}, server: { publicUrl: "https://example.test" } },
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => ({ summary: "Termin steht", actionItems: [] }),
    audit: () => {},
    mailer: { sendMail: async () => {} },
    accountsRef: { current: { accountByTenant: async () => ({ email: "kunde@example.test" }) } },
    metrics: { logCallCapacity: () => {} },
  });
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: NUMMER, tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(call, { language: "de", status: "cancelled", transcript: [], failureReason: "at-capacity:leitungen-voll" });
  const ausgaben = [];
  const original = console.error;
  console.error = (...args) => ausgaben.push(args.join(" "));
  try {
    await callFinish.finishCall(call);
  } finally {
    console.error = original;
  }
  return ausgaben.join("\n");
}

test("Lehnt die Datenbank die Meldung an den Kunden mit einem Fehlertext ab, der die Rufnummer enthält, steht der Fehler ohne die Nummer im Protokoll", async () => {
  const protokoll = await protokollBeimScheitern(Object.assign(new Error("deadlock detected"), { code: "40P01", detail: DEADLOCK_DETAIL }));
  assert.match(protokoll, /blocked by process 22/, "Vorbedingung: der Fehlertext der Datenbank steht im Protokoll");
  assert.ok(!protokoll.includes("15112345678"), protokoll);
});
