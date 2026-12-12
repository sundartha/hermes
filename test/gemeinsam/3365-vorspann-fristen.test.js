import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import fs from "node:fs";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedCall,
  seedState,
  startServer,
} from "../helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverUhrUmgebung, serverUhrVersatzMs, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const TENANT_ID = seedCall().tenantId;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const UHR_SCHRITT_MS = 30_000;
const MS_PRO_SEKUNDE = 1_000;
const WIEDERGABE_FRIST_MS = UHR_SCHRITT_MS;
const EL_FRIST_MS = 2 * UHR_SCHRITT_MS;
const EINMAL = 1;
const NIE = 0;
const TARIF_CENTS = 7;
const NUMMER_PRAEFIX = "+4915112395";
const AUDIO_BYTES = 200_000;
const NUR_LESEN = 0o555;
const SCHREIBBAR = 0o755;

const TAKT_MS = 200;
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "let laeufe = 0;",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufe += 1; console.log("${TAKT_MELDUNG}" + laeufe); });`,
  "    return ergebnis;",
  "  }, ms, ...rest);",
  "};",
].join("\n");
const uhrUndTaktUmgebung = () => {
  const uhr = serverUhrUmgebung(UHR_SCHRITT_MS, { nurDateNow: true });
  return {
    ...uhr,
    NODE_OPTIONS: `${uhr.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}`,
  };
};

const warteAuf = (t, bedingung) =>
  warteBis(t, { quellen: [umgebung.srv.ereignisse, umgebung.attrappe.ereignisse], kind: umgebung.srv.child, ausgabe: () => umgebung.srv.stdout }, bedingung);
const wiedergabeFristAblaufen = () => stelleServerUhrVor(umgebung.srv);
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) =>
  attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const aufleger = (attrappe, callId) => [
  aktionen(attrappe, calleeVon(callId), "hangup").length,
  aktionen(attrappe, elVon(callId), "hangup").length,
];
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge").length;
const vorkommen = (text, teil) => text.split(teil).length - EINMAL;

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

const umgebung = { nummer: 0 };

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_3365_fristen"),
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ...uhrUndTaktUmgebung(),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365_fristen",
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_fristen",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    VOICE_TARIFF_DOMESTIC_CENTS: String(TARIF_CENTS),
    VOICE_TARIFF_DEFAULT_CENTS: String(TARIF_CENTS),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: "200",
  };
  umgebung.env = env;
  umgebung.srv = await startServer({
    env,
    seed: seedState({
      tenants: [
        {
          id: TENANT_ID,
          status: "active",
          ownerName: "Jonas Beispiel",
          firstName: OWNER_TEST_FIRST_NAME,
        },
      ],
    }),
  });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

const rueckfallLog = (grund, callId) => `[el-vorspann] rueckfall grund=${grund} call=${callId}`;
const logZeileMit = (callId, aktion) => `[el-vorspann] ${aktion} fehlgeschlagen call=${callId}:`;
const abrechnungLog = (callId) =>
  `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}):`;
const kostenCents = () => {
  const { usage } = umgebung.srv.readStore();
  return usage[TENANT_ID].costCents;
};

function sende(callId, typ, { bein = calleeVon(callId), status = "completed" } = {}) {
  umgebung.nummer += EINMAL;
  const roh = JSON.stringify({
    data: {
      id: `evt-fristen-${umgebung.nummer}`,
      event_type: typ,
      payload: { call_control_id: bein, status },
    },
  });
  const zeit = String(nowSeconds() + serverUhrVersatzMs(umgebung.srv) / MS_PRO_SEKUNDE);
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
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
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: `${NUMMER_PRAEFIX}${String((umgebung.nummer += EINMAL)).padStart(3, "0")}`,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  const { callId } = await antwort.json();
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

async function mitGesperrtemSpeicher(run) {
  fs.chmodSync(umgebung.srv.dataDir, NUR_LESEN);
  try {
    return await run();
  } finally {
    fs.chmodSync(umgebung.srv.dataDir, SCHREIBBAR);
  }
}

const gleich = (attrappe, callId, soll) => aufleger(attrappe, callId).join() === soll.join();

test("3365-F7: scheitert das Speichern des Endes nach der Wiedergabe-Frist, bleibt es beim Auflegen und einem Fehler ende im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
  assert.equal(bruecken(attrappe, callId), NIE);
  const vorher = kostenCents();
  let ende;
  await mitGesperrtemSpeicher(async () => {
    ende = sende(callId, "call.hangup");
    await warteAuf(t, () => srv.stdout.includes(logZeileMit(callId, "ende")));
    await warteAuf(t, () => srv.stdout.includes(abrechnungLog(callId)));
  });
  await ende;
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
  assert.equal(vorkommen(srv.stdout, logZeileMit(callId, "ende")), EINMAL);
  assert.equal(vorkommen(srv.stdout, rueckfallLog("vorspann_nicht_abgespielt", callId)), EINMAL);
  assert.equal(vorkommen(srv.stdout, abrechnungLog(callId)), EINMAL);
  await abgehobenerAnruf(t);
  const gebucht = kostenCents();
  assert.equal(gebucht - vorher, TARIF_CENTS);
  const { dataDir } = umgebung.srv;
  await umgebung.srv.stop();
  umgebung.srv = await startServer({ env: umgebung.env, dataDir });
  await abgehobenerAnruf(t);
  assert.equal(kostenCents(), gebucht);
});
