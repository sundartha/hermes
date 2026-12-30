import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedCall,
  seedState,
} from "../helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TENANT_ID = seedCall().tenantId;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_FEHLER = 500;
const NUMMER_PRAEFIX = "+4915112390";
const EINMAL = 1;
const AUDIO_BYTES = 200_000;
const APP_ID = "cc_app_3365_3b2a";
const PUBLIC_URL = "https://agent.test";
const FERTIG = "completed";
const PLAETZE_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE call_id = $1";
const GRUND = "el_uebergabe_gescheitert";
const FEHLER_DETAIL = "detail-el-geheimnis-3b2a";
const FEHLER_TITEL = "Call did not connect";
const SIP_ZUGANG = EL_INBOUND_ACCESS_BOOT_ENV;
const VERMERK_SCHEITERT_SQL = [
  "CREATE OR REPLACE FUNCTION vermerk_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'vermerk speichern scheitert'; END $$",
  `CREATE TRIGGER vermerk_speichern_scheitert BEFORE UPDATE OF el_fallback_at ON call FOR EACH ROW
    WHEN (NEW.el_fallback_at IS DISTINCT FROM OLD.el_fallback_at) EXECUTE FUNCTION vermerk_speichern_scheitert()`,
];
const VERMERK_WIEDER_SQL = ["DROP TRIGGER IF EXISTS vermerk_speichern_scheitert ON call", "DROP FUNCTION IF EXISTS vermerk_speichern_scheitert()"];

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge");
const aufleger = (attrappe, callId) => [aktionen(attrappe, calleeVon(callId), "hangup").length, aktionen(attrappe, elVon(callId), "hangup").length];

function beantworte({ req, res }, anfrage, steuerung) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (steuerung.bridgeFehler && req.url.endsWith("/actions/bridge")) {
    res.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
  }
  if (steuerung.elFehler && req.url === "/v2/calls" && istEl(anfrage)) {
    res.writeHead(HTTP_UNPROCESSABLE, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "10015", title: "Invalid", detail: FEHLER_DETAIL }] }));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-3b2a", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const steuerung = {};
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage, steuerung);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    steuerung,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const umgebung = {};
const offeneAnrufe = [];

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_3365_h3b2a"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: APP_ID,
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_3b2a",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL,
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

let zaehler = 0;
const server = () => umgebung.srv;
const anrufIn = async (id) => (await server().leseSpeicher()).calls.find((eintrag) => eintrag.id === id);

async function fuehreAus(befehle) {
  for (const befehl of befehle) await server().sql(befehl);
}
async function benachrichtigungen(callId) {
  const { notifications } = await (await abrufMitFrist(`${server().localUrl}/api/state`)).json();
  return notifications.filter((eintrag) => eintrag.callId === callId).map((eintrag) => eintrag.title);
}
async function ersteBenachrichtigungen(t, callId) {
  await warteAuf(t, async () => (await server().leseSpeicher()).notifications.some((eintrag) => eintrag.callId === callId));
  return benachrichtigungen(callId);
}
const verarbeitet = () => abrufMitFrist(`${server().localUrl}/healthz`);
const abbrechen = (callId) => abrufMitFrist(`${server().localUrl}/api/calls/${callId}/cancel`, { method: "POST" });

function sende(callId, typ, { bein = calleeVon(callId), status } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-3b2a-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}
const wiedergabeEnde = (callId) => sende(callId, "call.playback.ended", { status: FERTIG });
const elAngenommen = (callId) => sende(callId, "call.answered", { bein: elVon(callId) });
const elAufgelegt = (callId) => sende(callId, "call.hangup", { bein: elVon(callId) });
const gegenstelleAufgelegt = (callId) => sende(callId, "call.hangup");
const logZeile = (grund, callId) => `[el-vorspann] rueckfall grund=${grund} call=${callId}`;

async function neuerAnruf() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Here's what I'm calling about: Termin am Donnerstag vereinbaren.", language: "en" }),
  });
  assert.equal(antwort.status, HTTP_OK, "der Anruf startet");
  const { callId } = await antwort.json();
  offeneAnrufe.push(callId);
  return callId;
}

function leitungsplaetzeWerdenFrei(t, callId) {
  const frei = async () => {
    const { rows } = await server().sql(PLAETZE_SQL, [callId]);
    return rows[0].anzahl === 0;
  };
  return server().warteBis(t, frei, [umgebung.attrappe.ereignisse]);
}

async function legeAlleAuf() {
  const callIds = offeneAnrufe.splice(0);
  for (const callId of callIds) {
    assert.equal((await gegenstelleAufgelegt(callId)).status, HTTP_OK, "das Auflegen des Angerufenen kommt an");
    assert.equal((await elAufgelegt(callId)).status, HTTP_OK, "das Auflegen des EL-Beins kommt an");
  }
  return callIds;
}

function uebergabeTest(name, pruefe) {
  test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
    try {
      await pruefe(t);
    } catch (fehler) {
      await legeAlleAuf().catch((beimAuflegen) => t.diagnostic(`Aufraeumen: ${beimAuflegen.message}`));
      throw fehler;
    }
    for (const callId of await legeAlleAuf()) await leitungsplaetzeWerdenFrei(t, callId);
  });
}

const elBeinGespeichert = (t, callId) => warteAuf(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));

async function angenommenerAnruf(t) {
  const callId = await neuerAnruf();
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await warteAuf(t, () => aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await elBeinGespeichert(t, callId);
  return callId;
}

async function mitSteuerung(werte, run) {
  Object.assign(umgebung.attrappe.steuerung, werte);
  try {
    await run();
  } finally {
    for (const schluessel of Object.keys(werte)) delete umgebung.attrappe.steuerung[schluessel];
  }
}

async function gescheitertDurchBrueckenfehler(t) {
  const callId = await angenommenerAnruf(t);
  await mitSteuerung({ bridgeFehler: true }, async () => {
    await wiedergabeEnde(callId);
    await elAngenommen(callId);
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  });
  return callId;
}

uebergabeTest("3365-D1: HTTP-Fehler beim EL-dial -> Uebergabe vermerkt, Angerufener aufgelegt, keine Bruecke, Logzeile el_fehler", async (t) => {
  const { attrappe, srv } = umgebung;
  let callId;
  await mitSteuerung({ elFehler: true }, async () => {
    callId = await neuerAnruf();
    await sende(callId, "call.answered");
    await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "hangup").length === EINMAL);
    await warteAuf(t, () => srv.stdout.includes(logZeile("el_fehler", callId)));
  });
  await wiedergabeEnde(callId);
  await verarbeitet();
  assert.equal(bruecken(attrappe, callId).length, 0);
  assert.equal(aktionen(attrappe, elVon(callId), "hangup").length, 0);
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === GRUND);
  assert.ok((await anrufIn(callId)).elFallbackAt);
});

uebergabeTest("3365-D1: EL-Bein legt vor der Bruecke auf -> Uebergabe vermerkt, Angerufener aufgelegt, keine Bruecke, Logzeile el_nicht_angenommen", async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await angenommenerAnruf(t);
  await elAufgelegt(callId);
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "hangup").length === EINMAL);
  await warteAuf(t, () => srv.stdout.includes(logZeile("el_nicht_angenommen", callId)));
  await wiedergabeEnde(callId);
  await verarbeitet();
  assert.equal(bruecken(attrappe, callId).length, 0);
  const [angerufener, elevenlabs] = aufleger(attrappe, callId);
  assert.ok(angerufener >= EINMAL, "der Angerufene ist aufgelegt");
  assert.equal(elevenlabs, 0, "das schon beendete EL-Bein bekommt keinen Befehl");
  await warteAuf(t, async () => (await anrufIn(callId)).status === "failed");
  assert.equal((await anrufIn(callId)).failureReason.split(":")[0], GRUND);
});

uebergabeTest("3365-D1: EL-Bein legt nach der Bruecke auf -> nichts vermerkt, Anruf completed", async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await angenommenerAnruf(t);
  await wiedergabeEnde(callId);
  await elAngenommen(callId);
  await warteAuf(t, () => bruecken(attrappe, callId).length === EINMAL);
  await elAufgelegt(callId);
  await warteAuf(t, async () => (await anrufIn(callId)).status === "completed");
  assert.ok(!(await anrufIn(callId)).failureReason);
  assert.ok(!(await anrufIn(callId)).elFallbackAt);
  assert.ok(!srv.stdout.includes(logZeile("el_fehler", callId)));
});

uebergabeTest("3365-D2: Fehler beim bridge -> Uebergabe vermerkt, beide Beine aufgelegt, Logzeile el_fehler", async (t) => {
  const callId = await gescheitertDurchBrueckenfehler(t);
  await warteAuf(t, () => umgebung.srv.stdout.includes(logZeile("el_fehler", callId)));
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === GRUND);
  assert.equal((await anrufIn(callId)).bridgedAt, null);
});

uebergabeTest("3365-D3: nach gescheiterter Uebergabe schickt das Auflegen die Fehlermeldung statt einer Zusammenfassung", async (t) => {
  const callId = await gescheitertDurchBrueckenfehler(t);
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === GRUND);
  await gegenstelleAufgelegt(callId);
  await warteAuf(t, async () => (await anrufIn(callId)).status === "failed");
  const titel = await ersteBenachrichtigungen(t, callId);
  assert.deepEqual(titel, [FEHLER_TITEL]);
  assert.equal((await anrufIn(callId)).failureReason, GRUND);
});

uebergabeTest("3365-D4: cancel_call und danach Auflegen des EL-Beins -> Status bleibt cancelled, keine gescheiterte Uebergabe", async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await angenommenerAnruf(t);
  assert.equal((await abbrechen(callId)).status, HTTP_OK);
  await warteAuf(t, () => aufleger(attrappe, callId).join() === "1,1");
  await elAufgelegt(callId);
  await gegenstelleAufgelegt(callId);
  await verarbeitet();
  assert.equal((await anrufIn(callId)).status, "cancelled");
  assert.ok(!(await anrufIn(callId)).failureReason);
  assert.ok(!(await anrufIn(callId)).elFallbackAt);
  assert.ok(!srv.stdout.includes(logZeile("el_fehler", callId)));
});

uebergabeTest("3365-D5: scheitert das Speichern des Vermerks zur Bruecken-Uebergabe -> Fehler im Log, beide Beine trotzdem aufgelegt", async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await angenommenerAnruf(t);
  await mitSteuerung({ bridgeFehler: true }, async () => {
    await wiedergabeEnde(callId);
    await warteAuf(t, async () => (await anrufIn(callId)).transcript.length > 0);
    await fuehreAus(VERMERK_SCHEITERT_SQL);
    try {
      await elAngenommen(callId);
      await warteAuf(t, () => aufleger(attrappe, callId).join() === "1,1");
      await warteAuf(t, () => srv.stdout.includes(`[el-vorspann] vermerk fehlgeschlagen call=${callId}:`));
    } finally {
      await fuehreAus(VERMERK_WIEDER_SQL);
    }
  });
  assert.equal(bruecken(attrappe, callId).length, EINMAL);
});

uebergabeTest("3365-D6: keine Geheimnisse in Logzeilen und Antworten bei gescheiterter Uebergabe", async (t) => {
  const { attrappe, srv } = umgebung;
  let antworten;
  let callId;
  await mitSteuerung({ elFehler: true }, async () => {
    callId = await neuerAnruf();
    antworten = [await sende(callId, "call.answered"), await elAufgelegt(callId)];
    await warteAuf(t, () => srv.stdout.includes(logZeile("el_fehler", callId)));
  });
  const geheimnisse = [SIP_ZUGANG.ELEVENLABS_INBOUND_SIP_PASSWORD, (await anrufIn(callId)).streamToken, FEHLER_DETAIL];
  for (const antwort of antworten) {
    const text = await antwort.text();
    for (const geheimnis of geheimnisse) assert.ok(!text.includes(geheimnis), "Geheimnis in der Antwort");
  }
  for (const geheimnis of geheimnisse) assert.ok(!srv.stdout.includes(geheimnis), "Geheimnis im Log");
  for (const anfrage of attrappe.anfragen)
    for (const geheimnis of geheimnisse) assert.ok(!anfrage.path.includes(geheimnis), `Geheimnis im Pfad ${anfrage.path}`);
});
