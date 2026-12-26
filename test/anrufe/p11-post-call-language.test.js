import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { LOCALES, SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { seedCall } from "../helpers.js";

function makeHarness({ summarizeCall, planSummarySms, smsCapture, notifyCapture }) {
  const config = { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} };
  const store = {
    withStoreLock: (fn) => fn(),
    releaseOutboundReserve: async () => {},
    addNotification: (title, body, callId) => notifyCapture.push({ title, body, callId }),
    purgeTranscript: () => {},
    tenantContext: () => ({ settings: { agentName: "Hermes" } }),
    recordUsageEventBestaetigt: async () => {},
    markSummarySmsSent: () => {},
    markBilled: () => {},
    markInboxEntry: () => {},
  };
  return makeCallFinish({
    store,
    config,
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    messaging: () => ({
      sendSms: async ({ body }) => smsCapture.push(body),
    }),
    summarizeCall,
    planSummarySms,
    audit: () => {},
  });
}

for (const lang of SUPPORTED_LANGUAGES) {
  test(`P11-P1 ${lang}: abgebrochener Call -> Notification-Titel aus LOCALES[lang].postCall`, async () => {
    const notifyCapture = [];
    const call = seedCall({ language: lang, status: "cancelled", transcript: [] });
    const callFinish = makeHarness({
      summarizeCall: async () => null,
      planSummarySms: () => ({ send: false, reason: null }),
      smsCapture: [],
      notifyCapture,
    });
    await callFinish.finishCall(call);
    assert.equal(notifyCapture.length, 1);
    assert.equal(notifyCapture[0].title, LOCALES[lang].postCall.cancelledTitle);
    assert.equal(
      notifyCapture[0].body,
      LOCALES[lang].postCall.statusBody(call.to, "cancelled"),
    );
  });
}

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
