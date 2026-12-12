import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const TTS_WARTE_MS = 5_000;
const EINMAL = 1;
const ZWEIMAL = 2;
const NUMMER_PRAEFIX = "+4915112391";
const AUDIO_BYTES = 200_000;
const ERSTES_PAKET_BYTES = 1_000;
const KENNUNG = "ob-3365-grenzfall";
const GRUND = "el_uebergabe_gescheitert";
const SPEICHER_SPERREN_SQL = [
  "CREATE OR REPLACE FUNCTION anruf_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'anruf speichern scheitert'; END $$",
  "CREATE TRIGGER anruf_speichern_scheitert BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION anruf_speichern_scheitert()",
];
const SPEICHER_FREIGEBEN_SQL = ["DROP TRIGGER IF EXISTS anruf_speichern_scheitert ON call", "DROP FUNCTION IF EXISTS anruf_speichern_scheitert()"];
const NIE = 0;

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const fehler = (res, status) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
};

const antworteOk = (res) => {
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify({ data: { result: "ok" } }));
};

function beantworteFehler({ req, res }, anfrage, steuerung) {
  const elWahl = req.url === "/v2/calls" && istEl(anfrage);
  if (elWahl && steuerung.elFehler) fehler(res, HTTP_UNPROCESSABLE);
  else if (steuerung.wiedergabeFehler && req.url.endsWith("/actions/playback_start")) fehler(res, HTTP_SERVER_FEHLER);
  else if (elWahl && steuerung.elTorOffen) steuerung.elTorOffen.then(() => fehler(res, HTTP_UNPROCESSABLE));
  else if (steuerung.auflegTor && req.url.endsWith("/actions/hangup")) steuerung.auflegTor.then(() => antworteOk(res));
  else return false;
  return true;
}

function beantworteNachTor({ req, res }, anfrage, steuerung) {
  const synthese = req.url.startsWith("/v1/text-to-speech/") ? steuerung.syntheseTor : undefined;
  const elWahl = req.url === "/v2/calls" && istEl(anfrage) ? steuerung.elTorGelingt : undefined;
  const tor = synthese ?? elWahl;
  tor?.then(() => beantworte({ req, res }, anfrage, {}));
  return Boolean(tor);
}

function beantworte({ req, res }, anfrage, steuerung) {
  if (beantworteNachTor({ req, res }, anfrage, steuerung)) return;
  if (req.url.startsWith("/v1/text-to-speech/") && steuerung.synthesseHaengt) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.write(Buffer.alloc(ERSTES_PAKET_BYTES, 1));
  }
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (beantworteFehler({ req, res }, anfrage, steuerung)) return;
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: `v3:${KENNUNG}`, result: "ok" } }));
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
    ...elInboundInitSpawnEnv("agent_3365_grenzfall"),
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365_grenzfall",
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_grenzfall",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
  };
  umgebung.srv = await starteHermesAufPglite({ env, seed: seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }) });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

let zaehler = 0;
const speicher = () => umgebung.srv.leseSpeicher();
const anrufIn = async (id) => (await speicher()).calls.find((eintrag) => eintrag.id === id);

async function fuehreAus(befehle) {
  for (const befehl of befehle) await umgebung.srv.sql(befehl);
}
const verarbeitet = () => abrufMitFrist(`${umgebung.srv.localUrl}/healthz`);
const elFehlerLog = (callId) => `[el-vorspann] rueckfall grund=el_fehler call=${callId}`;
const elNichtAngenommenLog = (callId) => `[el-vorspann] rueckfall grund=el_nicht_angenommen call=${callId}`;

function sendeAngenommen(callId) {
  const roh = JSON.stringify({ data: { id: `evt-grenzfall-${(zaehler += EINMAL)}`, event_type: "call.answered", payload: { call_control_id: calleeVon(callId) } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

async function neuerAnruf() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  }, { wartezeitMs: TTS_WARTE_MS });
  return (await antwort.json()).callId;
}

test("3365-G0: Synthese haengt bis zur TTS-Frist -> Anruf wird trotzdem angenommen, Anfrage bricht nicht ab", async () => {
  umgebung.attrappe.steuerung.synthesseHaengt = true;
  const callId = await neuerAnruf();
  delete umgebung.attrappe.steuerung.synthesseHaengt;
  assert.ok(await anrufIn(callId));
});

test("3365-G1: Wiedergabe scheitert, EL-Bein steht -> beide Beine aufgelegt, kein Vermerk el_fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  attrappe.steuerung.wiedergabeFehler = true;
  const callId = await neuerAnruf();
  await sendeAngenommen(callId);
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "hangup").length === EINMAL);
  delete attrappe.steuerung.wiedergabeFehler;
  assert.ok(!srv.stdout.includes(elFehlerLog(callId)));
  assert.notEqual((await anrufIn(callId)).failureReason, GRUND);
  assert.equal((await anrufIn(callId)).elFallbackAt, null);
});

test("3365-G2: Anruf abgebrochen, dann scheitert das EL-Wahl -> Status cancelled, kein Vermerk el_fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  let oeffne;
  attrappe.steuerung.elTorOffen = new Promise((resolve) => (oeffne = resolve));
  const callId = await neuerAnruf();
  await sendeAngenommen(callId);
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, HTTP_OK);
  oeffne();
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "hangup").length >= ZWEIMAL);
  delete attrappe.steuerung.elTorOffen;
  assert.equal((await anrufIn(callId)).status, "cancelled");
  assert.ok(!(await anrufIn(callId)).failureReason);
  assert.equal((await anrufIn(callId)).elFallbackAt, null);
  assert.ok(!srv.stdout.includes(elFehlerLog(callId)));
});

const vorkommen = (text, teil) => text.split(teil).length - EINMAL;
const wiedergabeFehlerLog = (callId) => `[el-vorspann] rueckfall grund=vorspann_nicht_abgespielt call=${callId}`;
const anrufUndAnnahme = async () => {
  const callId = await neuerAnruf();
  await sendeAngenommen(callId);
  return callId;
};

function sende(callId, typ, bein = calleeVon(callId)) {
  const roh = JSON.stringify({ data: { id: `evt-grenzfall-${(zaehler += EINMAL)}`, event_type: typ, payload: { call_control_id: bein, status: "completed" } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

async function benachrichtigungen(callId) {
  const { notifications } = await (await abrufMitFrist(`${umgebung.srv.localUrl}/api/state`)).json();
  return notifications.filter((eintrag) => eintrag.callId === callId).map((eintrag) => eintrag.title);
}

async function mitElFehler(run) {
  umgebung.attrappe.steuerung.elFehler = true;
  try {
    return await run();
  } finally {
    delete umgebung.attrappe.steuerung.elFehler;
  }
}

test("3365-A1: EL-dial scheitert -> Logzeile el_fehler einmal, Grund und Zeitpunkt vermerkt, beide Beine aufgelegt, keine Bruecke", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const davor = Date.now();
  const callId = await mitElFehler(async () => {
    const id = await anrufUndAnnahme();
    await warteAuf(t, () => aktionen(attrappe, calleeVon(id), "hangup").length === EINMAL);
    await warteAuf(t, async () => (await anrufIn(id)).failureReason === GRUND);
    return id;
  });
  const danach = Date.now();
  assert.equal(vorkommen(srv.stdout, elFehlerLog(callId)), EINMAL);
  const zeitpunkt = (await anrufIn(callId)).elFallbackAt;
  assert.equal(new Date(zeitpunkt).toISOString(), zeitpunkt);
  assert.ok(Date.parse(zeitpunkt) >= davor && Date.parse(zeitpunkt) <= danach);
  assert.equal(aktionen(attrappe, calleeVon(callId), "bridge").length, NIE);
  assert.equal(aktionen(attrappe, elVon(callId), "hangup").length, NIE);
});

test("3365-A5: Speicher scheitert beim Vermerk der EL-Wahl -> Fehler im Log, Angerufener trotzdem aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  let oeffne;
  attrappe.steuerung.elTorOffen = new Promise((resolve) => (oeffne = resolve));
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  await fuehreAus(SPEICHER_SPERREN_SQL);
  try {
    oeffne();
    await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "hangup").length === EINMAL);
    await warteAuf(t, () => srv.stdout.includes(`[el-vorspann] vermerk fehlgeschlagen call=${callId}:`));
  } finally {
    await fuehreAus(SPEICHER_FREIGEBEN_SQL);
    delete attrappe.steuerung.elTorOffen;
  }
  assert.equal(aktionen(attrappe, calleeVon(callId), "bridge").length, NIE);
});

test("3365-B1: EL-Bein legt vor der Bruecke auf -> Vermerk el_nicht_angenommen mit Zeitpunkt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  await sende(callId, "call.hangup", elVon(callId));
  await warteAuf(t, () => srv.stdout.includes(elNichtAngenommenLog(callId)));
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason?.startsWith(`${GRUND}:`));
  assert.ok((await anrufIn(callId)).elFallbackAt);
});

test("3365-B2: Angerufener legt vor der Bruecke auf -> kein Vermerk, EL-Bein aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  await sende(callId, "call.hangup");
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  await warteAuf(t, async () => (await anrufIn(callId)).status === "completed");
  assert.equal((await anrufIn(callId)).elFallbackAt, null);
  assert.ok(!srv.stdout.includes(elFehlerLog(callId)));
});

test("3365-B4: Wiedergabe scheitert, danach legt das EL-Bein auf -> kein Vermerk", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  attrappe.steuerung.wiedergabeFehler = true;
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  delete attrappe.steuerung.wiedergabeFehler;
  await sende(callId, "call.hangup", elVon(callId));
  await warteAuf(t, async () => (await anrufIn(callId)).status !== "active");
  assert.equal((await anrufIn(callId)).elFallbackAt, null);
  assert.ok(!srv.stdout.includes(elFehlerLog(callId)));
});

test("3365-C1: Bruecke steht, Angerufener legt auf -> completed und keine Fehlermeldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", elVon(callId));
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "bridge").length === EINMAL);
  await sende(callId, "call.hangup");
  await warteAuf(t, async () => (await anrufIn(callId)).status === "completed");
  assert.equal((await anrufIn(callId)).elFallbackAt, null);
  await verarbeitet();
  assert.ok(!(await benachrichtigungen(callId)).includes("Call did not connect"));
});

test("3365-C3: Auflegen ohne vorheriges Abheben -> failed mit Grund no-answer, kein Vermerk", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await neuerAnruf();
  await sende(callId, "call.hangup");
  await warteAuf(t, async () => (await anrufIn(callId)).status === "failed");
  assert.equal((await anrufIn(callId)).elFallbackAt, null);
  assert.notEqual((await anrufIn(callId)).failureReason, GRUND);
  assert.ok((await anrufIn(callId)).failureReason);
});

test("3365-Db: Wiedergabe scheitert, EL-Wahl gelingt -> nur Logzeile vorspann_nicht_abgespielt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  attrappe.steuerung.wiedergabeFehler = true;
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  delete attrappe.steuerung.wiedergabeFehler;
  assert.equal(vorkommen(srv.stdout, wiedergabeFehlerLog(callId)), EINMAL);
  assert.equal(vorkommen(srv.stdout, elFehlerLog(callId)), NIE);
});

test("3365-Dc: Wiedergabe und EL-Wahl scheitern -> beide Logzeilen je einmal, ein Vermerk, Angerufener aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  attrappe.steuerung.wiedergabeFehler = true;
  const callId = await mitElFehler(async () => {
    const id = await anrufUndAnnahme();
    await warteAuf(t, async () => (await anrufIn(id)).failureReason === GRUND);
    await warteAuf(t, () => aktionen(attrappe, calleeVon(id), "hangup").length === EINMAL);
    return id;
  });
  delete attrappe.steuerung.wiedergabeFehler;
  assert.equal(vorkommen(srv.stdout, wiedergabeFehlerLog(callId)), EINMAL);
  assert.equal(vorkommen(srv.stdout, elFehlerLog(callId)), EINMAL);
});

const abgerechnet = async (callId) => Boolean((await anrufIn(callId)).billedAt);
const logZeileMit = (callId, aktion) => `[el-vorspann] ${aktion} fehlgeschlagen call=${callId}:`;

async function elLegtAufBeiGesperrtemSpeicher(t, erwarteterFehler) {
  const { attrappe, srv } = umgebung;
  let oeffne;
  attrappe.steuerung.auflegTor = new Promise((resolve) => (oeffne = resolve));
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  await fuehreAus(SPEICHER_SPERREN_SQL);
  try {
    await sende(callId, "call.hangup", elVon(callId));
    await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "hangup").length === EINMAL);
    if (erwarteterFehler) await warteAuf(t, () => srv.stdout.includes(logZeileMit(callId, erwarteterFehler)));
  } finally {
    await fuehreAus(SPEICHER_FREIGEBEN_SQL);
    oeffne();
    delete attrappe.steuerung.auflegTor;
  }
  return callId;
}

test("3365-V3: EL-Bein legt vor der Bruecke auf, Vermerk scheitert -> Fehler vermerk im Log, Angerufener aufgelegt, einmal abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = umgebung;
  const callId = await elLegtAufBeiGesperrtemSpeicher(t, "vermerk");
  await warteAuf(t, () => abgerechnet(callId));
  assert.equal(vorkommen(srv.stdout, logZeileMit(callId, "vermerk")), EINMAL);
  assert.equal(aktionen(umgebung.attrappe, calleeVon(callId), "hangup").length, EINMAL);
});

test("3365-V4: EL-Bein legt vor der Bruecke auf, Speichern des Endes scheitert -> Fehler ende im Log, Angerufener trotzdem aufgelegt, einmal abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = umgebung;
  const callId = await elLegtAufBeiGesperrtemSpeicher(t);
  assert.equal(vorkommen(srv.stdout, logZeileMit(callId, "ende")), EINMAL);
  await warteAuf(t, () => abgerechnet(callId));
  assert.equal(vorkommen(srv.stdout, `[el-vorspann] ereignis fehlgeschlagen call=${callId}:`), NIE);
});

test("3365-V5: Angerufener legt nach der Bruecke auf -> kein Vermerk, EL-Bein aufgelegt, einmal abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)));
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", elVon(callId));
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "bridge").length === EINMAL);
  await sende(callId, "call.hangup");
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  await warteAuf(t, () => abgerechnet(callId));
  assert.ok(!srv.stdout.includes(elFehlerLog(callId)));
  assert.ok(!srv.stdout.includes(logZeileMit(callId, "vermerk")));
});

const verarbeitet6579 = (callId, name) => vorkommen(umgebung.srv.stdout, `[vorspann] verarbeitet ${JSON.stringify({ callId, ereignis: name })}`);
const gewaehlt = () => umgebung.attrappe.anfragen.filter((anfrage) => anfrage.path === "/v2/calls");

async function brichAb(callId) {
  const abbruch = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, HTTP_OK);
  assert.equal((await anrufIn(callId)).status, "cancelled");
}

test("6579: Abbruch waehrend der Synthese -> Hermes waehlt nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  let oeffne;
  attrappe.steuerung.syntheseTor = new Promise((resolve) => (oeffne = resolve));
  const antwort = neuerAnruf();
  await warteAuf(t, () => attrappe.anfragen.some((anfrage) => anfrage.path.startsWith("/v1/text-to-speech/")));
  const [{ id: callId }] = (await speicher()).calls;
  await brichAb(callId);
  oeffne();
  await antwort;
  await warteAuf(t, () => srv.stdout.includes(`[el-vorspann] rueckfall grund=abgebrochen_vor_wahl call=${callId}`));
  assert.equal(gewaehlt().length, NIE);
});

test("6579: Abheben und Auflegen nach dem Abbruch -> kein Vorspann, kein EL-Bein, kein Fehlergrund", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await neuerAnruf();
  await brichAb(callId);
  await sendeAngenommen(callId);
  await warteAuf(t, () => verarbeitet6579(callId, "abgehoben") === EINMAL);
  assert.equal(aktionen(attrappe, calleeVon(callId), "playback_start").length, NIE);
  assert.equal(gewaehlt().length, EINMAL);
  await sende(callId, "call.hangup");
  await warteAuf(t, () => verarbeitet6579(callId, "aufgelegt") === EINMAL);
  assert.equal((await anrufIn(callId)).failureReason ?? null, null);
  assert.equal((await anrufIn(callId)).status, "cancelled");
});

test("6579: Anruf endet waehrend der gelingenden EL-Wahl -> EL-Bein aufgelegt, danach keine Bruecke", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  let oeffne;
  attrappe.steuerung.elTorGelingt = new Promise((resolve) => (oeffne = resolve));
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => gewaehlt().some(istEl));
  await brichAb(callId);
  oeffne();
  await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  await warteAuf(t, () => verarbeitet6579(callId, "abgehoben") === EINMAL);
  await sende(callId, "call.playback.ended");
  await warteAuf(t, () => verarbeitet6579(callId, "wiedergabe_ende") === EINMAL);
  await sende(callId, "call.answered", elVon(callId));
  await warteAuf(t, () => verarbeitet6579(callId, "abgehoben") === ZWEIMAL);
  delete attrappe.steuerung.elTorGelingt;
  assert.equal(aktionen(attrappe, calleeVon(callId), "bridge").length, NIE);
});
