import assert from "node:assert/strict";
import { test } from "node:test";
import {
  seedState,
  seedCall,
  makeTelnyxSigner,
  nowSeconds,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const LEERE_ANTWORT = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function deliverIncoming(srv, signer, callSid) {
  const zeitstempel = String(nowSeconds());
  const rumpf = new URLSearchParams({
    CallSid: callSid,
    From: "+4915112345678",
    To: "+15005550006",
  }).toString();
  return abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: rumpf,
    headers: {
      "telnyx-timestamp": zeitstempel,
      "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
}

async function gespeicherteAnrufe(srv) {
  await srv.hintergrund.abwarten();
  const { calls } = await srv.leseSpeicher();
  return calls.map(({ id, transcript }) => ({ id, zeilen: transcript.length })).sort((a, b) => a.id.localeCompare(b.id));
}

async function pruefeWiederholung(srv, signer, callSid) {
  const vorher = await gespeicherteAnrufe(srv);

  const res = await deliverIncoming(srv, signer, callSid);
  assert.equal(await res.text(), LEERE_ANTWORT);
  assert.equal(res.status, HTTP_OK);
  assert.match(res.headers.get("content-type"), /^text\/xml/);

  assert.deepEqual(await gespeicherteAnrufe(srv), vorher, "die Wiederholung legt keinen Anruf an und schreibt in keinen");
}

test("Meldet Telnyx einen eingehenden Anruf noch einmal, ist die Antwort in jedem Kostenprofil leer, und es bleibt bei den vorhandenen Anrufen", async (ctx) => {
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufTestdatenbank({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 },
    seed: seedState({
      calls: [
        seedCall({
          id: "call_ie4_budget",
          twilioSid: "CAie4budget",
          provider: "telnyx",
          status: "active",
          language: "de",
          costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET,
        }),
        seedCall({
          id: "call_ie4_uebergeben",
          twilioSid: "CAie4uebergeben",
          provider: "telnyx",
          status: "active",
          language: "de",
          costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
        }),
        seedCall({
          id: "call_ie4_unbelegt",
          twilioSid: "CAie4unbelegt",
          provider: "telnyx",
          status: "active",
          language: "de",
        }),
      ],
    }),
  });
  try {
    await ctx.test("IE4-3: Budget-Bein", () => pruefeWiederholung(srv, signer, "CAie4budget"));
    await ctx.test("IE4-4: an ElevenLabs uebergebenes Bein", () => pruefeWiederholung(srv, signer, "CAie4uebergeben"));
    await ctx.test("IE4-5: Anruf ohne Kostenprofil", () => pruefeWiederholung(srv, signer, "CAie4unbelegt"));
  } finally {
    await srv.stop();
  }
});
