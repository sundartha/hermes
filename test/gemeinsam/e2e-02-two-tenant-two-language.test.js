import { test } from "node:test";
import assert from "node:assert/strict";
import { postTelnyxIncoming, postElRueckfall, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { kontingentSaat } from "./kontingent-saat.js";
import { gesprocheneSaetze, inhaberVon } from "../helpers/gesprochene-saetze.js";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const DID_A = "+4915100000101";
const DID_B = "+12025550101";
const AT = "2026-01-01T00:00:00Z";
const EINSTELLUNGSSPRACHE_B = "fr";
const INHABER_B = "Jörg Müller";

const KUNDEN_AKTIV = [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [["t_a_de", "t_b_en"]] }];

function twoTenantSeed() {
  const s = {
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: "t_a_de", status: "active", firstName: "Anna", ownerName: "Anna A", ...kontingentSaat() },
      { id: "t_b_en", status: "active", firstName: "Jörg", ownerName: INHABER_B, ...kontingentSaat() },
    ],
    numbers: [],
  };
  s.numbers.push({
    id: "num_owner",
    e164: "+4915199999999",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  s.numbers.push(
    { id: "num_a", e164: DID_A, tenantId: "t_a_de", provider: "telnyx", status: "active", providerNumberId: null },
    { id: "num_b", e164: DID_B, tenantId: "t_b_en", provider: "telnyx", status: "active", providerNumberId: null },
  );
  return s;
}

test("Inbound-Greeting - Tenant A (Einstellung de) und Tenant B (Einstellung fr) sprechen englisch, die Einstellung wirkt nicht, und Umlaute im Namen kommen als UTF-8 an (ex E2E-02, Issue #5986 Kriterium 7)", async () => {
  const srv = await starteHermesAufPglite({ seed: twoTenantSeed(), vorStart: KUNDEN_AKTIV });
  try {
    const [resA, resB] = await Promise.all([
      postTelnyxIncoming(srv, { to: DID_A, callSid: "CAe2e02a" }),
      postTelnyxIncoming(srv, { to: DID_B, callSid: "CAe2e02b" }),
    ]);
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.match(await resA.text(), /<Dial/);
    assert.match(await resB.text(), /<Dial/);
    const { calls } = await srv.leseSpeicher();
    const callIdVon = (sid) => calls.find((call) => call.twilioSid === sid).id;
    const xmlA = await (await postElRueckfall(srv, { callId: callIdVon("CAe2e02a") })).text();
    const ansageB = await postElRueckfall(srv, { callId: callIdVon("CAe2e02b") });
    const xmlB = await ansageB.text();
    const inhaberA = await inhaberVon(srv, "t_a_de");
    const inhaberB = await inhaberVon(srv, "t_b_en");
    assert.ok(
      gesprocheneSaetze(xmlA).includes(LOCALES.en.inboundFehlersatz(inhaberA)),
      `Tenant A (Einstellung de) startet eingehend auf Englisch: ${xmlA}`,
    );
    assert.ok(
      gesprocheneSaetze(xmlB).includes(LOCALES.en.inboundFehlersatz(inhaberB)),
      `Tenant B (Einstellung ${EINSTELLUNGSSPRACHE_B}) startet eingehend auf Englisch: ${xmlB}`,
    );
    assert.ok(
      !gesprocheneSaetze(xmlB).includes(LOCALES[EINSTELLUNGSSPRACHE_B].inboundFehlersatz(inhaberB)),
      `Einstellung ${EINSTELLUNGSSPRACHE_B} wirkt bei eingehenden Anrufen nicht (war "${xmlB}")`,
    );
    assert.ok(gesprocheneSaetze(xmlB).join(" ").includes(INHABER_B), `die Ansage nennt den Namen mit echten Umlauten: ${xmlB}`);
    assert.match(ansageB.headers.get("content-type"), /charset=utf-8/i);
    assert.match(xmlB, /<\/Response>\s*$/, "die Ansage kommt vollstaendig an, eine in Zeichen gezaehlte content-length schnitte das Ende ab");
    assert.equal(Number(ansageB.headers.get("content-length")), Buffer.byteLength(xmlB, "utf8"), "content-length zaehlt Bytes, nicht Zeichen");
  } finally {
    await srv.stop();
  }
});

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

function makeHarness({ summarizeCall, smsCapture, notifyCapture }) {
  const config = { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} };
  const store = makeFakeStore(notifyCapture);
  return makeCallFinish({
    store,
    config,
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    messaging: () => ({
      sendSms: async ({ body }) => {
        smsCapture.push(body);
      },
    }),
    summarizeCall,
    planSummarySms: () => ({
      send: true,
      to: "+10000000000",
      smsFrom: { e164: "+10000000001" },
      reason: null,
    }),
    audit: () => {},
  });
}

test("Zusammenfassung - Tenant B (EN) traegt kein 'Anruf' in der Benachrichtigung (ex E2E-02)", async () => {
  const smsA = [];
  const smsB = [];
  const notifyA = [];
  const notifyB = [];
  const callA = seedCall({
    id: "call_a",
    tenantId: "t_a_de",
    language: "de",
    direction: "outbound",
    status: "completed",
    to: "+4915100000199",
    transcript: [{ role: "caller", text: "Hallo", at: AT }],
  });
  const callB = seedCall({
    id: "call_b",
    tenantId: "t_b_en",
    language: "en",
    direction: "outbound",
    status: "completed",
    to: "+12025550199",
    transcript: [{ role: "caller", text: "Hi", at: AT }],
  });
  const finishA = makeHarness({ summarizeCall: async () => ({ summary: "Zusammenfassung", actionItems: [] }), smsCapture: smsA, notifyCapture: notifyA });
  const finishB = makeHarness({ summarizeCall: async () => ({ summary: "Call summary", actionItems: [] }), smsCapture: smsB, notifyCapture: notifyB });

  await Promise.all([finishA.finishCall(callA), finishB.finishCall(callB)]);

  assert.equal(smsA.length, 0);
  assert.equal(smsB.length, 0);
  assert.equal(notifyA.length, 1);
  assert.equal(notifyB.length, 1);
  assert.match(notifyA[0].body, /Anruf/, "Tenant A (DE) darf weiterhin 'Anruf' tragen");
  assert.doesNotMatch(
    notifyB[0].body,
    /Anruf/,
    `SOLL: Tenant B (language=en) darf kein 'Anruf' in der Benachrichtigung tragen (war "${notifyB[0].body}")`,
  );
});
