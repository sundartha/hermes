import assert from "node:assert/strict";
import crypto from "node:crypto";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { nowSeconds } from "../helpers.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { gespraechVon } from "./leitung-nachfrage-attrappe.js";

const HTTP_OK = 200;
const MS_JE_S = 1_000;
const PFAD = "/webhooks/elevenlabs/meldungen";
export const ANGERUFENE_NUMMER = "+4915799988877";
export const ANRUFENDE_NUMMER = "+4930555444333";
const SIP_FEHLERTEXT = "INVITE failed: sip status: 486: Busy Here geheimer-fehlertext";

export const startGescheitertImGespraech = (gespraech, { failure_reason = "busy", sip_status_code = 486, error_reason = SIP_FEHLERTEXT } = {}) => ({
  type: "call_initiation_failure",
  event_timestamp: nowSeconds(),
  data: {
    agent_id: "agent_meldungen",
    conversation_id: gespraech,
    failure_reason,
    metadata: {
      type: "sip",
      body: {
        from_number: ANRUFENDE_NUMMER,
        to_number: ANGERUFENE_NUMMER,
        sip_status_code,
        error_reason,
        call_sid: "sip-kennung-aus-der-meldung",
        call_direction: "outbound",
      },
    },
  },
});

export const startGescheitert = (callId, angaben) => startGescheitertImGespraech(gespraechVon(callId), angaben);

export const gespraechGemeldet = (callId, antwort = FERTIG) => ({
  type: "post_call_transcription",
  event_timestamp: nowSeconds(),
  data: { agent_id: "agent_meldungen", ...antwort(callId).rumpf },
});

export function signaturkopf(rohtext, { geheimnis = ELEVENLABS_MELDUNGEN_GEHEIMNIS, alterS = 0, jetztS = nowSeconds() } = {}) {
  const zeit = jetztS - alterS;
  return `t=${zeit},v0=${crypto.createHmac("sha256", geheimnis).update(`${zeit}.${rohtext}`).digest("hex")}`;
}

export async function stelleMeldungZu(srv, rohtext, kopf) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(kopf && { "elevenlabs-signature": kopf }) },
    body: rohtext,
  });
  return { status: antwort.status, koerper: await antwort.text() };
}

export async function sendeMeldung(srv, rohtext, kopf) {
  const antwort = await stelleMeldungZu(srv, rohtext, kopf);
  await srv.hintergrund?.abwarten();
  return antwort;
}

export async function gespraechKommtAn({ srv, jetztMs }, callId, antwort = FERTIG) {
  const rohtext = JSON.stringify(gespraechGemeldet(callId, antwort));
  const { status } = await sendeMeldung(srv, rohtext, signaturkopf(rohtext, { jetztS: Math.floor(jetztMs / MS_JE_S) }));
  assert.equal(status, HTTP_OK, `Antwort auf die Meldung von ElevenLabs über ${callId}`);
}

export async function ausApi(srv, pfad, kopf = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: kopf });
  assert.equal(antwort.status, 200, `GET ${pfad}`);
  return antwort.json();
}

export async function kundeSieht(srv, callId, kopf) {
  const { status, failureReason } = await ausApi(srv, `/api/calls/${callId}`, kopf);
  const { notifications } = await ausApi(srv, "/api/state", kopf);
  return {
    status,
    grund: failureReason ?? null,
    benachrichtigungen: notifications.filter((eine) => eine.callId === callId).length,
  };
}

export const LAEUFT = { status: "active", grund: null, benachrichtigungen: 0 };
export const ENDET_BESETZT = { status: "failed", grund: "busy", benachrichtigungen: 1 };
