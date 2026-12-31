import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_KONFLIKT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const MS_JE_S = 1000;
const SYNTHESE_FRIST_MS = 5000;
const EINMAL = 1;
const NUMMER_PRAEFIX = "+4915112391";
const AUDIO_BYTES = 200_000;
const ERSTES_PAKET_BYTES = 1_000;
const KENNUNG = "ob-3365-grenzfall";
const GRUND = "el_uebergabe_gescheitert";
const vermerkDerUebergabe = (callId) => ({
  tabelle: "call",
  bei: "UPDATE",
  wenn: `NEW.id = '${callId}' AND NEW.status = 'active' AND (NEW.el_fallback_at IS DISTINCT FROM OLD.el_fallback_at OR NEW.failure_reason IS DISTINCT FROM OLD.failure_reason)`,
});
const GEBUCHTE_MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const NIE = 0;
const WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS = "60000";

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

function beantworteFehler({ req, res }, anfrage, steuerung) {
  const elWahl = req.url === "/v2/calls" && istEl(anfrage);
  if (elWahl && steuerung.elFehler) fehler(res, HTTP_UNPROCESSABLE);
  else if (steuerung.wiedergabeFehler && req.url.endsWith("/actions/playback_start")) fehler(res, HTTP_SERVER_FEHLER);
  else if (elWahl && steuerung.elTorOffen) steuerung.elTorOffen.then(() => fehler(res, HTTP_UNPROCESSABLE));
  else return false;
  return true;
}

function beantworteNachTor({ req, res }, anfrage, steuerung) {
  const tor = req.url === "/v2/calls" && istEl(anfrage) ? steuerung.elTorGelingt : undefined;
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
let testUhrMs = nowSeconds() * MS_JE_S;

before(async () => {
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
    AUFLEGEN_ERNEUT_MS: WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS,
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
  };
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed: seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }) });
  await umgebung.srv.uhr.stellen(new Date(testUhrMs).toISOString());
}, GRENZE);

afterEach(() => {
  for (const schalter of Object.keys(umgebung.attrappe.steuerung)) delete umgebung.attrappe.steuerung[schalter];
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
}, GRENZE);

let zaehler = 0;
const speicher = () => umgebung.srv.leseSpeicher();
const anrufIn = async (id) => (await speicher()).calls.find((eintrag) => eintrag.id === id);
const elBeinGespeichert = (t, callId) => warteAuf(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));


function sendeAngenommen(callId) {
  const roh = JSON.stringify({ data: { id: `evt-grenzfall-${(zaehler += EINMAL)}`, event_type: "call.answered", payload: { call_control_id: calleeVon(callId) } } });
  const zeit = String(Math.floor(testUhrMs / MS_JE_S));
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

const naechsteNummer = () => `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`;
const gibLeitungenFruehererFaelleFrei = () => umgebung.srv.sql("DELETE FROM leitungsplatz");

async function stelleAnruf(nummer) {
  await gibLeitungenFruehererFaelleFrei();
  return abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: nummer, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
}

async function neuerAnruf() {
  const antwort = await stelleAnruf(naechsteNummer());
  const { callId } = await antwort.json();
  return callId;
}

const gewaehlt = (callId) => umgebung.attrappe.anfragen.filter((anfrage) => anfrage.path === "/v2/calls" && anfrage.roh.includes(callId));
const istSynthese = (anfrage) => anfrage.path.startsWith("/v1/text-to-speech/");
const syntheseAnfragen = () => umgebung.attrappe.anfragen.filter(istSynthese);

async function stelleVor(ms) {
  await uhrVorstellen(umgebung.srv, ms);
  testUhrMs += ms;
}

async function anrufInDerSynthese(t) {
  const nummer = naechsteNummer();
  const vorher = syntheseAnfragen().length;
  const antwort = stelleAnruf(nummer);
  await warteAuf(t, () => syntheseAnfragen().length === vorher + EINMAL);
  const { calls } = await speicher();
  const { id: callId } = calls.find((eintrag) => eintrag.to === nummer);
  return { callId, antwort };
}

test("3365-G0: Synthese haengt bis zur TTS-Frist -> Anfrage wird mit tts_frist beantwortet, Hermes waehlt nicht", GRENZE, async (t) => {
  umgebung.attrappe.steuerung.synthesseHaengt = true;
  const { callId, antwort } = await anrufInDerSynthese(t);
  await stelleVor(SYNTHESE_FRIST_MS);
  const beantwortet = await antwort;
  assert.equal(beantwortet.status, HTTP_KONFLIKT);
  const { callId: gemeldet, grund } = await beantwortet.json();
  assert.deepEqual({ gemeldet, grund }, { gemeldet: callId, grund: "tts_frist" });
  assert.equal((await anrufIn(callId)).status, "failed");
  assert.equal(gewaehlt(callId).length, NIE);
});

test("3365-G1: scheitert die Wiedergabe, waehrend die Leitung zu ElevenLabs steht, legt Hermes beide Leitungen je einmal auf, und das folgende Auflegen von ElevenLabs gilt nicht als gescheiterte Uebergabe", GRENZE, async () => {
  umgebung.attrappe.steuerung.wiedergabeFehler = true;
  const callId = await neuerAnruf();
  await sendeAngenommen(callId);
  await umgebung.srv.hintergrund.abwarten();
  await sende(callId, "call.hangup", elVon(callId));
  await umgebung.srv.hintergrund.abwarten();
  const { failureReason, elFallbackAt } = await anrufIn(callId);
  assert.deepEqual({ failureReason, elFallbackAt }, { failureReason: "vorspann_nicht_abgespielt", elFallbackAt: null });
  assert.deepEqual(befehle(callId), { angerufenerAufgelegt: EINMAL, elevenLabsAufgelegt: EINMAL, verbunden: NIE });
});

test("3365-G2: bricht der Kunde ab und scheitert danach die Wahl zu ElevenLabs, bleibt der Anruf abgebrochen ohne Fehlergrund, und der Angerufene ist aufgelegt", GRENZE, async (t) => {
  const { attrappe, srv } = umgebung;
  let oeffne;
  attrappe.steuerung.elTorOffen = new Promise((resolve) => (oeffne = resolve));
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => gewaehlt(callId).some(istEl));
  await brichAb(callId);
  oeffne();
  await srv.hintergrund.abwarten();
  const { status, failureReason, elFallbackAt } = await anrufIn(callId);
  assert.deepEqual({ status, failureReason: failureReason ?? null, elFallbackAt }, { status: "cancelled", failureReason: null, elFallbackAt: null });
  assert.deepEqual(befehle(callId), NUR_ANGERUFENER_AUFGELEGT);
});

const anrufUndAnnahme = async () => {
  const callId = await neuerAnruf();
  await sendeAngenommen(callId);
  return callId;
};

function sende(callId, typ, bein = calleeVon(callId)) {
  const roh = JSON.stringify({ data: { id: `evt-grenzfall-${(zaehler += EINMAL)}`, event_type: typ, payload: { call_control_id: bein, status: "completed" } } });
  const zeit = String(Math.floor(testUhrMs / MS_JE_S));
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

const befehle = (callId) => ({
  angerufenerAufgelegt: aktionen(umgebung.attrappe, calleeVon(callId), "hangup").length,
  elevenLabsAufgelegt: aktionen(umgebung.attrappe, elVon(callId), "hangup").length,
  verbunden: aktionen(umgebung.attrappe, calleeVon(callId), "bridge").length,
});
const NUR_ANGERUFENER_AUFGELEGT = { angerufenerAufgelegt: EINMAL, elevenLabsAufgelegt: NIE, verbunden: NIE };

async function hebeAbBeiElFehler(callId) {
  await mitElFehler(async () => {
    assert.equal((await sendeAngenommen(callId)).status, HTTP_OK);
    await umgebung.srv.hintergrund.abwarten();
  });
}

test("3365-A1: scheitert die Wahl zu ElevenLabs, stehen Grund und Zeitpunkt am Anruf, und der Angerufene wird einmal aufgelegt, ohne Bruecke", GRENZE, async () => {
  const callId = await neuerAnruf();
  await hebeAbBeiElFehler(callId);
  const { failureReason, elFallbackAt } = await anrufIn(callId);
  assert.deepEqual({ failureReason, elFallbackAt }, { failureReason: GRUND, elFallbackAt: new Date(testUhrMs).toISOString() });
  assert.deepEqual(befehle(callId), NUR_ANGERUFENER_AUFGELEGT);
});

test("3365-A5: scheitert die Wahl zu ElevenLabs und laesst sich das nicht am Anruf vermerken, wird der Angerufene trotzdem einmal aufgelegt, ohne Bruecke", GRENZE, async (t) => {
  const callId = await neuerAnruf();
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, vermerkDerUebergabe(callId));
  await hebeAbBeiElFehler(callId);
  await stoerung.beheben();
  assert.deepEqual(befehle(callId), NUR_ANGERUFENER_AUFGELEGT);
});

test("3365-C1: legt der Angerufene nach der Verbindung auf, ist der Anruf abgeschlossen, und der Kunde liest nicht, er sei nicht zustande gekommen", GRENZE, async () => {
  const { srv } = umgebung;
  const callId = await anrufUndAnnahme();
  await srv.hintergrund.abwarten();
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", elVon(callId));
  await srv.hintergrund.abwarten();
  assert.equal(befehle(callId).verbunden, EINMAL);
  await sende(callId, "call.hangup");
  await srv.hintergrund.abwarten();
  const { status, elFallbackAt } = await anrufIn(callId);
  assert.deepEqual({ status, elFallbackAt }, { status: "completed", elFallbackAt: null });
  assert.ok(!(await benachrichtigungen(callId)).includes("Call did not connect"), "der Angerufene war verbunden, also darf der Kunde nicht lesen, der Anruf sei nicht zustande gekommen");
});

test("3365-Dc: scheitern Wiedergabe und Wahl zu ElevenLabs, steht die gescheiterte Uebergabe als Grund am Anruf, und der Angerufene wird einmal aufgelegt", GRENZE, async () => {
  umgebung.attrappe.steuerung.wiedergabeFehler = true;
  const callId = await neuerAnruf();
  await hebeAbBeiElFehler(callId);
  assert.equal((await anrufIn(callId)).failureReason, GRUND);
  assert.deepEqual(befehle(callId), NUR_ANGERUFENER_AUFGELEGT);
});


async function gebuchteMinuten(callId) {
  const { rows } = await umgebung.srv.sql(GEBUCHTE_MINUTEN_SQL, [callId]);
  return rows.map(({ minuten }) => minuten);
}

test("3365-V3: legt ElevenLabs vor der Bruecke auf und laesst sich das nicht am Anruf vermerken, wird der Angerufene trotzdem einmal aufgelegt und die Minute einmal gebucht", GRENZE, async (t) => {
  const { srv } = umgebung;
  const callId = await anrufUndAnnahme();
  await elBeinGespeichert(t, callId);
  await srv.hintergrund.abwarten();
  await stelleVor(MS_JE_S);
  const stoerung = await stoereDatenbank(t, srv.sql, vermerkDerUebergabe(callId));
  await sende(callId, "call.hangup", elVon(callId));
  await srv.hintergrund.abwarten();
  await stoerung.beheben();
  assert.deepEqual(befehle(callId), NUR_ANGERUFENER_AUFGELEGT);
  assert.deepEqual(await gebuchteMinuten(callId), [1]);
});

async function brichAb(callId) {
  const abbruch = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, HTTP_OK);
  assert.equal((await anrufIn(callId)).status, "cancelled");
}

test("6579: hebt der Angerufene nach dem Abbruch ab und legt auf, spielt Hermes nichts ab, waehlt ElevenLabs nicht, legt ein beendetes Gespraech nicht noch einmal auf, und der Anruf bleibt abgebrochen ohne Fehlergrund", GRENZE, async () => {
  const { attrappe, srv } = umgebung;
  const callId = await neuerAnruf();
  await brichAb(callId);
  await sendeAngenommen(callId);
  await srv.hintergrund.abwarten();
  assert.equal(aktionen(attrappe, calleeVon(callId), "playback_start").length, NIE);
  assert.equal(gewaehlt(callId).length, EINMAL);
  const vorDemAuflegen = befehle(callId);
  await sende(callId, "call.hangup");
  await srv.hintergrund.abwarten();
  assert.deepEqual(befehle(callId), vorDemAuflegen, "ein beendetes Gespräch wird nicht noch einmal aufgelegt");
  const { status, failureReason } = await anrufIn(callId);
  assert.deepEqual({ status, failureReason: failureReason ?? null }, { status: "cancelled", failureReason: null });
});

test("6579: endet der Anruf, waehrend die Wahl zu ElevenLabs laeuft und dann gelingt, wird die Leitung zu ElevenLabs aufgelegt und nie verbunden", GRENZE, async (t) => {
  const { attrappe, srv } = umgebung;
  let oeffne;
  attrappe.steuerung.elTorGelingt = new Promise((resolve) => (oeffne = resolve));
  const callId = await anrufUndAnnahme();
  await warteAuf(t, () => gewaehlt(callId).some(istEl));
  await brichAb(callId);
  oeffne();
  await srv.hintergrund.abwarten();
  assert.deepEqual(befehle(callId), { angerufenerAufgelegt: EINMAL, elevenLabsAufgelegt: EINMAL, verbunden: NIE });
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", elVon(callId));
  await srv.hintergrund.abwarten();
  assert.equal(befehle(callId).verbunden, NIE);
});
