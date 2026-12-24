import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { playTtsEnv } from "../gemeinsam/play-tts-server.mjs";
import { FAKE_FIRST_CHUNK, FAKE_REST_CHUNK } from "../helpers/fake-tts-stream.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ANFRAGE_WARTEZEIT_MS = 20_000;

const ERSTES_AUDIO_NACH_MS = 1234;
const GESAMTFRIST_SPRACHAUSGABE_MS = 30_000;

function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(res);
      angekommen.emit("aenderung", "anfrage");
    });
  });
  return new Promise((bereit) =>
    server.listen(0, "127.0.0.1", () =>
      bereit({
        url: `http://127.0.0.1:${server.address().port}`,
        ereignisse: angekommen,
        naechste: () => anfragen.shift(),
        close: async () => {
          server.closeAllConnections();
          await new Promise((fertig) => server.close(fertig));
        },
      }),
    ),
  );
}

async function letzterAnruf(srv) {
  const { calls } = await srv.leseSpeicher();
  return calls.at(-1).id;
}

async function rueckfall(srv) {
  const res = await postTelnyxIncoming(srv, { callSid: "CAtestuhrtts" });
  assert.equal(res.status, HTTP_OK);
  await res.text();
  const callId = await letzterAnruf(srv);
  return abrufMitFrist(
    `${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`,
    { method: "POST", headers: TELNYX_TEST_SIGNATURE_HEADERS, body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }) },
    { wartezeitMs: ANFRAGE_WARTEZEIT_MS },
  );
}

async function mitSprachausgabe(lauf) {
  const anbieter = await starteHaltendeAttrappe();
  try {
    const srv = await starteHermesAufPglite({
      seed: seedWithTelnyxNumber(),
      env: { ...playTtsEnv(anbieter.url), ELEVENLABS_SYNTH_TOTAL_TIMEOUT_MS: String(GESAMTFRIST_SPRACHAUSGABE_MS) },
    });
    try {
      await lauf(srv, anbieter);
    } finally {
      await srv.stop();
    }
  } finally {
    await anbieter.close();
  }
}

const SYNTHESEZEILE = /\[play-tts\] Synthese (vollstaendig|abgebrochen) \(/;

async function synthesezeile(t, srv) {
  await srv.warteBis(t, () => SYNTHESEZEILE.test(srv.stdout));
  return srv.stdout.split("\n").find((zeile) => SYNTHESEZEILE.test(zeile));
}

async function zeichenGebucht(srv) {
  const { rows } = await srv.sql("SELECT kostenstelle_zeichen FROM platform_tts_usage");
  return rows.some((zeile) => Number(zeile.kostenstelle_zeichen) > 0);
}

function beobachteStrom(res) {
  const geschlossen = new EventEmitter();
  const strom = { zu: false, ereignisse: geschlossen };
  res.once("close", () => {
    strom.zu = true;
    geschlossen.emit("aenderung", "close");
  });
  return strom;
}

async function restfristLaeuftAb(t, srv, res) {
  const strom = beobachteStrom(res);
  const bisKurzVorFrist = GESAMTFRIST_SPRACHAUSGABE_MS - ERSTES_AUDIO_NACH_MS - 1;
  await uhrVorstellen(srv, bisKurzVorFrist);
  assert.equal(
    strom.zu,
    false,
    `1 ms vor Ablauf der Gesamtfrist von ${GESAMTFRIST_SPRACHAUSGABE_MS} ms auf der Test-Uhr laesst Hermes den Strom des Anbieters offen`,
  );
  await uhrVorstellen(srv, 1);
  const abgebrochen = await srv.warteBis(t, () => strom.zu, [strom.ereignisse]);
  assert.equal(
    abgebrochen,
    true,
    `erreicht die Test-Uhr die Gesamtfrist von ${GESAMTFRIST_SPRACHAUSGABE_MS} ms ab Beginn der Synthese, bricht Hermes den Strom des Anbieters ab, ` +
      "statt dem Rest nach dem ersten Audio eine neue Frist zu geben",
  );
}

async function erstesAudioNach(srv, anbieter, { t, vorstellenMs, mitRest }) {
  await uhrAnhalten(srv);
  const antwort = rueckfall(srv);
  const res = await srv.warteBis(t, anbieter.naechste, [anbieter.ereignisse]);
  await uhrVorstellen(srv, vorstellenMs);
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.write(Buffer.from(FAKE_FIRST_CHUNK));
  const gebucht = await srv.warteBis(t, () => zeichenGebucht(srv));
  assert.equal(gebucht, true, "nach dem ersten Audio bucht Hermes die gesprochenen Zeichen, erst danach kommt der Rest");
  if (mitRest) res.end(Buffer.from(FAKE_REST_CHUNK));
  else await restfristLaeuftAb(t, srv, res);
  const texml = await (await antwort).text();
  return { texml, zeile: await synthesezeile(t, srv) };
}

test("sprachausgabe-folgt-der-test-uhr: kommt das erste Audio 1234 ms spaet auf der Test-Uhr, meldet Hermes 1234 ms und laesst den Rest innerhalb der verbleibenden Frist fertig laufen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitSprachausgabe(async (srv, anbieter) => {
    const { texml, zeile } = await erstesAudioNach(srv, anbieter, { t, vorstellenMs: ERSTES_AUDIO_NACH_MS, mitRest: true });
    assert.match(
      zeile,
      new RegExp(`Synthese vollstaendig \\(erstes Audio ${ERSTES_AUDIO_NACH_MS} ms, Gesamt ${ERSTES_AUDIO_NACH_MS} ms\\)`),
      "erstes Audio und Gesamtdauer kommen aus der Zeitquelle, und die verbleibende Frist laesst den Rest fertig laufen",
    );
    assert.match(texml, /<Play>/, "der vollstaendige Satz wird als Audio abgespielt");
  });
});

test("sprachausgabe-folgt-der-test-uhr: kommt das erste Audio nach 1234 ms auf der Test-Uhr, endet die Synthese bei 30000 ms Gesamtfrist ab Beginn und nicht erst 30000 ms nach dem ersten Audio", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitSprachausgabe(async (srv, anbieter) => {
    const { texml, zeile } = await erstesAudioNach(srv, anbieter, { t, vorstellenMs: ERSTES_AUDIO_NACH_MS, mitRest: false });
    assert.match(
      zeile,
      new RegExp(`Synthese abgebrochen \\(erstes Audio ${ERSTES_AUDIO_NACH_MS} ms, Gesamt ${GESAMTFRIST_SPRACHAUSGABE_MS} ms\\)`),
      "der Rest nach dem ersten Audio bekommt nur die verbleibende Zeit der Gesamtfrist",
    );
    assert.doesNotMatch(texml, /<Play>/, "ein abgebrochener Satz vor dem Auflegen wird nicht abgespielt");
  });
});
