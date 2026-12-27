import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { seedCall } from ".././helpers.js";

function makeFakeStore(notifyCapture) {
  return {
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
}

function makeHarness({ summarizeCall, planSummarySms, smsCapture, notifyCapture }) {
  const config = { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} };
  const store = makeFakeStore(notifyCapture);
  const callFinish = makeCallFinish({
    store,
    config,
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    messaging: () => ({
      sendSms: async ({ body }) => {
        smsCapture.push(body);
      },
    }),
    summarizeCall,
    planSummarySms,
    audit: () => {},
  });
  return callFinish;
}

test("abgebrochener EN-Call -> Notification enthaelt kein 'Anruf' (ex WEB-14)", async () => {
  const notifyCapture = [];
  const call = seedCall({ language: "en", status: "cancelled", transcript: [] });
  const callFinish = makeHarness({
    summarizeCall: async () => null,
    planSummarySms: () => ({ send: false, reason: null }),
    smsCapture: [],
    notifyCapture,
  });
  await callFinish.finishCall(call);
  assert.equal(notifyCapture.length, 1);
  assert.doesNotMatch(
    notifyCapture[0].title,
    /Anruf/,
    `SOLL: Notification-Titel fuer language=en darf kein "Anruf" enthalten (war "${notifyCapture[0].title}")`,
  );
});
