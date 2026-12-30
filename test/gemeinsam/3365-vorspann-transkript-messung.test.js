import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import { OWNER_TEST_FIRST_NAME, VORSPANN_MESS_UHR_SCHRITT_MS, makeTelnyxSigner, nowSeconds, seedState, vorspannMessUhrUmgebung } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { calleeVon, elVon, meldePfad } from "../anrufe/el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "./vorspann-fahrzeug.js";

const MANDANTEN_ANZAHL = 5;
const HTTP_OK = 200;
const MESSWERTE_HOECHSTENS = 20;
const EINMAL = 1;
const AUDIO_BYTES = 200_000;
const FERTIG = "completed";
const ZEITGRENZE_MS = 120_000;

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const warteAufSpeicher = (t, pruefe) => warteAuf(t, async () => pruefe(await umgebung.srv.leseSpeicher()));
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const aufleger = (attrappe, callId) => [aktionen(attrappe, calleeVon(callId), "hangup").length, aktionen(attrappe, elVon(callId), "hangup").length];
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge");

function beantworte({ req, res }, anfrage) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-3b", result: "ok" } }));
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

const umgebung = {};

before(async () => {
  umgebung.mandanten = vorspannMandanten({ kennung: "transkript", anzahl: MANDANTEN_ANZAHL, angaben: { ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME } });
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_3365_h3b"),
    ...umgebung.mandanten.env,
    ...vorspannMessUhrUmgebung(),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365_3b",
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_3b",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
  };
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed: seedState(umgebung.mandanten.saat) });
});

beforeEach(() => {
  umgebung.mandant = umgebung.mandanten.naechster();
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

let zaehler = 0;
const server = () => umgebung.srv;
const anrufAus = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);
const anrufIn = async (id) => anrufAus(await server().leseSpeicher(), id);
const sprachAnfragen = (ab) => anfragenDerAttrappe().slice(ab).filter((anfrage) => anfrage.path.startsWith("/v1/text-to-speech/"));
const anfragenDerAttrappe = () => umgebung.attrappe.anfragen;
const log = (zeile) => server().stdout.includes(zeile);
const gemessen = (messung, callId) => new RegExp(`\\[el-vorspann\\] ${messung} ms_seit_\\w+=\\d+ call=${callId}`).test(server().stdout);

function sende(callId, typ, { bein = calleeVon(callId), status } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-3b-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}${meldePfad(callId, bein)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}
const wiedergabeEnde = (callId, status = FERTIG) => sende(callId, "call.playback.ended", { status });
const elAngenommen = (callId) => sende(callId, "call.answered", { bein: elVon(callId) });
const elBeinGespeichert = (t, callId) => warteAufSpeicher(t, (stand) => anrufAus(stand, callId).elCallControlId === elVon(callId));

async function waehleAnruf() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...umgebung.mandant.kopf },
    body: JSON.stringify({ to: `+4915112390${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Der Anruf wurde nicht angenommen: ${text}`);
  return JSON.parse(text).callId;
}

async function angenommenerAnruf(t) {
  const callId = await waehleAnruf();
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await warteAuf(t, () => aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await warteAuf(t, () => umgebung.attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && koerper(anfrage).command_id === `vorspann-${callId}-el`));
  return callId;
}

test("3365-K22: Messzeilen mit Abstand seit Abheben und seit Vorspann-Ende, je Anruf mit Kennung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await warteAuf(t, () => gemessen("playback_start", callId));
  await wiedergabeEnde(callId);
  await elAngenommen(callId);
  await warteAuf(t, () => bruecken(umgebung.attrappe, callId).length === EINMAL);
  await warteAuf(t, () => gemessen("bridge", callId));
  const werte = [...server().stdout.matchAll(new RegExp(`\\[el-vorspann\\] (playback_start|el_angenommen|bridge) ms_seit_\\w+=(\\d+) call=${callId}`, "g"))];
  assert.deepEqual(werte.map((treffer) => treffer[1]).sort(), ["bridge", "el_angenommen", "playback_start"]);
  for (const treffer of werte) {
    assert.equal(Number(treffer[2]) % VORSPANN_MESS_UHR_SCHRITT_MS, 0, `Messwert ${treffer[2]}`);
    assert.ok(Number(treffer[2]) > 0 && Number(treffer[2]) <= MESSWERTE_HOECHSTENS * VORSPANN_MESS_UHR_SCHRITT_MS, `Messwert ${treffer[2]}`);
  }
  assert.match(server().stdout, new RegExp(`el_angenommen ms_seit_abheben=\\d+ call=${callId}`));
});

test("3365-K22: zweites call.answered des EL-Beins -> el_angenommen wird nur einmal gemessen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await elAngenommen(callId);
  await warteAuf(t, () => gemessen("el_angenommen", callId));
  await elAngenommen(callId);
  await angenommenerAnruf(t);
  const messungen = server().stdout.split("\n").filter((zeile) => zeile.includes("el_angenommen ms_seit_abheben=") && zeile.endsWith(` call=${callId}`));
  assert.equal(messungen.length, EINMAL);
});

test("3365-K15: abgespielter Vorspann steht als erste Agent-Zeile im Transkript, Logzeile offenlegung_abgespielt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const davor = anfragenDerAttrappe().length;
  const callId = await angenommenerAnruf(t);
  assert.equal((await anrufIn(callId)).transcript.length, 0);
  assert.ok(!log(`offenlegung_abgespielt call=${callId}`));
  await wiedergabeEnde(callId);
  await warteAufSpeicher(t, (stand) => anrufAus(stand, callId).transcript.length === EINMAL);
  const [zeile] = (await anrufIn(callId)).transcript;
  assert.equal(zeile.role, "agent");
  const gesprochen = sprachAnfragen(davor);
  assert.equal(gesprochen.length, EINMAL);
  assert.ok(zeile.text.length > 0);
  assert.equal(zeile.text, koerper(gesprochen[0]).text);
  await warteAuf(t, () => log(`[el-vorspann] offenlegung_abgespielt call=${callId}`));
  await wiedergabeEnde(callId);
  await angenommenerAnruf(t);
  assert.equal((await anrufIn(callId)).transcript.length, EINMAL);
});

test("3365-K15: nicht vollstaendig abgespielter Vorspann steht nicht im Transkript", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await elBeinGespeichert(t, callId);
  await wiedergabeEnde(callId, "file_not_found");
  await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  assert.equal((await anrufIn(callId)).transcript.length, 0);
  assert.ok(!log(`offenlegung_abgespielt call=${callId}`));
});

test("3365-K15: Wiedergabe-Ende nach dem Abbruch -> weder Transkriptzeile noch Logzeile offenlegung_abgespielt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await elBeinGespeichert(t, callId);
  await wiedergabeEnde(callId, "file_not_found");
  await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  await wiedergabeEnde(callId);
  await angenommenerAnruf(t);
  assert.equal((await anrufIn(callId)).transcript.length, 0);
  assert.ok(!log(`offenlegung_abgespielt call=${callId}`));
});
