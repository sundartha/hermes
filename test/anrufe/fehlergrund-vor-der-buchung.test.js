import assert from "node:assert/strict";
import { test } from "node:test";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAufzeichnendeAttrappe } from "../helpers/aufzeichnende-attrappe.js";
import {
  CONVERSATION_FAILED_UNVERIFIED_ORIGINATION,
  ERROR_ENVELOPES,
} from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const speicherStand = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) ? stand : null;
  });

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const SCHNELLER_ABRUF_MS = "100";
const LANGE_HOECHSTDAUER_S = 3600;
const GRUND_IM_TEXT = /, Grund: \S[^)]*\)$/;

const anrufIm = (stand, id) => stand.calls.find((anruf) => anruf.id === id);
const benachrichtigungIm = (stand, id) =>
  (stand.notifications ?? []).find((eintrag) => eintrag.callId === id);

async function beendeterAnrufMitBenachrichtigung(t, srv, id) {
  const stand = await speicherStand(t, srv, (st) => benachrichtigungIm(st, id));
  return { anruf: anrufIm(stand, id), benachrichtigung: benachrichtigungIm(stand, id) };
}

function grundStandSchonInDerBenachrichtigung({ anruf, benachrichtigung }, erwarteterGrund) {
  assert.equal(anruf.status, "failed");
  assert.equal(anruf.failureReason, erwarteterGrund);
  assert.match(benachrichtigung.body, GRUND_IM_TEXT, `die Benachrichtigung entstand ohne den Grund: ${benachrichtigung.body}`);
}

const aktiverElAnruf = (id) => {
  const jetzt = new Date().toISOString();
  return seedCall({
    id,
    provider: "telnyx",
    status: "active",
    answeredAt: jetzt,
    fristAbfrageAt: jetzt,
    startedAt: jetzt,
    maxDurationS: LANGE_HOECHSTDAUER_S,
    elevenlabsConversationId: CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.conversation_id,
  });
};

async function mitElevenLabsAttrappe(antwort, id, ablauf) {
  const attrappe = await starteAufzeichnendeAttrappe(antwort);
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_API_BASE: attrappe.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: SCHNELLER_ABRUF_MS,
      FRISTEN_TAKT_MS: "40",
    },
    seed: seedState({ calls: [aktiverElAnruf(id)] }),
  });
  try {
    await ablauf(srv);
  } finally {
    await srv.stop();
    await attrappe.schliesse();
  }
}

test("/voice/status mit failed: der Grund steht am Anruf, bevor Ende und Buchung die Benachrichtigung bauen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({ calls: [seedCall({ id: "status_failed", provider: "telnyx" })] }),
  });
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=status_failed`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "failed", SipHangupCause: "603" }),
    });
    assert.equal(antwort.status, HTTP_OK);
    grundStandSchonInDerBenachrichtigung(
      await beendeterAnrufMitBenachrichtigung(t, srv, "status_failed"),
      "unreachable:invite-603",
    );
  } finally {
    await srv.stop();
  }
});

test("ElevenLabs-Ergebnis mit Anbieterfehler: der Grund steht am Anruf, bevor Ende und Buchung die Benachrichtigung bauen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwort = () => ({ status: HTTP_OK, koerper: CONVERSATION_FAILED_UNVERIFIED_ORIGINATION });
  await mitElevenLabsAttrappe(antwort, "el_anbieterfehler", async (srv) => {
    grundStandSchonInDerBenachrichtigung(
      await beendeterAnrufMitBenachrichtigung(t, srv, "el_anbieterfehler"),
      "not-placed:invite-403-D51",
    );
  });
});

test("ElevenLabs-Abruf dauerhaft ohne Ergebnis: der Grund steht am Anruf, bevor Ende und Buchung die Benachrichtigung bauen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwort = () => ({
    status: ERROR_ENVELOPES.notFound.httpStatus,
    koerper: ERROR_ENVELOPES.notFound.body,
  });
  await mitElevenLabsAttrappe(antwort, "el_ohne_ergebnis", async (srv) => {
    grundStandSchonInDerBenachrichtigung(
      await beendeterAnrufMitBenachrichtigung(t, srv, "el_ohne_ergebnis"),
      "result-unknown:poll-provider-404",
    );
  });
});
