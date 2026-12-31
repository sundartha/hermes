import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ZIEL = "+4915112345678";
const MELDUNGEN_SQL = "SELECT title, body FROM notification WHERE call_id = $1";

const abschluss = (store) =>
  makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} },
    metering: { recordVoiceMinuteMeter: async () => {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    planSummarySms: () => ({ send: false, reason: null }),
    audit: () => {},
  });

async function abgebrochenerAnruf(store, language) {
  const { id } = store.createCall({ direction: "outbound", from: "+15005550006", to: ZIEL, goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx", language });
  await store.persistCall(id);
  await store.endCallRecord(id, "cancelled");
  return store.leseCall(id);
}

const ABBRUCH_JE_SPRACHE = [
  { sprache: "de", titel: "Anruf abgebrochen", text: "+4915112345678 (Status: cancelled)" },
  { sprache: "fr", titel: "Appel annulé", text: "+4915112345678 (statut : cancelled)" },
  { sprache: "en", titel: "Call cancelled", text: "+4915112345678 (status: cancelled)" },
];

test("P11-P1: Wird ein Anruf abgebrochen, bekommt der Kunde genau eine Meldung in der Sprache des Anrufs", async (t) => {
  const { store, db } = await makePgTestStore();
  for (const { sprache, titel, text } of ABBRUCH_JE_SPRACHE)
    await t.test(sprache, async () => {
      const call = await abgebrochenerAnruf(store, sprache);
      await abschluss(store).finishCall(call);
      const { rows } = await db.query(MELDUNGEN_SQL, [call.id]);
      assert.deepEqual(rows, [{ title: titel, body: text }]);
    });
});

test("P11-P3 DE-Gegenprobe byte-genau: cancelledTitle/subjectOutbound/summaryTitle", () => {
  const t = LOCALES.de.postCall;
  assert.equal(t.cancelledTitle, "Anruf abgebrochen");
  assert.equal(t.subjectOutbound("+491511234"), "Anruf bei +491511234");
  assert.equal(t.summaryTitle, "Neue Call Summary");
});

test("P11-P3 FR-Betreffzeilen byte-genau: subjectOutbound/subjectInbound", () => {
  const t = LOCALES.fr.postCall;
  assert.equal(t.subjectOutbound("+33123456789"), "Appel vers +33123456789");
  assert.equal(t.subjectInbound("+33123456789"), "Appel de +33123456789");
});

test("P11-P3 EN/DE-Betreffzeilen byte-genau", () => {
  assert.equal(LOCALES.en.postCall.subjectOutbound("+441234567890"), "Call to +441234567890");
  assert.equal(LOCALES.en.postCall.subjectInbound("+441234567890"), "Call from +441234567890");
  assert.equal(LOCALES.de.postCall.subjectInbound("+491511234"), "Anruf von +491511234");
});
