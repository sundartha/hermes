import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { CONFIG_NAMESPACES } from "../../src/config.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  TELNYX_TEST_PEER_NUMBER,
  seedCall,
  seedState,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { gebauteKonfiguration } from "../gemeinsam/gebaute-konfiguration.js";

const ZEITGRENZE_MS = 120_000;
const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const EINMAL = 1;
const AGENT_ID = "agent_3365_h1";
const OBJECTIVE = "Termin am Donnerstag vereinbaren";
const TRAEGER_SID = "v3:ob-3365";
const TTS_PFAD = "/v1/text-to-speech/";
const TEXML_ANRUF_PFAD = "/v2/texml/calls/conn_3365";
const CALL_CONTROL_PFAD = "/v2/calls";
const CALL_CONTROL_APP_ID = "cc_app_3365";
const CALL_CONTROL_ID = "v3:cc-3365";
const TELNYX_KEY = "KEYtest-3365";
const EL_KEY = "test-key-3365";
const AUDIO_BYTES_PLAUSIBEL = 200_000;
const AUDIO_BYTES_ZU_KURZ = 10;
const SCHON_GEBUCHTE_ZEICHEN = 500;
const UEBER_TELNYX = KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI;
const EN_STIMME = "cqPdIo76zSHFDcSZpFov";
const OWNER_NAME_IM_STORE = "Jonas Beispiel";
const dritteroeffnung = (auftraggeber) =>
  `Hello, this is Hermes. Here's what I'm calling about: ${OBJECTIVE} – I am the AI assistant of ${auftraggeber}, and I will summarise this conversation for ${OWNER_TEST_FIRST_NAME}.`;
const LEERER_NAME = " ";

const TTS_MODUS = Object.freeze({
  OK: "ok",
  FEHLER: "fehler",
  UNVOLLSTAENDIG: "unvollstaendig",
  ZU_KURZ: "zu_kurz",
});

async function starteAttrappe({ ttsModus = TTS_MODUS.OK } = {}) {
  const anfragen = [];
  const zustand = { ttsModus };
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      anfragen.push({ method: req.method, path: req.url, roh });
      if (req.url.startsWith(TTS_PFAD)) return antworteTts(res, zustand.ttsModus);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      if (req.url === CALL_CONTROL_PFAD) return res.end(JSON.stringify({ data: { call_control_id: CALL_CONTROL_ID } }));
      res.end(JSON.stringify({ data: { sid: TRAEGER_SID } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    setzeTtsModus: (modus) => {
      zustand.ttsModus = modus;
    },
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

function antworteTts(res, modus) {
  if (modus === TTS_MODUS.FEHLER) {
    res.writeHead(HTTP_SERVICE_UNAVAILABLE, { "content-type": "application/json" });
    return res.end("{}");
  }
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  if (modus === TTS_MODUS.ZU_KURZ) return res.end(Buffer.alloc(AUDIO_BYTES_ZU_KURZ, 1));
  if (modus === TTS_MODUS.OK) return res.end(Buffer.alloc(AUDIO_BYTES_PLAUSIBEL, 1));
  res.write(Buffer.alloc(AUDIO_BYTES_PLAUSIBEL, 1), () => res.destroy());
}

const nach = (attrappe, pfad) =>
  attrappe.anfragen.filter((anfrage) => anfrage.method === "POST" && anfrage.path.startsWith(pfad));

const SCHALTER_AN = { ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true" };
const VORSPANN_AN = { ELEVENLABS_OUTBOUND_VORSPANN: "true", TELNYX_CALL_CONTROL_APP_ID: CALL_CONTROL_APP_ID };

async function mitServer({ env = {}, seed, ttsModus }, run) {
  const attrappe = await starteAttrappe({ ttsModus });
  const serverEnv = {
    ...elInboundInitSpawnEnv(AGENT_ID),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_API_KEY: EL_KEY,
    ELEVENLABS_API_BASE: attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: TELNYX_KEY,
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    ...SCHALTER_AN,
    ...env,
  };
  const { platformTtsUsage, ...bestand } = seed ?? {};
  const srv = await starteHermesAufPglite({ env: serverEnv, seed: seed && bestand });
  try {
    if (platformTtsUsage) await ttsVerbrauchSetzen(srv, platformTtsUsage);
    await run({ srv, attrappe });
  } finally {
    await srv.stop();
    await attrappe.close();
  }
}

const anrufStarten = (srv) =>
  abrufMitFrist(
    `${srv.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, "en"), language: "en" }),
    },
  );
const anrufIn = async (srv, id) => (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === id);

const TTS_VERBRAUCH_SQL = `INSERT INTO platform_tts_usage (id, cycle_key, characters, warned_cycle) VALUES (1, $1, $2, $3)
  ON CONFLICT (id) DO UPDATE SET cycle_key = EXCLUDED.cycle_key, characters = EXCLUDED.characters, warned_cycle = EXCLUDED.warned_cycle`;
const ttsVerbrauchSetzen = (srv, { cycleKey, characters, warnedCycle }) =>
  srv.sql(TTS_VERBRAUCH_SQL, [cycleKey, characters, warnedCycle]);

const angenommen = (srv, callId) =>
  abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-3365-${callId}`, event_type: "call.answered", payload: { call_control_id: CALL_CONTROL_ID } } }),
  });

function mitEigentuemer({ ownerName = OWNER_NAME_IM_STORE, privateNumber } = {}) {
  return seedState({
    tenants: [
      {
        id: TENANT_ID,
        status: "active",
        ownerName,
        firstName: OWNER_TEST_FIRST_NAME,
        ...(privateNumber ? { privateNumber } : {}),
      },
    ],
  });
}

function mitTtsVerbrauch(zeichen) {
  const jetzt = new Date();
  const zyklus = `${jetzt.getUTCFullYear()}-${String(jetzt.getUTCMonth() + 1).padStart(2, "0")}`;
  return {
    ...mitEigentuemer(),
    platformTtsUsage: { cycleKey: zyklus, characters: zeichen, warnedCycle: null },
  };
}

async function zeichenGebucht(srv) {
  const { rows } = await srv.sql("SELECT kostenstelle_zeichen FROM platform_tts_usage WHERE id = 1");
  return Number(rows[0]?.kostenstelle_zeichen ?? 0);
}

test("3365-K3: Vorspann-Text und Stimme stammen aus der Init-Eroeffnung -> TTS 1x, danach TeXML, Logzeile bereit, Zeichen gebucht, keine Geheimnisse im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const env = { ...VORSPANN_AN, ELEVENLABS_TOOL_TOKEN: "el-tool-token-3365" };
  await mitServer({ env, seed: mitEigentuemer() }, async ({ srv, attrappe }) => {
    const antwort = await anrufStarten(srv);
    const { callId } = await antwort.json();
    assert.equal(antwort.status, HTTP_OK);
    const call = await anrufIn(srv, callId);
    const tts = nach(attrappe, TTS_PFAD);
    assert.equal(tts.length, EINMAL);
    assert.equal(call.language, "en");
    assert.equal(new URL(tts[0].path, attrappe.url).pathname, `${TTS_PFAD}${EN_STIMME}/stream`);
    const text = JSON.parse(tts[0].roh).text;
    assert.equal(text, dritteroeffnung(OWNER_NAME_IM_STORE));
    assert.equal(nach(attrappe, TEXML_ANRUF_PFAD).length, 0);
    assert.equal(nach(attrappe, CALL_CONTROL_PFAD).length, EINMAL);
    assert.equal(call.callControlId, CALL_CONTROL_ID);
    assert.ok(srv.stdout.includes(`[el-vorspann] bereit call=${callId}`), srv.stdout);
    assert.ok(srv.stdout.includes(`[el-outbound-weg] weg=telnyx_vorspann call=${callId}`), srv.stdout);
    assert.equal(call.costProfile, UEBER_TELNYX);
    assert.equal(await zeichenGebucht(srv), text.length, "die Kostenstelle steigt genau um die Laenge des an ElevenLabs gesendeten Textes");
    keineGeheimnisseIm(srv.stdout, call);
    assert.equal((await angenommen(srv, callId)).status, HTTP_OK);
    await srv.warteBis(t, () => srv.stdout.includes(`[vorspann] verarbeitet {"callId":"${callId}"`));
    const init = await initAntwort(srv, call);
    assert.equal(init.conversation_config_override.agent.first_message, "", "der Anbieter spricht die Eroeffnung nicht noch einmal");
    assert.equal(init.dynamic_variables.eroeffnung_gesagt, text, "wortgleich der gesprochene Vorspann");
  });
});

async function initAntwort(srv, call) {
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

test("3365-K3: leerer Auftraggebername -> Offenlegung mit Ersatzname, nie leer", async () => {
  await mitServer({ env: VORSPANN_AN, seed: mitEigentuemer({ ownerName: LEERER_NAME }) }, async ({ srv, attrappe }) => {
    await (await anrufStarten(srv)).json();
    const text = JSON.parse(nach(attrappe, TTS_PFAD)[0].roh).text;
    assert.equal(text, dritteroeffnung("its owner"));
  });
});

test("3365-K3: Anruf an die eigene Nummer -> Vorspann ist die Owner-Eroeffnung, nicht der Dritt-Satz", async () => {
  const env = {
    ...VORSPANN_AN,
    OWNER_SELF_CALL_ENABLED: "true",
    OWNER_SELF_CALL_TENANT_IDS: TENANT_ID,
  };
  await mitServer({ env, seed: mitEigentuemer({ privateNumber: TELNYX_TEST_PEER_NUMBER }) }, async ({ srv, attrappe }) => {
    const { callId } = await (await anrufStarten(srv)).json();
    const call = await anrufIn(srv, callId);
    assert.equal(call.calleeIsOwner, true);
    const text = JSON.parse(nach(attrappe, TTS_PFAD)[0].roh).text;
    assert.equal(text, `Hey, it's Hermes, your AI assistant. Here's what I'm calling about: ${OBJECTIVE}.`);
    assert.ok(!text.includes("?"), text);
  });
});

function keineGeheimnisseIm(log, call) {
  const geheimnisse = [
    EL_KEY,
    TELNYX_KEY,
    EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD,
    EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    call.streamToken,
  ].filter(Boolean);
  for (const geheimnis of geheimnisse) assert.ok(!log.includes(geheimnis), "Geheimnis im Log");
  for (const zeile of log.split("\n").filter((eintrag) => eintrag.includes("[el-vorspann]")))
    assert.doesNotMatch(zeile, /key|token|passwor/i, zeile);
}

test("3365-K4: haben alle Kunden zusammen im laufenden Zyklus schon 100.000 Zeichen verbraucht, wird trotzdem mit der ElevenLabs-Stimme erzeugt und gewaehlt", { timeout: ZEITGRENZE_MS }, async () => {
  await mitServer({ env: VORSPANN_AN, seed: mitTtsVerbrauch(100_000) }, async ({ srv, attrappe }) => {
    const antwort = await anrufStarten(srv);
    const koerper = await antwort.json();
    assert.equal(antwort.status, HTTP_OK, `der Verbrauch anderer Kunden darf keinen Anruf verhindern: ${JSON.stringify(koerper)}`);
    assert.equal(nach(attrappe, TTS_PFAD).length, EINMAL, "der erste Satz wird bei ElevenLabs erzeugt");
    assert.equal(nach(attrappe, CALL_CONTROL_PFAD).length, EINMAL, "bei Telnyx wird genau einmal gewaehlt");
    assert.ok(srv.stdout.includes(`[el-vorspann] bereit call=${koerper.callId}`), srv.stdout);
  });
});

test("3365-K4: scheitert die Sprachanfrage bei ElevenLabs, bleibt die Kostenstelle der Zeichen unveraendert", { timeout: ZEITGRENZE_MS }, async () => {
  await mitServer({ env: VORSPANN_AN, seed: mitEigentuemer(), ttsModus: TTS_MODUS.FEHLER }, async ({ srv, attrappe }) => {
    await srv.sql("INSERT INTO platform_tts_usage (id, kostenstelle_zeichen) VALUES (1, $1)", [SCHON_GEBUCHTE_ZEICHEN]);
    const antwort = await anrufStarten(srv);
    await antwort.text();
    assert.ok(nach(attrappe, TTS_PFAD).length > 0, "der erste Satz wurde bei ElevenLabs angefragt");
    assert.equal(nach(attrappe, CALL_CONTROL_PFAD).length, 0, "ohne ersten Satz wird nicht gewaehlt");
    assert.equal(await zeichenGebucht(srv), SCHON_GEBUCHTE_ZEICHEN, "eine gescheiterte Synthese kostet keine Zeichen");
  });
});

const FELDER = ["telephony.telnyxCallControlAppId"];
const APP_ID = "telephony.telnyxCallControlAppId";

test("3365-Konfig: die Call-Control-App-Kennung ist im Namensraum telephony der Konfiguration eingetragen", () => {
  assert.ok(CONFIG_NAMESPACES.telephony.includes("telnyxCallControlAppId"));
});

test("3365-Konfig: ohne Variable ist keine Call-Control-App gesetzt", () => {
  const ohneVariablen = { TELNYX_CALL_CONTROL_APP_ID: undefined };
  assert.deepEqual(gebauteKonfiguration(ohneVariablen, FELDER), { [APP_ID]: "" });
});

test("3365-Konfig: die App-Kennung wird getrimmt", () => {
  assert.deepEqual(gebauteKonfiguration({ TELNYX_CALL_CONTROL_APP_ID: "  abc  " }, FELDER), { [APP_ID]: "abc" });
});

test("3365-Konfig: eine nur aus Leerzeichen bestehende App-Kennung zaehlt als nicht gesetzt", () => {
  assert.deepEqual(gebauteKonfiguration({ TELNYX_CALL_CONTROL_APP_ID: "   " }, FELDER), { [APP_ID]: "" });
});
