import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_PEER_NUMBER,
  seedState,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { gebauteKonfiguration } from "../gemeinsam/gebaute-konfiguration.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const AGENT_ID = "agent_3365_h1";
const OBJECTIVE = "Termin am Donnerstag vereinbaren";
const TTS_PFAD = "/v1/text-to-speech/";
const CALL_CONTROL_PFAD = "/v2/calls";
const TELNYX_KEY = "KEYtest-3365";
const EL_KEY = "test-key-3365";
const TOOL_TOKEN = "el-tool-token-3365";
const AUDIO_BYTES_PLAUSIBEL = 200_000;
const EN_STIMME = "cqPdIo76zSHFDcSZpFov";
const eroeffnungVon = (auftraggeber) =>
  `Hello, this is Hermes. Here's what I'm calling about: ${OBJECTIVE} – I am the AI assistant of ${auftraggeber}, and I will summarise this conversation for Jonas.`;

const mandanten = vorspannMandanten({ kennung: "3365", anzahl: 3, angaben: { firstName: "Jonas" } });
const [MIT_NAME, TTS_GESTOERT, OHNE_NAMEN] = [mandanten.naechster(), mandanten.naechster(), mandanten.naechster()];
const NAMEN = new Map([[MIT_NAME.id, "Jonas Beispiel"], [TTS_GESTOERT.id, "Jonas Beispiel"], [OHNE_NAMEN.id, " "]]);

async function starteAttrappe() {
  const anfragen = [];
  const zustand = { ttsGestoert: false };
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      anfragen.push({ method: req.method, path: req.url, roh });
      if (req.url.startsWith(TTS_PFAD)) return antworteTts(res, zustand.ttsGestoert);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: { call_control_id: `v3:cc-3365-${anfragen.length}` } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    zustand,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

function antworteTts(res, gestoert) {
  if (gestoert) {
    res.writeHead(HTTP_SERVICE_UNAVAILABLE, { "content-type": "application/json" });
    return res.end("{}");
  }
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  return res.end(Buffer.alloc(AUDIO_BYTES_PLAUSIBEL, 1));
}

let attrappe;
let srv;

before(async () => {
  attrappe = await starteAttrappe();
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...elInboundInitSpawnEnv(AGENT_ID),
      ...mandanten.env,
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_API_KEY: EL_KEY,
      ELEVENLABS_API_BASE: attrappe.url,
      ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
      TELNYX_API_BASE: attrappe.url,
      TELNYX_API_KEY: TELNYX_KEY,
      TELNYX_CONNECTION_ID: "conn_3365",
      TELNYX_ACCOUNT_SID: "acct_3365",
      TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365",
    },
    seed: seedState({ ...mandanten.saat, tenants: mandanten.saat.tenants.map((mandant) => ({ ...mandant, ownerName: NAMEN.get(mandant.id) })) }),
  });
}, GRENZE);

after(async () => {
  await srv?.stop();
  await attrappe?.close();
});

const sprachanfragen = (anfragen) => anfragen.filter(({ method, path }) => method === "POST" && path.startsWith(TTS_PFAD));
const wahlen = (anfragen) => anfragen.filter(({ method, path }) => method === "POST" && path === CALL_CONTROL_PFAD);

async function rufeAn(kunde) {
  const vorher = { anfragen: attrappe.anfragen.length, zeichen: await gebuchteZeichen() };
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...kunde.kopf },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, "en"), language: "en" }),
  });
  const { callId } = await antwort.json();
  const { calls } = await srv.leseSpeicher();
  return {
    status: antwort.status,
    anruf: calls.find((call) => call.id === callId),
    anfragen: attrappe.anfragen.slice(vorher.anfragen),
    zeichen: (await gebuchteZeichen()) - vorher.zeichen,
  };
}

async function gebuchteZeichen() {
  const { rows } = await srv.sql("SELECT kostenstelle_zeichen FROM platform_tts_usage WHERE id = 1");
  return Number(rows[0]?.kostenstelle_zeichen ?? 0);
}

const annehmen = ({ id, callControlId }) =>
  abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-3365-${id}`, event_type: "call.answered", payload: { call_control_id: callControlId } } }),
  });

async function gespraechsbeginn(call) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: "conv_3365_init",
      called_number: call.from,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
    }),
  });
  const init = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(init));
  return init;
}

function keineGeheimnisseIm(log, { streamToken }) {
  const geheimnisse = [
    EL_KEY,
    TOOL_TOKEN,
    TELNYX_KEY,
    EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD,
    EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    streamToken,
  ].filter(Boolean);
  for (const geheimnis of geheimnisse) assert.ok(!log.includes(geheimnis), "Geheimnis im Log");
}

test("3365-K3: der erste Satz wird vor der Wahl einmal bei ElevenLabs gesprochen und als Zeichen gebucht, dann wird einmal gewählt, und der Agent wiederholt ihn nicht", GRENZE, async (t) => {
  const { status, anruf, anfragen, zeichen } = await rufeAn(MIT_NAME);
  assert.equal(status, HTTP_OK);
  const [tts, ...weitere] = sprachanfragen(anfragen);
  assert.deepEqual(weitere, []);
  assert.equal(new URL(tts.path, attrappe.url).pathname, `${TTS_PFAD}${EN_STIMME}/stream`, "die englische Stimme spricht");
  const gesprochen = JSON.parse(tts.roh).text;
  assert.equal(gesprochen, eroeffnungVon("Jonas Beispiel"));
  assert.deepEqual(anfragen.map(({ path }) => path === CALL_CONTROL_PFAD), [false, true], "erst sprechen, dann wählen, sonst nichts");
  assert.equal(anruf.costProfile, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.equal(zeichen, gesprochen.length, "gebucht wird genau die Länge des gesprochenen Satzes");

  assert.equal((await annehmen(anruf)).status, HTTP_OK);
  await srv.warteBis(t, async () => {
    const { calls } = await srv.leseSpeicher();
    return calls.find(({ id }) => id === anruf.id).answeredAt;
  });
  const beginn = await gespraechsbeginn(anruf);
  assert.equal(beginn.conversation_config_override.agent.first_message, "", "der Agent spricht die Eröffnung nicht noch einmal");
  assert.equal(beginn.dynamic_variables.eroeffnung_gesagt, gesprochen, "der Agent weiß, was schon gesagt wurde");
  keineGeheimnisseIm(srv.stdout, anruf);
});

test("3365-K3: hat der Kunde keinen Namen hinterlegt, hört der Angerufene ein Ersatzwort statt einer Lücke", GRENZE, async () => {
  const { anfragen } = await rufeAn(OHNE_NAMEN);
  assert.deepEqual(sprachanfragen(anfragen).map(({ roh }) => JSON.parse(roh).text), [eroeffnungVon("its owner")]);
});

test("3365-K4: scheitert die Sprachanfrage bei ElevenLabs, wird nicht gewählt, und es werden keine Zeichen gebucht", GRENZE, async (t) => {
  attrappe.zustand.ttsGestoert = true;
  t.after(() => {
    attrappe.zustand.ttsGestoert = false;
  });
  const { anfragen, zeichen } = await rufeAn(TTS_GESTOERT);
  assert.ok(sprachanfragen(anfragen).length > 0, "der erste Satz wurde bei ElevenLabs angefragt");
  assert.deepEqual(wahlen(anfragen), []);
  assert.equal(zeichen, 0);
});

test("3365-Konfig: Leerraum um die Call-Control-App-Kennung gehört nicht zur Kennung", () => {
  const feld = "telephony.telnyxCallControlAppId";
  assert.deepEqual(gebauteKonfiguration({ TELNYX_CALL_CONTROL_APP_ID: "  abc  " }, [feld]), { [feld]: "abc" });
});
