import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedState,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { calleeVon, elVon, meldePfad } from "../anrufe/el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { pruefeUhrVorAnrufstart, vorspannMandanten } from "./vorspann-fahrzeug.js";
import { serverUhrUmgebung, serverUhrVersatzMs, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const UHR_SCHRITT_MS = 10_000;
const MS_PRO_SEKUNDE = 1_000;
const WIEDERGABE_FRIST_MS = UHR_SCHRITT_MS;
const EL_FRIST_MS = 2 * UHR_SCHRITT_MS;
const EL_FRIST_SCHRITTE = 2;
const EINMAL = 1;
const NIE = 0;
const TARIF_CENTS = 7;
const NUMMER_PRAEFIX = "+4915112395";
const AUDIO_BYTES = 200_000;
const AUFLEGEN_ERNEUT_MS = 60_000;

const TAKT_MS = 200;

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const wiedergabeFristAblaufen = () => stelleServerUhrVor(umgebung.srv);
const elFristAblaufen = async () => {
  for (let schritt = 0; schritt < EL_FRIST_SCHRITTE; schritt += 1) {
    await stelleServerUhrVor(umgebung.srv);
  }
};
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const aktionen = (attrappe, bein, aktion) =>
  attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const aufleger = (attrappe, callId) => [
  aktionen(attrappe, calleeVon(callId), "hangup").length,
  aktionen(attrappe, elVon(callId), "hangup").length,
];
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge").length;
function beantworte({ req, res }, anfrage) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage)
      .command_id.replace(/^vorspann-/, "")
      .replace(/-el$/, "");
    return res.end(
      JSON.stringify({
        data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) },
      }),
    );
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-fristen", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

let umgebung;
let nummer = 0;

const serverEinstellungen = ({ mandanten, attrappe, signer }) => ({
  env: {
    ...elInboundInitSpawnEnv("agent_3365_fristen"),
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ...mandanten.env,
    ...serverUhrUmgebung(UHR_SCHRITT_MS, { nurDateNow: true }),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365_fristen",
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_fristen",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    VOICE_TARIFF_DOMESTIC_CENTS: String(TARIF_CENTS),
    VOICE_TARIFF_DEFAULT_CENTS: String(TARIF_CENTS),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(AUFLEGEN_ERNEUT_MS),
  },
  seed: seedState(mandanten.saat),
});

before(async () => {
  const mandanten = vorspannMandanten({
    kennung: "fristen",
    anzahl: 6,
    angaben: { ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME },
  });
  umgebung = { mandanten, attrappe: await starteAttrappe(), signer: makeTelnyxSigner() };
  umgebung.srv = await starteHermesAufTestdatenbank(serverEinstellungen(umgebung));
});
after(async () => {
  await umgebung?.srv?.stop();
  await umgebung?.attrappe.close();
});

const anrufIn = async (id) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === id);
};
const abgerechnet = async (callId) => Boolean((await anrufIn(callId)).billedAt);

function sende(callId, typ, { bein = calleeVon(callId), status = "completed" } = {}) {
  nummer += EINMAL;
  const roh = JSON.stringify({
    data: {
      id: `evt-fristen-${nummer}`,
      event_type: typ,
      payload: { call_control_id: bein, status },
    },
  });
  const zeit = String(nowSeconds() + serverUhrVersatzMs(umgebung.srv) / MS_PRO_SEKUNDE);
  return abrufMitFrist(`${umgebung.srv.localUrl}${meldePfad(callId, bein)}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh),
    },
    body: roh,
  });
}

async function abgehobenerAnruf(t) {
  pruefeUhrVorAnrufstart(umgebung.srv);
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...umgebung.mandant.kopf },
    body: JSON.stringify({
      to: `${NUMMER_PRAEFIX}${String((nummer += EINMAL)).padStart(3, "0")}`,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Der Anruf wurde nicht angenommen: ${text}`);
  const { callId } = JSON.parse(text);
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  const { attrappe } = umgebung;
  await warteAuf(t, () =>
    attrappe.anfragen.some(
      (anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId),
    ),
  );
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  return callId;
}

async function nachElFrist(t) {
  const callId = await abgehobenerAnruf(t);
  await sende(callId, "call.playback.ended");
  await elFristAblaufen();
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === "el_frist");
}

const elAngenommenGemeldet = (t, callId) =>
  warteAuf(t, () =>
    new RegExp(`el_angenommen ms_seit_abheben=\\d+ call=${callId}`).test(umgebung.srv.stdout),
  );

const gleich = (attrappe, callId, soll) => aufleger(attrappe, callId).join() === soll.join();
beforeEach(() => {
  umgebung.mandant = umgebung.mandanten.naechster();
});

test("3365-F2: ohne Wiedergabe-Rueckmeldung werden beide Beine nach der Frist aufgelegt, keine Bruecke", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
  assert.equal(bruecken(attrappe, callId), NIE);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await sende(callId, "call.hangup");
  await nachElFrist(t);
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
  assert.notEqual((await anrufIn(callId)).failureReason, "el_frist");
});

test("3365-F2b: nicht vollstaendiges Wiedergabe-Ende nach dem Fristabbruch legt nicht noch einmal auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.playback.ended", { status: "failed" });
  await sende(callId, "call.hangup");
  await warteAuf(t, () => abgerechnet(callId));
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F9: Auflegen des Anbieters nach dem Fristabbruch legt kein Bein noch einmal auf und beendet den Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.hangup");
  await warteAuf(t, async () => (await anrufIn(callId)).status === "failed");
  await warteAuf(t, () => abgerechnet(callId));
  assert.equal((await anrufIn(callId)).failureReason, "vorspann_nicht_abgespielt");
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F9b: Auflegen des EL-Beins nach dem Fristabbruch legt das Callee-Bein nicht noch einmal auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await warteAuf(t, async () => (await anrufIn(callId)).status === "failed");
  await warteAuf(t, () => abgerechnet(callId));
  assert.equal((await anrufIn(callId)).failureReason, "vorspann_nicht_abgespielt");
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F3: spaetes completed nach der Frist ergibt keine Bruecke und kein zweites Auflegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await elAngenommenGemeldet(t, callId);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await sende(callId, "call.hangup");
  await nachElFrist(t);
  assert.equal(bruecken(attrappe, callId), NIE);
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F4: schon aufgelegter Anruf wird bei Fristablauf nicht noch einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await sende(callId, "call.hangup");
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  await warteAuf(t, async () => (await anrufIn(callId)).status === "completed");
  await warteAuf(t, () => abgerechnet(callId));
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  const gebucht = (await anrufIn(callId)).billedAt;
  await nachElFrist(t);
  assert.deepEqual(aufleger(attrappe, callId), [NIE, EINMAL]);
  assert.equal((await anrufIn(callId)).billedAt, gebucht);
});
