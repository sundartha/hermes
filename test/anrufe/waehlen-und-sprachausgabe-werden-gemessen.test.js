import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { labelNamen, messungenVon } from "../gemeinsam/anbieter-messung-export.mjs";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { alleUhrenAnhalten, zeitVergeht } from "../helpers/test-uhr.js";
import { TELNYX_TEST_OWNER_NUMBER, mcpPost, readToolResult, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon, hebeAb, makeTelnyxSigner, neueAnrufNummer, vorspannUmgebung } from "./el-bein-attrappe.js";

const FRIST = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERFUEGBAR = 503;
const TTS_PFAD = "/v1/text-to-speech/";
const WAHL_PFAD = "/v2/calls";
const AUDIO_STUECK = Buffer.alloc(100_000, 1);
const ANTWORTZEIT_MS = 300;
const NACH_ABLAUF_DER_WAHLFRIST_MS = 10_000;
const AUFTRAG = "Termin am Donnerstag vereinbaren";
const FEHLERTEXT = "abgelehnt fuer Konto Mustermann";
const WAEHLEN = { anbieter: "telnyx", vorgang: "anruf-waehlen" };
const SPRACHAUSGABE = { anbieter: "elevenlabs", vorgang: "sprachausgabe" };

const umgebung = {};
const anbieter = { ereignisse: new EventEmitter(), sprachanfragen: [], wahlen: [], sprich: null, waehle: null };

function json(res, status, koerper) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(koerper));
}

const lehneAb = (status) => (res) => json(res, status, { errors: [{ code: "10000", title: FEHLERTEXT }], detail: FEHLERTEXT });

function sprichSofort(res) {
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.end(Buffer.concat([AUDIO_STUECK, AUDIO_STUECK]));
}

function nimmWahlAn(res, befehl) {
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  json(res, HTTP_OK, { data: { call_control_id: (befehl.endsWith("-el") ? elVon : calleeVon)(callId), result: "ok" } });
}

function beantworte(req, res, roh) {
  if (req.url.startsWith(TTS_PFAD)) {
    anbieter.sprachanfragen.push(res);
    anbieter.sprich(res);
  } else if (req.url === WAHL_PFAD) {
    const befehl = JSON.parse(roh).command_id;
    anbieter.wahlen.push({ res, befehl });
    anbieter.waehle(res, befehl);
  } else json(res, HTTP_OK, { data: { result: "ok" } });
  anbieter.ereignisse.emit("aenderung", "anbieter");
}

const starteAnbieter = () =>
  starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => beantworte(req, res, roh));
  });

before(async () => {
  umgebung.attrappe = await starteAnbieter();
  umgebung.empfaenger = await startEmpfaenger();
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "9280" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      METRIKEN_OTLP_URL: umgebung.empfaenger.url,
      METRIKEN_OTLP_BENUTZER: "123456",
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
    },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  await alleUhrenAnhalten(umgebung.srv);
}, FRIST);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
  await umgebung.empfaenger?.stop();
}, FRIST);

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [anbieter.ereignisse, umgebung.empfaenger.ereignisse]);

async function frischeExporte(t) {
  const { exporte } = umgebung.empfaenger;
  const bisher = exporte.length;
  const VOLLSTAENDIG_NACH = 2;
  await warteAuf(t, () => exporte.length >= bisher + VOLLSTAENDIG_NACH);
  return exporte;
}

async function messwerte(t) {
  const exporte = await frischeExporte(t);
  return { waehlen: messungenVon(exporte, WAEHLEN), sprachausgabe: messungenVon(exporte, SPRACHAUSGABE) };
}

function zuwachs(vorher, nachher) {
  const ergebnisse = Object.entries(nachher.aufrufe).map(([ergebnis, wert]) => [ergebnis, wert - (vorher.aufrufe[ergebnis] ?? 0)]);
  return {
    aufrufe: Object.fromEntries(ergebnisse.filter(([, wert]) => wert !== 0)),
    dauern: nachher.dauern - vorher.dauern,
    dauerMs: nachher.dauerMs - vorher.dauerMs,
  };
}

async function rufeAn(ziel) {
  const argumente = { to: ziel, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), language: "de" };
  return readToolResult(await mcpPost(`${umgebung.srv.localUrl}/mcp`, null, toolCall("place_call", argumente)));
}

const anrufZu = async (ziel) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((anruf) => anruf.to === ziel);
};

test("Startet ein Kunde einen Anruf, meldet Hermes die Dauer der Sprachausgabe bei ElevenLabs und jedes Waehlen bei Telnyx, ohne Nummer und Text", FRIST, async (t) => {
  const { srv, signer, empfaenger } = umgebung;
  const ziel = neueAnrufNummer(0);
  anbieter.sprich = (res) => {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    res.write(AUDIO_STUECK);
  };
  anbieter.waehle = () => {};
  const antwort = rufeAn(ziel);
  await warteAuf(t, () => anbieter.sprachanfragen.length === 1);
  await zeitVergeht(srv, ANTWORTZEIT_MS);
  anbieter.sprachanfragen[0].end(AUDIO_STUECK);
  await warteAuf(t, () => anbieter.wahlen.length === 1);
  await zeitVergeht(srv, ANTWORTZEIT_MS);
  anbieter.waehle = nimmWahlAn;
  nimmWahlAn(anbieter.wahlen[0].res, anbieter.wahlen[0].befehl);
  const ergebnis = await antwort;
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));

  const nachStart = await messwerte(t);
  assert.deepEqual(nachStart.sprachausgabe.aufrufe, { ok: 1 }, "eine Sprachausgabe bei ElevenLabs ist gemeldet");
  assert.equal(nachStart.sprachausgabe.dauern, 1);
  assert.ok(nachStart.sprachausgabe.dauerMs >= ANTWORTZEIT_MS, `Sprachausgabe dauerte mindestens ${ANTWORTZEIT_MS} ms, gemeldet: ${nachStart.sprachausgabe.dauerMs}`);
  assert.deepEqual(nachStart.waehlen.aufrufe, { ok: 1 }, "ein Waehlen bei Telnyx ist gemeldet");
  assert.equal(nachStart.waehlen.dauern, 1);
  assert.ok(nachStart.waehlen.dauerMs >= ANTWORTZEIT_MS, `Waehlen dauerte mindestens ${ANTWORTZEIT_MS} ms, gemeldet: ${nachStart.waehlen.dauerMs}`);

  const { id: callId } = await anrufZu(ziel);
  assert.equal((await hebeAb(srv, signer, callId)).status, HTTP_OK);
  await warteAuf(t, () => anbieter.wahlen.length === 2);
  await warteAuf(t, () => messungenVon(empfaenger.exporte, WAEHLEN).aufrufe.ok === 2);
  assert.deepEqual((await messwerte(t)).waehlen.aufrufe, { ok: 2 }, "auch das Waehlen zum Sprachagenten zaehlt");

  const exporte = await frischeExporte(t);
  assert.deepEqual(labelNamen(exporte), { aufrufe: ["anbieter", "ergebnis", "vorgang"], dauer: ["anbieter", "vorgang"] });
  const roh = JSON.stringify(exporte);
  for (const verboten of [ziel, ziel.slice(1), AUFTRAG, callId]) assert.ok(!roh.includes(verboten), `steht im Export: ${verboten}`);
});

const ABGELEHNTE_WAHLEN = [
  { fall: "lehnt Telnyx das Waehlen mit 429 ab", waehle: lehneAb(HTTP_ZU_VIELE), ergebnis: "429", grund: "at-capacity:start-429" },
  { fall: "lehnt Telnyx das Waehlen mit 503 ab", waehle: lehneAb(HTTP_NICHT_VERFUEGBAR), ergebnis: "fehler", grund: "result-unknown:start-503" },
  { fall: "bricht Telnyx die Verbindung beim Waehlen ab", waehle: (res) => res.destroy(), ergebnis: "fehler", grund: "result-unknown:start-no-status" },
  { fall: "antwortet Telnyx nicht auf das Waehlen", waehle: () => {}, wartenMs: NACH_ABLAUF_DER_WAHLFRIST_MS, ergebnis: "zeitueberschreitung", grund: "result-unknown:start-no-status" },
];

for (const [stelle, { fall, waehle, wartenMs, ergebnis, grund }] of ABGELEHNTE_WAHLEN.entries()) {
  test(`${fall}, zaehlt das Waehlen einmal als ${ergebnis} und der Anruf endet mit ${grund}`, FRIST, async (t) => {
    const ziel = neueAnrufNummer(stelle + 1);
    anbieter.sprich = sprichSofort;
    anbieter.waehle = waehle;
    const vorher = await messwerte(t);
    const bisherGewaehlt = anbieter.wahlen.length;
    const antwort = rufeAn(ziel);
    await warteAuf(t, () => anbieter.wahlen.length === bisherGewaehlt + 1);
    if (wartenMs) await zeitVergeht(umgebung.srv, wartenMs);
    assert.equal((await antwort).isError, true, "der Kunde erfaehrt, dass der Anruf nicht zustande kam");
    const anruf = await anrufZu(ziel);
    assert.equal(anruf.status, "failed");
    assert.equal(anruf.failureReason, grund);
    const nachher = await messwerte(t);
    const gewaehlt = zuwachs(vorher.waehlen, nachher.waehlen);
    assert.deepEqual(gewaehlt.aufrufe, { [ergebnis]: 1 });
    assert.equal(gewaehlt.dauern, 1);
    assert.ok(!JSON.stringify(umgebung.empfaenger.exporte).includes(FEHLERTEXT), "der Fehlertext von Telnyx steht nicht im Export");
  });
}

test("Drosselt ElevenLabs die Ansage mit 429, zaehlt die Sprachausgabe einmal als 429 und Hermes waehlt nicht", FRIST, async (t) => {
  const ziel = neueAnrufNummer(ABGELEHNTE_WAHLEN.length + 1);
  anbieter.sprich = lehneAb(HTTP_ZU_VIELE);
  anbieter.waehle = nimmWahlAn;
  const vorher = await messwerte(t);
  const bisherGewaehlt = anbieter.wahlen.length;
  assert.equal((await rufeAn(ziel)).isError, true);
  assert.equal((await anrufZu(ziel)).failureReason, "not-placed:tts_fehler");
  assert.equal(anbieter.wahlen.length, bisherGewaehlt);
  const nachher = await messwerte(t);
  assert.deepEqual(zuwachs(vorher.sprachausgabe, nachher.sprachausgabe).aufrufe, { 429: 1 });
  assert.deepEqual(zuwachs(vorher.waehlen, nachher.waehlen).aufrufe, {});
});
