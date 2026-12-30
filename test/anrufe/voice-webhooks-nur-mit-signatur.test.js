import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds, seedCall, seedWithTelnyxNumber, TELNYX_TEST_PEER_NUMBER, TELNYX_TEST_TENANT_NUMBER } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_FORBIDDEN = 403;
const ANRUF = "call_signatur";
const FORMULAR = "application/x-www-form-urlencoded";

const formular = (felder) => ({ typ: FORMULAR, body: new URLSearchParams(felder).toString() });

const WEBHOOKS = [
  {
    pfad: "/voice/incoming",
    ...formular({ CallSid: "CAsignatur", From: TELNYX_TEST_PEER_NUMBER, To: TELNYX_TEST_TENANT_NUMBER }),
  },
  { pfad: `/voice/status?callId=${ANRUF}`, ...formular({ CallStatus: "completed" }) },
  { pfad: `/voice/el-rueckfall?callId=${ANRUF}&quelle=dial_ende`, ...formular({ CallSid: "CAsignatur" }) },
  { pfad: `/voice/el-bein?callId=${ANRUF}`, ...formular({ CallStatus: "answered" }) },
  {
    pfad: `/voice/vorspann?callId=${ANRUF}`,
    typ: "application/json",
    body: JSON.stringify({ data: { event_type: "call.hangup", payload: { call_control_id: "cc_signatur" } } }),
  },
];

const anrufStand = async (srv) => (await srv.leseSpeicher()).calls.map(({ id, status, endedAt }) => ({ id, status, endedAt }));

test("Jeder Anruf-Webhook unter /voice weist eine Zustellung ohne oder mit fremder Signatur mit 403 ab, ohne einen Anruf anzulegen oder zu beenden", async () => {
  const fremd = makeTelnyxSigner();
  const srv = await starteHermesAufTestdatenbank({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: makeTelnyxSigner().publicKeyBase64 },
    seed: { ...seedWithTelnyxNumber(), calls: [seedCall({ id: ANRUF, status: "active", provider: "telnyx" })] },
  });
  try {
    const vorher = await anrufStand(srv);
    for (const { pfad, typ, body } of WEBHOOKS) {
      const zeit = String(nowSeconds());
      const signaturen = {
        "ohne Signatur": {},
        "mit fremder Signatur": { "telnyx-signature-ed25519": fremd.sign(zeit, body), "telnyx-timestamp": zeit },
      };
      for (const [art, kopfzeilen] of Object.entries(signaturen)) {
        const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: { "Content-Type": typ, ...kopfzeilen }, body });
        assert.deepEqual({ status: res.status, text: await res.text() }, { status: HTTP_FORBIDDEN, text: "invalid inbound signature" }, `${pfad} ${art}`);
      }
    }
    assert.deepEqual(await anrufStand(srv), vorher, "kein Anruf ist entstanden oder beendet");
  } finally {
    await srv.stop();
  }
});
