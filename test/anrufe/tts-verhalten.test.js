import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";

import { FAKE_FIRST_CHUNK, FAKE_REST_CHUNK } from "../helpers/fake-tts-stream.mjs";
import { TELNYX_TEST_SIGNATURE_HEADERS, seedWithTelnyxNumber, postTelnyxIncoming, postElRueckfall } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { playTtsEnv } from "../gemeinsam/play-tts-server.mjs";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 503;
const DETAIL_GRENZE = 300;
const GRENZE = { timeout: 120_000 };
const ERSTES_PAKET_FRIST_MS = 2_000;
const AUSGABEFORMAT = "mp3_22050_32";
const FAKE_MP3 = Buffer.concat([Buffer.from(FAKE_FIRST_CHUNK), Buffer.from(FAKE_REST_CHUNK)]);
const TOKEN_IM_PLAY = /<Play>https:\/\/[^<]*\/voice\/tts\/([^<]+)<\/Play>/;

const umgebung = {};

async function startAnbieter() {
  const ereignisse = new EventEmitter();
  const anbieter = { aufrufe: [], ereignisse, antworte: undefined };
  const server = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      const aufruf = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: JSON.parse(Buffer.concat(teile).toString("utf8")),
        getrennt: false,
      };
      res.once("close", () => {
        aufruf.getrennt = true;
        ereignisse.emit("aenderung", "getrennt");
      });
      anbieter.aufrufe.push(aufruf);
      ereignisse.emit("aenderung", "aufruf");
      anbieter.antworte(res);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  anbieter.url = `http://127.0.0.1:${server.address().port}`;
  anbieter.close = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return anbieter;
}

before(async () => {
  umgebung.anbieter = await startAnbieter();
  umgebung.srv = await starteHermesAufTestdatenbank({
    seed: seedWithTelnyxNumber(),
    env: {
      ...playTtsEnv(umgebung.anbieter.url),
      ELEVENLABS_OUTPUT_FORMAT: AUSGABEFORMAT,
      ELEVENLABS_SYNTH_TIMEOUT_MS: String(ERSTES_PAKET_FRIST_MS),
    },
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.anbieter?.close();
}, GRENZE);

const vollstaendig = (contentType) => (res) => {
  if (contentType) res.setHeader("content-type", contentType);
  res.write(Buffer.from(FAKE_FIRST_CHUNK));
  res.end(Buffer.from(FAKE_REST_CHUNK));
};

async function anrufBeenden(t, { callId, callSid }) {
  const { srv } = umgebung;
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: callSid, CallStatus: "completed" }),
  });
  assert.equal(res.status, HTTP_OK);
  await srv.warteBis(t, async () => (await srv.sql("SELECT 1 FROM leitungsplatz WHERE call_id = $1", [callId])).rows.length === 0);
}

async function angenommenerAnruf(t, callSid) {
  const { srv } = umgebung;
  const res = await postTelnyxIncoming(srv, { callSid });
  assert.equal(res.status, HTTP_OK);
  const texml = await res.text();
  const callId = /callId=(call_[a-zA-Z0-9]+)/.exec(texml)?.[1];
  assert.ok(callId, `Vorbedingung: der Anruf wird angenommen: ${texml}`);
  t.after((haken) => anrufBeenden(haken, { callId, callSid }), GRENZE);
  return callId;
}

async function ansage(callId) {
  const res = await postElRueckfall(umgebung.srv, { callId });
  assert.equal(res.status, HTTP_OK);
  return res.text();
}

async function ansageMit(t, { callSid, antworte }) {
  const { anbieter } = umgebung;
  const callId = await angenommenerAnruf(t, callSid);
  anbieter.antworte = antworte;
  const vorher = anbieter.aufrufe.length;
  const texml = await ansage(callId);
  return { texml, aufrufe: anbieter.aufrufe.slice(vorher) };
}

function tokenAus(texml) {
  const token = TOKEN_IM_PLAY.exec(texml)?.[1];
  assert.ok(token, `Play-URL mit Token erwartet: ${texml}`);
  return token;
}

async function gebuchteZeichen() {
  const { rows } = await umgebung.srv.sql("SELECT coalesce(sum(kostenstelle_zeichen), 0) AS zeichen FROM platform_tts_usage");
  return Number(rows[0].zeichen);
}

const aufnahme = (token) => abrufMitFrist(`${umgebung.srv.localUrl}/voice/tts/${token}`);

function ersatzstimmeSpricht(texml) {
  assert.ok(!texml.includes("<Play>"), `ohne Aufnahme kein Play: ${texml}`);
  assert.match(texml, /<Say\b[^>]*>[^<]+<\/Say>/, "der Anrufer hoert den Satz mit der Ersatzstimme statt Stille");
}

test("Anfrage an ElevenLabs: POST auf den Stream-Pfad der Stimme mit Schluessel, JSON, Ausgabeformat, Modell und gesprochenem Text", GRENZE, async (t) => {
  const { aufrufe } = await ansageMit(t, { callSid: "CA-tts-anfrage", antworte: vollstaendig("audio/mpeg") });
  assert.equal(aufrufe.length, 1);
  const [aufruf] = aufrufe;
  assert.equal(aufruf.method, "POST");
  assert.match(aufruf.url, new RegExp(`^/v1/text-to-speech/[A-Za-z0-9]+/stream\\?output_format=${AUSGABEFORMAT}$`));
  assert.equal(aufruf.headers["xi-api-key"], "test-elevenlabs-key");
  assert.equal(aufruf.headers["content-type"], "application/json");
  assert.equal(aufruf.headers.accept, "audio/mpeg");
  assert.deepEqual(Object.keys(aufruf.body).sort(), ["model_id", "text"]);
  assert.equal(aufruf.body.model_id, "eleven_v4_turbo");
  assert.ok(aufruf.body.text.length > 0);
});

test("Abruf der Play-URL: die vollstaendige Aufnahme mit dem Inhaltstyp des Anbieters, ein zweiter Abruf und ein fremdes Token sind 404", GRENZE, async (t) => {
  const { srv, anbieter } = umgebung;
  const callId = await angenommenerAnruf(t, "CA-tts-abruf");
  const vorher = await gebuchteZeichen();
  let strom;
  anbieter.antworte = (res) => {
    strom = res;
    res.setHeader("content-type", "audio/ogg");
    res.write(Buffer.from(FAKE_FIRST_CHUNK));
  };
  const antwort = ansage(callId);
  await srv.warteBis(t, async () => (await gebuchteZeichen()) > vorher);
  strom.end(Buffer.from(FAKE_REST_CHUNK));
  const token = tokenAus(await antwort);
  const fremd = await aufnahme(`${token}x`);
  assert.equal(fremd.status, HTTP_NOT_FOUND);
  const erster = await aufnahme(token);
  assert.equal(erster.status, HTTP_OK);
  assert.match(erster.headers.get("content-type"), /^audio\/ogg/);
  assert.deepEqual(Buffer.from(await erster.arrayBuffer()), FAKE_MP3);
  const zweiter = await aufnahme(token);
  assert.equal(zweiter.status, HTTP_NOT_FOUND);
});

test("Antwortet der Anbieter ohne Inhaltstyp, wird audio/mpeg ausgeliefert", GRENZE, async (t) => {
  const { texml } = await ansageMit(t, { callSid: "CA-tts-ohne-typ", antworte: vollstaendig(null) });
  const res = await aufnahme(tokenAus(texml));
  assert.equal(res.status, HTTP_OK);
  assert.match(res.headers.get("content-type"), /^audio\/mpeg/);
});

test("Anbieter-Fehler: die Ersatzstimme spricht, im Log stehen der Status und hoechstens 300 Zeichen der Fehlerantwort", GRENZE, async (t) => {
  const { srv } = umgebung;
  const antworte = (res) => {
    res.writeHead(HTTP_SERVER_ERROR);
    res.end(`${"Q".repeat(DETAIL_GRENZE + 1)}RESTLICH`);
  };
  const { texml } = await ansageMit(t, { callSid: "CA-tts-fehler", antworte });
  ersatzstimmeSpricht(texml);
  const fehlerzeile = () => /^.*Q{10}.*\n/m.exec(srv.stdout)?.[0];
  await srv.warteBis(t, () => fehlerzeile() !== undefined);
  assert.ok(fehlerzeile().includes(String(HTTP_SERVER_ERROR)), fehlerzeile());
  assert.ok(/Q+/.exec(fehlerzeile())[0].length <= DETAIL_GRENZE, fehlerzeile());
  assert.ok(!srv.stdout.includes("RESTLICH"), "vom Rest der Fehlerantwort steht nichts im Log");
});

test("Antwortet der Anbieter bis zum Ablauf der Frist nicht, bricht Hermes die Anfrage ab und die Ersatzstimme spricht", GRENZE, async (t) => {
  const { srv, anbieter } = umgebung;
  const callId = await angenommenerAnruf(t, "CA-tts-frist");
  anbieter.antworte = () => {};
  const vorher = anbieter.aufrufe.length;
  await uhrAnhalten(srv);
  const antwort = ansage(callId);
  await srv.warteBis(t, () => anbieter.aufrufe.length > vorher, [anbieter.ereignisse]);
  const aufruf = anbieter.aufrufe[vorher];
  await uhrVorstellen(srv, ERSTES_PAKET_FRIST_MS - 1);
  assert.equal(aufruf.getrennt, false, "1 ms vor Ablauf der Frist wartet Hermes noch auf den Anbieter");
  await uhrVorstellen(srv, 1);
  await srv.warteBis(t, () => aufruf.getrennt, [anbieter.ereignisse]);
  ersatzstimmeSpricht(await antwort);
});
