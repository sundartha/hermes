import assert from "node:assert/strict";
import { test } from "node:test";

import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { makePgTestStore } from "../pg-helpers.js";

test("Lässt sich die Benachrichtigung zu einem gescheiterten Anruf nicht speichern, wird der Anruf trotzdem abgerechnet und der Kapazitätsengpass gemeldet", async (t) => {
  t.mock.method(console, "error", () => {});
  const { store, db } = await makePgTestStore();
  const engpaesse = [];
  const { finishCall } = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {}, server: { publicUrl: "https://example.test" } },
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: (engpass) => engpaesse.push(engpass) },
  });
  const { id } = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(id);
  await store.beendeAnrufEinmal(id, "failed", "at-capacity:leitungen-voll");
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "notification", bei: "INSERT" });

  await finishCall(await store.leseCall(id));

  await stoerung.beheben();
  assert.deepEqual(engpaesse, [{ detail: "leitungen-voll" }]);
  assert.ok((await store.leseCall(id)).billedAt, "der Anruf ist abgerechnet");
  assert.deepEqual((await db.query("SELECT id FROM notification WHERE call_id = $1", [id])).rows, []);
});
