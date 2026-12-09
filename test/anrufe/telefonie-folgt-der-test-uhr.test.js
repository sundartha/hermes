import assert from "node:assert/strict";
import { test } from "node:test";

import { DOMESTIC_TEST_NUMBER, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_BAD_REQUEST = 400;
const HTTP_GATE_PASSIERT = 502;
const HTTP_TOO_MANY = 429;
const MS_PRO_SEKUNDE = 1000;
const MS_PRO_MINUTE = 60 * MS_PRO_SEKUNDE;
const FRIST = { timeout: 120_000 };

const NACH_600_S = 600 * MS_PRO_SEKUNDE;
const NACH_240_S = 240 * MS_PRO_SEKUNDE;

const ZIEL = "+491729999001";
const ZIEL_DECKEL = 1;
const ZIEL_FENSTER_MS = 2 * 60 * MS_PRO_MINUTE;
const KNAPP_VOR_FENSTERENDE_MS = ZIEL_FENSTER_MS - MS_PRO_MINUTE;
const UEBER_DAS_FENSTERENDE_MS = 2 * MS_PRO_MINUTE;

const signer = makeTelnyxSigner();
const BEENDETER_ANRUF = "call_signatur_test_uhr";

const mitBeendetemAnruf = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
    calls: [
      seedCall({
        id: BEENDETER_ANRUF,
        from: DOMESTIC_TEST_NUMBER.e164,
        to: "+4915112345678",
        status: "completed",
        answeredAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:05:00.000Z",
      }),
    ],
  });

async function mitSigniertemServer(pruefe) {
  const srv = await starteHermesAufPglite({
    seed: mitBeendetemAnruf(),
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 },
  });
  try {
    await pruefe(srv);
  } finally {
    await srv.stop();
  }
}

function frischSigniertMelden(srv) {
  const body = new URLSearchParams({ CallStatus: "completed" }).toString();
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${BEENDETER_ANRUF}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": signer.sign(zeit, body),
    },
    body,
  });
}

test("telefonie-folgt-der-test-uhr: angehalten und um 600 s vorgestellt, weist Hermes einen frisch signierten Telnyx-Webhook ab", FRIST, async () => {
  await mitSigniertemServer(async (srv) => {
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, NACH_600_S);
    const antwort = await frischSigniertMelden(srv);
    assert.equal(
      antwort.status,
      HTTP_FORBIDDEN,
      "die Signaturpruefung liest die Zeit aus der Zeitquelle: 600 s nach dem Zeitstempel des Webhooks liegt er ausserhalb " +
        "des Replay-Fensters von 300 s (REPLAY_WINDOW_S in src/telephony/adapters/telnyx/signature.ts) und wird abgewiesen",
    );
  });
});

test("telefonie-folgt-der-test-uhr: angehalten und um 240 s vorgestellt, nimmt Hermes einen frisch signierten Telnyx-Webhook an", FRIST, async () => {
  await mitSigniertemServer(async (srv) => {
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, NACH_240_S);
    const antwort = await frischSigniertMelden(srv);
    assert.equal(
      antwort.status,
      HTTP_OK,
      "240 s nach dem Zeitstempel liegt der Webhook innerhalb des Replay-Fensters von 300 s und wird angenommen",
    );
  });
});

const mitMandant = () => seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", firstName: "Jonas", ownerName: "Jonas Beispiel" }] });

async function mitAnrufServer(pruefe) {
  const abgelehnt = await starteAblehnendeAttrappe(HTTP_BAD_REQUEST, "zielsperre", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufPglite({
    seed: mitMandant(),
    env: {
      ...abgelehnt.env,
      ALLOWED_COUNTRY_CODES: "+49",
      PER_TARGET_CALL_CAP: String(ZIEL_DECKEL),
      PER_TARGET_WINDOW_MS: String(ZIEL_FENSTER_MS),
    },
  });
  try {
    await pruefe(srv);
  } finally {
    await srv.stop();
    await abgelehnt.close();
  }
}

let auftrag = 0;
const rufeZielAn = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: `Auftrag ${++auftrag}` }),
  });

async function zielGesperrt(srv, meldung) {
  const antwort = await rufeZielAn(srv);
  assert.equal(antwort.status, HTTP_TOO_MANY, meldung);
  assert.equal((await antwort.json()).reason, "ziel_limit");
}

test("telefonie-folgt-der-test-uhr: die Ziel-Sperre greift innerhalb des Zeitfensters der Test-Uhr und endet erst, wenn die Test-Uhr das Fenster verlassen hat", FRIST, async () => {
  await mitAnrufServer(async (srv) => {
    await uhrAnhalten(srv);
    assert.equal((await rufeZielAn(srv)).status, HTTP_GATE_PASSIERT);
    await zielGesperrt(srv, "ein Ziel, das im Zeitfenster schon angerufen wurde, ist gesperrt");
    await uhrVorstellen(srv, KNAPP_VOR_FENSTERENDE_MS);
    await zielGesperrt(srv, "eine Minute vor dem Ende des Zeitfensters der Test-Uhr greift die Ziel-Sperre noch");
    await uhrVorstellen(srv, UEBER_DAS_FENSTERENDE_MS);
    assert.equal(
      (await rufeZielAn(srv)).status,
      HTTP_GATE_PASSIERT,
      "die Ziel-Sperre liest die Zeit aus der Zeitquelle: eine Minute nach dem Ende des Zeitfensters der Test-Uhr " +
        "zaehlt der fruehere Anruf nicht mehr, und der Anruf kommt durch die Gates",
    );
  });
});
