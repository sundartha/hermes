import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, makeTelnyxSigner, nowSeconds, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";

const HTTP_OK = 200;
const TAG_MS = 86_400_000;
const GRENZE = { timeout: 120_000 };
const ZIEL = "+4915112345678";
const EINZELNER = "call_sig_einzeln";
const SERIE = ["call_sig_serie_1", "call_sig_serie_2", "call_sig_serie_3"];

let eingang;
let signer;
let srv;

before(async () => {
  eingang = await starteBetterStackAttrappe();
  signer = makeTelnyxSigner();
  srv = await starteHermesAufTestdatenbank({
    env: {
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
      OUTAGE_ALERT_MIN_FAILURES: "2",
      OUTAGE_ALERT_RETRY_MS: "0",
      OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
      INBOUND_OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
      OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
      PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "0",
      BETTERSTACK_ALERT_URL: eingang.url,
    },
    seed: {
      ...seedState(),
      calls: [EINZELNER, ...SERIE].map((id) => seedCall({ id, from: DOMESTIC_TEST_NUMBER.e164, to: ZIEL, status: "active" })),
    },
  });
}, GRENZE);

after(async () => {
  await srv?.stop();
  await eingang?.close();
}, GRENZE);

const vorfaelle = (klasse) => eingang.meldungen.filter(({ id }) => id === klasse).length;

async function scheitert(id, sipHangupCause) {
  const body = new URLSearchParams({ CallStatus: "failed", SipHangupCause: sipHangupCause }).toString();
  const zeit = String(nowSeconds());
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-signature-ed25519": signer.sign(zeit, body),
      "telnyx-timestamp": zeit,
    },
    body,
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.hintergrund.abwarten();
  const anruf = (await srv.leseSpeicher()).calls.find((call) => call.id === id);
  return anruf.failureReason;
}

test("Ein einzelner gescheiterter Anruf meldet dem Betreiber nichts", GRENZE, async () => {
  const klasse = await scheitert(EINZELNER, "401");
  assert.equal(klasse, "not-placed:invite-401", "Vorbedingung: der Anruf ist mit seiner Fehlerklasse beendet");
  assert.equal(vorfaelle(klasse), 0);
});

test("Beim zweiten Fehlschlag derselben Klasse kommt genau ein Vorfall, ein dritter löst keinen weiteren aus", GRENZE, async () => {
  const klasse = "not-placed:invite-403";
  const nachJedemAnruf = [];
  for (const id of SERIE) {
    assert.equal(await scheitert(id, "403"), klasse, "Vorbedingung: der Anruf ist mit dieser Fehlerklasse beendet");
    nachJedemAnruf.push(vorfaelle(klasse));
  }
  assert.deepEqual(nachJedemAnruf, [0, 1, 1]);
});
