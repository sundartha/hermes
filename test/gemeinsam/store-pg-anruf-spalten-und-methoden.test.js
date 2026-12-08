import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const ANRUF_FELDER_OHNE_SPALTE = ["transcript", "actionItemIds"];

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
  summary: "zusammenfassung-eindeutig-26", objectiveAchieved: "unclear",
  failureReason: "grund-eindeutig-30", billedAt: "2026-03-01T08:20:03.000Z",
  callControlId: "steuerung-eindeutig-32", assistantId: "assistent-eindeutig-33", diagnostic: true,
  calleeIsOwner: true, callerIsOwner: false, inboxEntryAt: "2026-03-01T08:20:04.000Z",
  inboxSeenAt: "2026-03-01T08:20:05.000Z", estimatedCostCents: 3701, estimatedCostSpendMonthKey: "2026-03",
  estimatedCostPeriodKey: "periode-eindeutig-40", actualCostMicroCents: 4102,
  costTruedAt: "2026-03-01T08:20:06.000Z", costTruedSource: "quelle-eindeutig-43", costTruingAttempts: 4403,
  telnyxConversationId: "telnyx-eindeutig-45", elevenlabsConversationId: "elevenlabs-eindeutig-46",
  sipCallId: "sip-eindeutig-47", costProfile: "profil-eindeutig-48", callerTurns: 4904,
  result: { schluessel: "ergebnis-eindeutig-50" }, consults: [{ schluessel: "rueckfrage-eindeutig-51" }],
  lookupLog: [{ schluessel: "recherche-eindeutig-52" }],
  webhookAnchors: [{ schluessel: "anker-eindeutig-53" }], fromActualE164: "+4915100000054",
  fromSource: "absender-quelle-eindeutig-55",
  elDetectorCounts: { schluessel: 57 }, elBoundAt: "2026-03-01T08:20:07.000Z",
  elFallbackAt: "2026-03-01T08:20:08.000Z", elNachlaufStartedAt: "2026-03-01T08:20:09.000Z",
  bridgedAt: "2026-03-01T08:20:11.000Z", elCallControlId: "el-bein-eindeutig-60",
  instanz: "instanz-eindeutig-61",
  noSpeechStreak: 6201, lookups: 6302, consultPolledAtMs: 1760000000063,
};

async function ergebnisBestaetigtSchreiben(store, callId) {
  const werte = EINDEUTIGE_ANRUFWERTE;
  await store.recordProviderCallResult(callId, { summary: werte.summary, objectiveAchieved: werte.objectiveAchieved });
  await store.recordCallAssessment(callId, { objectiveAchieved: werte.objectiveAchieved, result: werte.result });
  await store.recordProviderCollectedFields(callId, {
    appointmentDate: werte.appointmentDate,
    appointmentTime: werte.appointmentTime,
    amount: werte.amount,
    currency: werte.currency,
  });
  await store.recordCalleeConfirmedTimezone(callId, {
    timezone: werte.calleeConfirmedTimezone,
    origin: werte.calleeConfirmedTimezoneOrigin,
    confirmedAt: werte.calleeConfirmedTimezoneAt,
  });
}

async function speichernUndNeuLaden() {
  const { store } = await makePgTestStore();
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  const imSpeicher = Object.assign(store.getCall(angelegt.id), EINDEUTIGE_ANRUFWERTE);
  await store.save();
  await store.drainFlushes();
  await ergebnisBestaetigtSchreiben(store, angelegt.id);
  await store.init();
  const geladen = await store.leseCall(angelegt.id);
  assert.notEqual(geladen, imSpeicher, "init baut ein neues Objekt aus den Zeilen auf");
  return geladen;
}

test("Anruf-Spalten: jedes von callRowValues geschriebene Feld kommt nach Speichern und Neuladen mit genau seinem Wert zurueck", async () => {
  const geladen = await speichernUndNeuLaden();

  for (const [feld, erwartet] of Object.entries(EINDEUTIGE_ANRUFWERTE)) {
    assert.deepStrictEqual(geladen[feld], erwartet, `Feld ${feld}`);
  }
});

test("Anruf-Spalten: die Pruefwerte sind ausser den Wahrheitswerten paarweise verschieden", () => {
  const werte = Object.values(EINDEUTIGE_ANRUFWERTE)
    .filter((wert) => typeof wert !== "boolean")
    .map((wert) => JSON.stringify(wert));

  assert.equal(new Set(werte).size, werte.length);
});

test("Anruf-Spalten: nach dem Neuladen gibt es keine Felder ausser den geprueften und denen, die bewusst aus eigenen Tabellen kommen", async () => {
  const geladen = await speichernUndNeuLaden();

  assert.deepStrictEqual(
    Object.keys(geladen).sort(),
    [...Object.keys(EINDEUTIGE_ANRUFWERTE), "id", "streamToken", ...ANRUF_FELDER_OHNE_SPALTE].sort(),
  );
});

const ERWARTETE_SPEICHER_METHODEN = [
  "ackConsult", "activeCallsFor",
  "activeCallsForSql",
  "addActionItem", "addCalendarEvent", "addLookupFacts",
  "addNewsletterRecipient", "addNotification", "addResearchFeeCostCents", "addTranscript",
  "addVoiceUsageCostCents", "advanceInCallConsult",
  "aktiveAnrufeAlle",
  "anderesAnrufMitKonversation",
  "anrufHierBewacht",
  "anrufeDesMandanten",
  "anrufpauseAktiv", "answerConsult",
  "applyCostCorrectionCents", "attachActiveCall",
  "ausfallSql",
  "billingHoldActive", "bindInboundElConversation",
  "bindSubToTenant", "bootstrapTenant", "budgetExceeded", "callActionItems", "callActionItemsGespiegelt", "callCostEvidence",
  "cancellationMailPending", "claimPlatformSpendWarning", "clearBillingHold", "clearNoSpeechStreak",
  "clearNumberElInboundTrunkBeleg", "clearSuspendedAt", "confirmNewsletterRecipientByToken",
  "confirmedNewsletterRecipients", "contractEndCleanupPending", "costCrossCheckZustand", "countCallLookup", "countCallerTurn",
  "countNoSpeechTurn", "countOutboundCallsSince",
  "counterpartyMemoryGelesen",
  "createCall",
  "dailyNewsletterConfirmMailCount", "deleteProfile", "drainFlushes", "emitConsult",
  "endCallRecord", "ensureTenant", "eraseTenantData", "ersatzNummerAnfordern", "expireOpenConsults", "exportTenantData", "exportTenantDataGelesen", "findConflict",
  "findTenantByCustomer", "findTenantByNumber", "findTenantBySubscription", "finishCallLookup", "getCalendar",
  "getCall", "init", "kycReached",
  "leseCall",
  "leseCallAusDatenbank",
  "leseCallUngebunden",
  "listProfiles", "liveBudgetExceeded", "load", "markAnswered", "markBilled",
  "markConsultAnswerDelivered", "markConsultAskDelivered", "markCostCrossCheckAttempted",
  "markInboundElFallback", "markInboundElNachlaufStarted", "markInboxEntry", "markMeterEventsSent",
  "markNumberElInboundTrunkBelegt", "newId",
  "newsletterAbgleichen",
  "noteConsultPoll",
  "numberHasActiveCall",
  "numberRecordByE164", "nummerNachladen", "nummernSql", "nummerntauschKandidaten", "oeffneKostenAbgleichErneut", "pendingConsult", "pendingMeterEvents",
  "persistCall",
  "planMinutesExceeded", "platformTtsUsageView", "pruneOldData", "purgeTranscript", "recordActualSender",
  "recordAnsweredUnclearReason", "recordBridgedAt", "recordCallCostEvidence", "recordCallCostTruingResult",
  "recordCallEstimatedCostCents", "recordCallLookup", "recordCalleeConfirmedTimezone", "recordCostProfile",
  "recordElDetectorCounts", "recordElevenlabsConversationId", "recordFailureReason",
  "recordProviderCallResult", "recordProviderCollectedFields",
  "recordRelayTtsCharacters", "recordSipCallId", "recordTenantTtsCharacters", "recordTtsCharacters",
  "recordUsageEvent", "recordWebhookAnchors", "registrierungAnhaengen", "releaseOutboundReserve",
  "releaseOutboundReserveCents", "removeNewsletterRecipient", "reservationOf", "reserveExceedsBudget",
  "resolveProfile", "resolveTenant", "save", "schliesseKostenAbgleich",
  "seedBootstrapNumber", "setBillingHold", "setCallEndedAt", "setCancellationMailPending",
  "setContractEndCleanupPending", "setKycLevel", "setNewsletterConsent", "setPrivateNumber", "setProfile",
  "setSuspendedAtIfAbsent", "setTenantBudget", "setTenantGeo", "setTenantStripe", "setTenantSubscription",
  "setzeAnrufpause", "stammdatenSchreiben", "stampBudgetPeriod", "takeInboxEntries", "tenantActiveSubscriber", "tenantBudgetSnapshot",
  "tenantContext", "tenantExists", "tenantGeo", "tenantIdpSubject", "tenantInactive",
  "tenantNewsletterConsent", "tenantNewsletterRecipients", "tenantPrivateNumber", "tenantPrivateNumberLesen", "tenantStripe",
  "tenantSubscription", "tenantSuspendedAt", "tenantTimezone", "tenantsPendingCancellationMail",
  "tenantsPendingContractEndCleanup", "timeOutStagedConsult", "toggleActionItem", "trackUsage",
  "trueUpAnsweredAt", "tryReserveOutboundBudget", "unsubscribeNewsletterRecipientByToken", "updateSettings",
  "usageOf", "withStoreLock", "zaehleAnrufeSeit",
];

ERWARTETE_SPEICHER_METHODEN.push("mitPlattformBindungen", "plattformBindungenNachladen", "plattformBindungenSchreiben");
ERWARTETE_SPEICHER_METHODEN.push("budgetVorbelegen");
ERWARTETE_SPEICHER_METHODEN.push("callCostEvidenceNachladen");
ERWARTETE_SPEICHER_METHODEN.push("nutzungsereignisseNachladen");
ERWARTETE_SPEICHER_METHODEN.push("nummerAlsGelesen");
ERWARTETE_SPEICHER_METHODEN.push("auftragAlsGelesen");
ERWARTETE_SPEICHER_METHODEN.push("beendeAnrufEinmal");
ERWARTETE_SPEICHER_METHODEN.push("widerrufBeginnErfassen");
ERWARTETE_SPEICHER_METHODEN.push("tenantWiderrufBeginn");
ERWARTETE_SPEICHER_METHODEN.push("tenantAboBestaetigung");
ERWARTETE_SPEICHER_METHODEN.push("aboBestaetigungMarkieren");
ERWARTETE_SPEICHER_METHODEN.push("nummernSichern");
ERWARTETE_SPEICHER_METHODEN.push("offeneSprachminuten");
ERWARTETE_SPEICHER_METHODEN.push("recordCallAssessment");
ERWARTETE_SPEICHER_METHODEN.push("nummernWiederholen");
ERWARTETE_SPEICHER_METHODEN.push("recordCallControlId", "recordElCallControlId");
ERWARTETE_SPEICHER_METHODEN.sort();

test("Speicher-Methodenliste: der Teststore liefert genau diese Schluessel, keinen doppelt", async () => {
  const { store } = await makePgTestStore();

  assert.deepStrictEqual(Object.keys(store).sort(), ERWARTETE_SPEICHER_METHODEN);
  assert.equal(new Set(ERWARTETE_SPEICHER_METHODEN).size, ERWARTETE_SPEICHER_METHODEN.length);
});

test("Anruf-Spalten: der von createCall vergebene streamToken kommt nach Speichern und Neuladen mit genau seinem Wert zurueck", async () => {
  const { store } = await makePgTestStore();
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  const vergeben = angelegt.streamToken;
  assert.equal(typeof vergeben, "string");
  assert.notEqual(vergeben, "");
  await store.save();
  await store.drainFlushes();
  await store.init();

  assert.strictEqual((await store.leseCall(angelegt.id)).streamToken, vergeben);
});

test("Anruf-Spalten: diagnostic, calleeIsOwner und callerIsOwner kommen mit umgekehrten Wahrheitswerten nach Speichern und Neuladen auf ihr eigenes Feld zurueck", async () => {
  const { store } = await makePgTestStore();
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(store.getCall(angelegt.id), { diagnostic: true, calleeIsOwner: false, callerIsOwner: true });
  await store.save();
  await store.drainFlushes();
  await store.init();
  const geladen = await store.leseCall(angelegt.id);

  assert.strictEqual(geladen.diagnostic, true);
  assert.strictEqual(geladen.calleeIsOwner, false);
  assert.strictEqual(geladen.callerIsOwner, true);
});

test("Anruf-Spalten: eine Altzeile mit from_registration_source bleibt beim erneuten Speichern unveraendert und wird nicht ins Feld gelesen", async () => {
  const { store, db } = await makePgTestStore();
  const angelegt = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.save();
  await store.drainFlushes();
  await db.query("UPDATE call SET from_registration_source = $1 WHERE id = $2", ["altwert-tenant-did", angelegt.id]);
  await store.recordActualSender(angelegt.id, { e164: "+4930111222333", source: "neu-quelle" });
  await store.save();
  await store.drainFlushes();
  await store.recordProviderCallResult(angelegt.id, { summary: "neu-gespeichert", objectiveAchieved: null });

  const { rows } = await db.query("SELECT from_registration_source, from_source, summary FROM call WHERE id = $1", [angelegt.id]);
  assert.equal(rows[0].from_registration_source, "altwert-tenant-did");
  assert.equal(rows[0].summary, "neu-gespeichert");
  assert.equal(rows[0].from_source, "neu-quelle");
  await store.init();
  assert.equal((await store.leseCall(angelegt.id)).fromRegistrationSource, undefined);
});
