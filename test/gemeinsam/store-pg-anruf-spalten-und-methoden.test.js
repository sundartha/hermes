import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgStore, makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const EINDEUTIGE_ANRUFWERTE = {
  tenantId: BOOTSTRAP_TENANT_ID, twilioSid: "sid-eindeutig-01", provider: "provider-eindeutig-02",
  direction: "inbound", from: "+4915100000003", to: "+4915100000004", goal: "ziel-eindeutig-05",
  openingLine: "eroeffnung-eindeutig-06", openingLineSha256: "sha-eindeutig-07",
  briefing: "briefing-eindeutig-08", constraints: "grenzen-eindeutig-09",
  context: { schluessel: "kontext-eindeutig-10" }, mandate: { schluessel: "mandat-eindeutig-11" },
  callerName: "anrufer-eindeutig-12", language: "fr", languageExplicit: true, maxDurationS: 1301,
  requestedBy: "auftraggeber-eindeutig-14", status: "failed", startedAt: "2026-03-01T08:15:16.000Z",
  answeredAt: "2026-03-01T08:15:27.000Z", answeredUnclearReason: "unklar-eindeutig-17",
  appointmentDate: "2026-04-18", appointmentTime: "16:45", amount: "betrag-eindeutig-20",
  currency: "waehrung-eindeutig-21", calleeConfirmedTimezone: "Europe/Lisbon",
  calleeConfirmedTimezoneOrigin: "herkunft-eindeutig-23",
  calleeConfirmedTimezoneAt: "2026-03-01T08:15:38.000Z", endedAt: "2026-03-01T08:19:49.000Z",
  summary: "zusammenfassung-eindeutig-26",
  failureReason: "grund-eindeutig-30", billedAt: "2026-03-01T08:20:03.000Z",
  callControlId: "steuerung-eindeutig-32", assistantId: "assistent-eindeutig-33",
  calleeIsOwner: true, callerIsOwner: false, inboxEntryAt: "2026-03-01T08:20:04.000Z",
  inboxSeenAt: "2026-03-01T08:20:05.000Z", actualCostMicroCents: 4102,
  costTruedAt: "2026-03-01T08:20:06.000Z", costTruedSource: "quelle-eindeutig-43", costTruingAttempts: 4403,
  telnyxConversationId: "telnyx-eindeutig-45", elevenlabsConversationId: "elevenlabs-eindeutig-46",
  sipCallId: "sip-eindeutig-47", costProfile: "profil-eindeutig-48", callerTurns: 4904,
  result: { reached: "mailbox", counterpartyAnswer: null, nextSteps: [{ who: "customer", what: "ergebnis-eindeutig-50", until: null }] }, consults: [{ schluessel: "rueckfrage-eindeutig-51" }],
  lookupLog: [{ schluessel: "recherche-eindeutig-52" }],
  webhookAnchors: [{ schluessel: "anker-eindeutig-53" }], fromActualE164: "+4915100000054",
  fromSource: "absender-quelle-eindeutig-55",
  elDetectorCounts: { schluessel: 57 }, elBoundAt: "2026-03-01T08:20:07.000Z",
  elFallbackAt: "2026-03-01T08:20:08.000Z",
  bridgedAt: "2026-03-01T08:20:11.000Z", elCallControlId: "el-bein-eindeutig-60",
  instanz: "instanz-eindeutig-61",
  noSpeechStreak: 6201, consultPolledAtMs: 1760000000063,
  recipientName: "empfaenger-eindeutig-64", minutenfaktor: 65,
};

async function nachNeustartLesen(runner, callId) {
  const neuGestartet = makePgStore(runner);
  await neuGestartet.init();
  return neuGestartet.leseCall(callId);
}

const { store, runner } = await makePgTestStore();

test("Alle Angaben eines Anrufs kommen nach Speichern und Neustart mit genau ihrem Wert zurück", async () => {
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(angelegt, EINDEUTIGE_ANRUFWERTE);
  await store.persistCall(angelegt.id);
  const geladen = await nachNeustartLesen(runner, angelegt.id);

  assert.notEqual(geladen, angelegt, "nach dem Neustart entsteht ein neues Objekt aus der Zeile");
  for (const [feld, erwartet] of Object.entries(EINDEUTIGE_ANRUFWERTE)) {
    assert.deepStrictEqual(geladen[feld], erwartet, `Feld ${feld}`);
  }
});

test("Der beim Anlegen vergebene streamToken eines Anrufs gilt nach einem Neustart weiter", async () => {
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  const vergeben = angelegt.streamToken;
  assert.equal(typeof vergeben, "string");
  assert.notEqual(vergeben, "");
  await store.persistCall(angelegt.id);

  assert.strictEqual((await nachNeustartLesen(runner, angelegt.id)).streamToken, vergeben);
});

test("Der Begrüßungssatz eines Anrufs trägt vom Anlegen an seine SHA-256-Prüfsumme, auch nach einem Neustart", async () => {
  const openingLine = "Es geht um die Bremsenprüfung.";
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, openingLine });
  await store.persistCall(angelegt.id);
  const geladen = await nachNeustartLesen(runner, angelegt.id);
  assert.equal(geladen.openingLine, openingLine);
  assert.equal(geladen.openingLineSha256, "b4bf901f1c6cb07ea400ba17872ac5dcbca4303c20028c351df82b55da92c818");
});
