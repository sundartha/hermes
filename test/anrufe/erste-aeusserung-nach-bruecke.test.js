import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedCall,
  seedState,
  startTelnyxProvisioningMock,
  waitUntil,
} from "../helpers.js";
import { starteHermesAufPglite, waitForStoreStatePg } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const EINMAL = 1;
const ZWEIMAL = 2;
const WARTE = { timeoutMs: 20_000, pollIntervalMs: 20 };
const MS_JE_SEKUNDE = 1000;
const AUDIO_BYTES = 200_000;
const KENNUNG = "7657";
const AGENT_ID = `agent_${KENNUNG}`;
const PUBLIC_URL = "https://agent.test";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const NUMMER_PRAEFIX = "+4915112397";
const BRIDGE_HOECHSTENS_MS_NACH_VORSPANN_ENDE = 800;
const EL_START_SEKUNDEN_VOR_BRIDGE = 2;
const ERSTE_AEUSSERUNG_SEKUNDEN_NACH_EL_START = 5;
const AGENT_TEXT = "Gern, worum geht es Ihnen genau, Herr Beispiel aus +491701234567?";
const GESTARTET = "2026-01-01T10:00:00.000Z";
const ABGEHOBEN = "2026-01-01T10:00:01.000Z";
const GEBRUECKT = "2026-01-01T10:00:08.400Z";
const EL_START_S = Date.parse("2026-01-01T10:00:06.000Z") / MS_JE_SEKUNDE;
const ERSTE_REDE_NACH_EL_START_S = 4;
const MS_SEIT_BRIDGE_GESEEDET = (EL_START_S + ERSTE_REDE_NACH_EL_START_S) * MS_JE_SEKUNDE - Date.parse(GEBRUECKT);
const IN_ARBEIT = Object.freeze({ status: "in-progress", transcript: [], metadata: {} });

let zaehler = 0;
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const konversationVon = (callId) => `conv_${KENNUNG}_${callId}`;
const zeilenIn = (ausgabe, name) => ausgabe.split("\n").filter((zeile) => zeile.includes(`[el-vorspann] ${name}`));
const aeusserungsZeile = (callId, ms) => `[el-vorspann] el_erste_aeusserung ms_seit_bridge=${String(ms)} call=${callId}`;

function beantworte({ req, res }, anfrage, antworten) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  const konversation = req.url.match(/^\/v1\/convai\/conversations\/([^/?]+)/)?.[1];
  if (konversation) return res.end(JSON.stringify(req.method === "DELETE" ? {} : { conversation_id: konversation, ...(antworten.get(konversation) ?? IN_ARBEIT) }));
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: `v3:ob-${KENNUNG}-${(zaehler += EINMAL)}`, result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const antworten = new Map();
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      beantworte({ req, res }, anfrage, antworten);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    antworten,
    abrufeVon: (konversation) => anfragen.filter((anfrage) => anfrage.method === "GET" && anfrage.path.includes(konversation)),
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const gespraech = ({ zeilen, startS }) => ({
  status: "done",
  transcript: zeilen,
  analysis: { call_successful: "success", transcript_summary: "Termin vereinbart.", data_collection_results: {} },
  metadata: { start_time_unix_secs: startS, call_duration_secs: 60, cost_fiat: 0.12, phone_call: { direction: "outbound", call_id: `sip_${KENNUNG}` } },
});
const agentZeile = (sekunden) => ({ role: "agent", message: AGENT_TEXT, time_in_call_secs: sekunden });

async function mitVorspannServer(lauf) {
  const attrappe = await starteAttrappe();
  const signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv(AGENT_ID),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: `cc_app_${KENNUNG}`,
    ELEVENLABS_API_KEY: `test-key-${KENNUNG}`,
    ELEVENLABS_API_BASE: attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: `phnum_global_${KENNUNG}`,
    ELEVENLABS_RESULT_POLL_MS: "100",
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: `KEYtest-${KENNUNG}`,
    TELNYX_CONNECTION_ID: `conn_${KENNUNG}`,
    TELNYX_ACCOUNT_SID: `acct_${KENNUNG}`,
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    PUBLIC_URL,
    DIAGNOSTIC_RETENTION_DAYS: "7",
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  const srv = await starteHermesAufPglite({ env, seed });
  try {
    await lauf({ srv, attrappe, signer });
  } finally {
    await srv.stop();
    await attrappe.close();
  }
}

function sende({ srv, signer }, { callId, typ, bein = calleeVon(callId), status }) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-${KENNUNG}-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
}

const anrufIn = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);

async function gebrueckterVorspannAnruf(umgebung) {
  const { srv, attrappe } = umgebung;
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", diagnostic: true }),
  });
  assert.equal(antwort.status, HTTP_OK);
  const { callId } = await antwort.json();
  assert.equal((await sende(umgebung, { callId, typ: "call.answered" })).status, HTTP_OK);
  await waitUntil(() => attrappe.anfragen.some((anfrage) => anfrage.path === `/v2/calls/${calleeVon(callId)}/actions/playback_start`), WARTE);
  await waitUntil(() => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)), WARTE);
  const call = anrufIn(await srv.leseSpeicher(), callId);
  const init = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({ agent_id: AGENT_ID, conversation_id: konversationVon(callId), called_number: call.from, sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken } }),
  });
  assert.equal(init.status, HTTP_OK);
  assert.equal((await sende(umgebung, { callId, typ: "call.playback.ended", status: "completed" })).status, HTTP_OK);
  assert.equal((await sende(umgebung, { callId, typ: "call.answered", bein: elVon(callId) })).status, HTTP_OK);
  const gebrueckt = await waitForStoreStatePg(srv, (stand) => Boolean(anrufIn(stand, callId)?.bridgedAt), WARTE.timeoutMs);
  return { callId, bridgedMs: Date.parse(anrufIn(gebrueckt, callId).bridgedAt) };
}

test("7657-K3: gebrueckter Vorspann-Anruf -> Bridge hoechstens 800 ms nach Vorspann-Ende und genau eine Zeile el_erste_aeusserung mit ms seit der Bridge", async () => {
  await mitVorspannServer(async (umgebung) => {
    const { srv, attrappe } = umgebung;
    const { callId, bridgedMs } = await gebrueckterVorspannAnruf(umgebung);
    const bridgeZeilen = zeilenIn(srv.stdout, "bridge ms_seit_vorspann_ende=").filter((zeile) => zeile.endsWith(`call=${callId}`));
    assert.equal(bridgeZeilen.length, EINMAL);
    const msSeitVorspannEnde = Number(bridgeZeilen[0].match(/ms_seit_vorspann_ende=(\d+)/)?.[1]);
    assert.ok(msSeitVorspannEnde <= BRIDGE_HOECHSTENS_MS_NACH_VORSPANN_ENDE, bridgeZeilen[0]);
    const elStartS = Math.floor(bridgedMs / MS_JE_SEKUNDE) - EL_START_SEKUNDEN_VOR_BRIDGE;
    const msSeitBridge = (elStartS + ERSTE_AEUSSERUNG_SEKUNDEN_NACH_EL_START) * MS_JE_SEKUNDE - bridgedMs;
    attrappe.antworten.set(
      konversationVon(callId),
      gespraech({ zeilen: [{ role: "user", message: "Ja, worum geht's?", time_in_call_secs: 4 }, agentZeile(ERSTE_AEUSSERUNG_SEKUNDEN_NACH_EL_START)], startS: elStartS }),
    );
    await sende(umgebung, { callId, typ: "call.hangup" });
    await waitForStoreStatePg(srv, (stand) => Boolean(anrufIn(stand, callId)?.billedAt), WARTE.timeoutMs);
    const zeilen = zeilenIn(srv.stdout, "el_erste_aeusserung");
    assert.deepEqual(zeilen, [aeusserungsZeile(callId, msSeitBridge)], "nach dem Nachlauf steht genau eine Zeile el_erste_aeusserung mit den ms seit der Bridge");
    assert.ok(msSeitBridge >= 0);
    assert.doesNotMatch(zeilen.join("\n"), /Beispiel|worum|\+49/);
  });
});

const ausgehend = (id, extra) =>
  seedCall({
    id,
    provider: "telnyx",
    twilioSid: `v3:${id}`,
    maxDurationS: 3600,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    diagnostic: true,
    startedAt: GESTARTET,
    answeredAt: ABGEHOBEN,
    elevenlabsConversationId: konversationVon(id),
    elBoundAt: isoVor(5),
    fristAbfrageAt: isoVor(5),
    ...extra,
  });
const gebrueckt = (id) => ausgehend(id, { bridgedAt: GEBRUECKT });

async function nachlaufFuer(faelle, { nachlaeufe = EINMAL } = {}) {
  const attrappe = await starteAttrappe();
  const telnyx = await startTelnyxProvisioningMock();
  const srv = await starteHermesAufPglite({
    env: {
      ELEVENLABS_API_BASE: attrappe.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: "200",
      FRISTEN_TAKT_MS: "40",
      DIAGNOSTIC_RETENTION_DAYS: "7",
      TELNYX_API_BASE: telnyx.url,
      TELNYX_API_KEY: `KEYtest-${KENNUNG}`,
      TELNYX_ACCOUNT_SID: `acct_${KENNUNG}`,
    },
    seed: seedState({ settings: { allowSummaries: false }, calls: faelle.map((fall) => fall.call) }),
  });
  try {
    for (const { call, antwort } of faelle) {
      await waitUntil(() => attrappe.abrufeVon(konversationVon(call.id)).length >= EINMAL, WARTE);
      attrappe.antworten.set(konversationVon(call.id), antwort);
    }
    for (let nr = 0; nr < nachlaeufe; nr += EINMAL) {
      for (const { call } of faelle) {
        await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${call.id}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "CallStatus=completed" });
      }
    }
    await waitForStoreStatePg(srv, (stand) => faelle.every(({ call }) => Boolean(anrufIn(stand, call.id)?.billedAt)), WARTE.timeoutMs);
    return srv.stdout;
  } finally {
    await srv.stop();
    await telnyx.close();
    await attrappe.close();
  }
}

const MIT_REDE = gespraech({ zeilen: [agentZeile(ERSTE_REDE_NACH_EL_START_S)], startS: EL_START_S });

test("7657-K3: zweiter Nachlauf desselben gebrueckten Anrufs -> keine zweite Zeile el_erste_aeusserung", async () => {
  const id = "call_7657_zweimal";
  const ausgabe = await nachlaufFuer([{ call: gebrueckt(id), antwort: MIT_REDE }], { nachlaeufe: ZWEIMAL });
  assert.deepEqual(zeilenIn(ausgabe, "el_erste_aeusserung"), [aeusserungsZeile(id, MS_SEIT_BRIDGE_GESEEDET)], "genau eine Zeile el_erste_aeusserung auch nach zwei Nachlaeufen");
});

test("7657-K3: Anruf ohne bridgedAt (Weg ohne Vorspann) -> keine Zeile el_erste_aeusserung, der gebrueckte daneben schon", async () => {
  const mitBridge = "call_7657_mit_bridge";
  const ohneBridge = "call_7657_ohne_bridge";
  const ausgabe = await nachlaufFuer([
    { call: gebrueckt(mitBridge), antwort: MIT_REDE },
    { call: ausgehend(ohneBridge, { bridgedAt: null }), antwort: MIT_REDE },
  ]);
  assert.deepEqual(zeilenIn(ausgabe, "el_erste_aeusserung"), [aeusserungsZeile(mitBridge, MS_SEIT_BRIDGE_GESEEDET)], "Zeile el_erste_aeusserung nur fuer den gebrueckten Anruf");
  assert.equal(zeilenIn(ausgabe, "agent_erste_rede").filter((zeile) => zeile.endsWith(`call=${ohneBridge}`)).length, EINMAL);
});

test("7657-K3: Ergebnis ohne Agent-Zeile mit Text -> keine Zeile el_erste_aeusserung, der Anruf mit Agent-Text daneben schon", async () => {
  const mitText = "call_7657_mit_text";
  const ohneText = "call_7657_ohne_text";
  const ohneAgentText = gespraech({ zeilen: [{ role: "user", message: "Hallo", time_in_call_secs: 1 }, { role: "agent", message: "", time_in_call_secs: 2 }], startS: EL_START_S });
  const ausgabe = await nachlaufFuer([
    { call: gebrueckt(mitText), antwort: MIT_REDE },
    { call: gebrueckt(ohneText), antwort: ohneAgentText },
  ]);
  assert.deepEqual(zeilenIn(ausgabe, "el_erste_aeusserung"), [aeusserungsZeile(mitText, MS_SEIT_BRIDGE_GESEEDET)], "Zeile el_erste_aeusserung nur fuer den Anruf mit Agent-Text");
});

test("7657-K3: Anbieter nennt keinen Gespraechsstart -> keine Zeile el_erste_aeusserung, der Anruf mit Start daneben schon", async () => {
  const mitStart = "call_7657_mit_start";
  const ohneStart = "call_7657_ohne_start";
  const ausgabe = await nachlaufFuer([
    { call: gebrueckt(mitStart), antwort: MIT_REDE },
    { call: gebrueckt(ohneStart), antwort: gespraech({ zeilen: [agentZeile(ERSTE_REDE_NACH_EL_START_S)], startS: null }) },
  ]);
  assert.deepEqual(zeilenIn(ausgabe, "el_erste_aeusserung"), [aeusserungsZeile(mitStart, MS_SEIT_BRIDGE_GESEEDET)], "Zeile el_erste_aeusserung nur fuer den Anruf mit Gespraechsstart");
  assert.deepEqual(zeilenIn(ausgabe, "agent_erste_rede").filter((zeile) => zeile.endsWith(`call=${ohneStart}`)), [`[el-vorspann] agent_erste_rede ms_seit_start=- ms_seit_abheben=- call=${ohneStart}`]);
});
