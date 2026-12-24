import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";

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
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { echteDatenbank } from "../gemeinsam/echtes-postgres.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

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

beforeEach(async () => {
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
  umgebung.srv = await starteHermesAufPglite({ env, seed });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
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
  return (await antwort.json()).callId;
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

test("3365-D1: HTTP-Fehler beim EL-dial -> Uebergabe vermerkt, Angerufener aufgelegt, keine Bruecke, Logzeile el_fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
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

test("3365-D1: EL-Bein legt vor der Bruecke auf -> Uebergabe vermerkt, Angerufener aufgelegt, keine Bruecke, Logzeile el_nicht_angenommen", { timeout: ZEITGRENZE_MS }, async (t) => {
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

test("3365-D1: EL-Bein legt nach der Bruecke auf -> nichts vermerkt, Anruf completed", { timeout: ZEITGRENZE_MS }, async (t) => {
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

test("3365-D2: Fehler beim bridge -> Uebergabe vermerkt, beide Beine aufgelegt, Logzeile el_fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gescheitertDurchBrueckenfehler(t);
  await warteAuf(t, () => umgebung.srv.stdout.includes(logZeile("el_fehler", callId)));
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === GRUND);
  assert.equal((await anrufIn(callId)).bridgedAt, null);
});

test("3365-D3: nach gescheiterter Uebergabe schickt das Auflegen die Fehlermeldung statt einer Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gescheitertDurchBrueckenfehler(t);
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === GRUND);
  await gegenstelleAufgelegt(callId);
  await warteAuf(t, async () => (await anrufIn(callId)).status === "failed");
  const titel = await ersteBenachrichtigungen(t, callId);
  assert.deepEqual(titel, [FEHLER_TITEL]);
  assert.equal((await anrufIn(callId)).failureReason, GRUND);
});

test("3365-D4: cancel_call und danach Auflegen des EL-Beins -> Status bleibt cancelled, keine gescheiterte Uebergabe", { timeout: ZEITGRENZE_MS }, async (t) => {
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

test("3365-D5: scheitert das Speichern des Vermerks zur Bruecken-Uebergabe -> Fehler im Log, beide Beine trotzdem aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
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

test("3365-D6: keine Geheimnisse in Logzeilen und Antworten bei gescheiterter Uebergabe", { timeout: ZEITGRENZE_MS }, async (t) => {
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

const GRUND_START_ABBRUCH = "FAKE_ORIGINATE=true ist nur mit SKIP_TWILIO_SIGNATURE_CHECK=true";

function vorspannDatei(inhalt) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "startserver-ausgabe-"));
  const datei = path.join(dir, "vorspann.cjs");
  fs.writeFileSync(datei, inhalt);
  return datei;
}

test("startServer: Abbruch beim Start nennt den Grund des Servers im Fehler", async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  await assert.rejects(
    startServer({ env: pgStartUmgebung(db.adresse, { FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "false" }) }),
    (fehler) => {
      assert.match(fehler.message, /Server vorzeitig beendet \(code 1\)/);
      assert.ok(fehler.message.includes(GRUND_START_ABBRUCH), fehler.message);
      return true;
    },
  );
});

test("startServer: Ausgabe, die nach dem Exit des Servers noch in der Leitung steht, bleibt im Fehler", async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const datei = vorspannDatei(
    [
      'const { spawn } = require("node:child_process");',
      'const nachzuegler = "setTimeout(() => process.stderr.write(\\"SPAETE-MARKE\\\\n\\"), 300)";',
      'spawn(process.execPath, ["-e", nachzuegler], { stdio: ["ignore", "inherit", "inherit"], env: {}, detached: true }).unref();',
      'process.stderr.write("FRUEHE-MARKE\\n");',
      "process.exit(1);",
    ].join("\n"),
  );
  await assert.rejects(startServer({ env: pgStartUmgebung(db.adresse, { NODE_OPTIONS: `--require ${datei}` }) }), (fehler) => {
    assert.match(fehler.message, /Server vorzeitig beendet \(code 1\)/);
    assert.ok(fehler.message.includes("FRUEHE-MARKE"), fehler.message);
    assert.ok(fehler.message.includes("SPAETE-MARKE"), fehler.message);
    return true;
  });
});

test("startServer: regulärer Start liefert Port und erreichbaren Server", async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const server = await startServer({ env: pgStartUmgebung(db.adresse) });
  try {
    assert.ok(server.port > 0);
    assert.equal(server.localUrl, `http://localhost:${server.port}`);
  } finally {
    await server.stop();
  }
});
