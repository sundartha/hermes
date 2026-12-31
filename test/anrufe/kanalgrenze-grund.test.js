import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { providerErrorReason } from "../../src/begriffe/failure-reason.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const SIP_FORBIDDEN = 403;

const KANALGRENZEN_SCHREIBWEISEN = ["channel limit", "channel_limit", "channel-limit", "Channel Limit", "CHANNEL_LIMIT"];

const elAbbruch = (sip, text) => ({ code: sip, reason: `INVITE failed: sip status: ${sip}: ${text} (SIP ${sip})` });

test("ElevenLabs meldet einen SIP-Abbruch mit Kanalgrenze: at-capacity:invite-<sip>, mit Telnyx-Code -Dnn", () => {
  for (const schreibweise of KANALGRENZEN_SCHREIBWEISEN) {
    assert.equal(
      providerErrorReason(elAbbruch(SIP_FORBIDDEN, `User ${schreibweise} exceeded`)),
      "at-capacity:invite-403",
      `Schreibweise "${schreibweise}"`,
    );
  }
  assert.equal(
    providerErrorReason(elAbbruch(SIP_FORBIDDEN, "Outbound channel limit exceeded D40")),
    "at-capacity:invite-403-D40",
  );
});

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const telnyxAnruf = (id) => seedCall({ id, provider: "telnyx" });
let telnyxServer;

before(async () => {
  telnyxServer = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [
        telnyxAnruf("kg_403"),
        telnyxAnruf("kg_ohne_sip"),
        telnyxAnruf("kg_leerzeichen"),
      ],
    }),
  });
});

after(async () => {
  await telnyxServer?.stop();
});

async function meldeStatus(t, id, felder) {
  const antwort = await abrufMitFrist(`${telnyxServer.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "failed", ...felder }),
  });
  assert.equal(antwort.status, HTTP_OK);
  return telnyxServer.warteBis(t, async () => {
    const { calls } = await telnyxServer.leseSpeicher();
    return calls.find((anruf) => anruf.id === id && anruf.status === "failed");
  });
}

test("[NIE4] POST /voice/status mit SipHangupCause 403 und HangupCause channel_limit traegt at-capacity:invite-403", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = await meldeStatus(t, "kg_403", { SipHangupCause: "403", HangupCause: "channel_limit" });
  assert.equal(anruf.failureReason, "at-capacity:invite-403");
});

test("[NIE4] POST /voice/status mit HangupCause channel_limit ohne SipHangupCause traegt at-capacity:invite", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = await meldeStatus(t, "kg_ohne_sip", { HangupCause: "channel_limit" });
  assert.equal(anruf.failureReason, "at-capacity:invite");
});

test("[NIE4] ein HangupCause mit Leerzeichen kommt nie an, der Anruf bleibt not-placed:invite-403", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = await meldeStatus(t, "kg_leerzeichen", { SipHangupCause: "403", HangupCause: "channel limit" });
  assert.equal(anruf.failureReason, "not-placed:invite-403");
});

for (const { sprache, satz } of [
  { sprache: "de", satz: /ausgelastet/i },
  { sprache: "en", satz: /capacity/i },
  { sprache: "fr", satz: /satur/i },
])
  test(`Sind alle Leitungen belegt, sagt die Benachrichtigung das auf ${sprache} mit einem eigenen Satz`, () => {
    const text = LOCALES[sprache].postCall.statusBody("+4915112345678", "failed", "at-capacity:invite-403");
    assert.match(text, satz);
  });
