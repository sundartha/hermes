import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAufErgebnis } from "../gemeinsam/instanz-ausgabe.js";
import { playTtsEnv } from "../gemeinsam/play-tts-server.mjs";
import { FAKE_FIRST_CHUNK, FAKE_REST_CHUNK } from "../helpers/fake-tts-stream.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

const ERSTES_AUDIO_NACH_MS = 1234;
const REST_NACH_ERSTEM_AUDIO_MS = 10_000;
const GESAMTFRIST_SPRACHAUSGABE_MS = 30_000;
const MEHR_ALS_DIE_LEITUNG_PUFFERT = 32 * 1024 * 1024;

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
  );
}

async function mitSprachausgabe(lauf) {
  const anbieter = await starteHaltendeAttrappe();
  try {
    const srv = await starteHermesAufTestdatenbank({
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

async function zeichenGebucht(srv) {
  const { rows } = await srv.sql("SELECT kostenstelle_zeichen FROM platform_tts_usage");
  return rows.some((zeile) => Number(zeile.kostenstelle_zeichen) > 0);
}

async function bisZumErstenAudio(srv, anbieter, t) {
  await uhrAnhalten(srv);
  const antwort = rueckfall(srv);
  const res = await srv.warteBis(t, anbieter.naechste, [anbieter.ereignisse]);
  await uhrVorstellen(srv, ERSTES_AUDIO_NACH_MS);
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.write(Buffer.from(FAKE_FIRST_CHUNK));
  const gebucht = await srv.warteBis(t, () => zeichenGebucht(srv));
  assert.equal(gebucht, true, "nach dem ersten Audio bucht Hermes die gesprochenen Zeichen, erst danach kommt der Rest");
  return { antwort, res };
}

test("Kommt das erste Audio nach 1234 ms und der Rest 10 s spaeter, hoert der Angerufene die Aufnahme", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitSprachausgabe(async (srv, anbieter) => {
    const { antwort, res } = await bisZumErstenAudio(srv, anbieter, t);
    await uhrVorstellen(srv, REST_NACH_ERSTEM_AUDIO_MS);
    res.end(Buffer.from(FAKE_REST_CHUNK));
    assert.match(await (await antwort).text(), /<Play>/, "der vollstaendige Satz wird als Aufnahme abgespielt");
  });
});

test("Fehlt der Rest der Aufnahme 30000 ms nach Beginn, spricht die Ersatzstimme, und Hermes schliesst die Anfrage bei ElevenLabs, auch wenn das erste Audio erst nach 1234 ms kam", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitSprachausgabe(async (srv, anbieter) => {
    const { antwort, res } = await bisZumErstenAudio(srv, anbieter, t);
    const geschlossen = new Promise((fertig) => res.once("close", () => fertig("geschlossen")));

    await uhrVorstellen(srv, GESAMTFRIST_SPRACHAUSGABE_MS - ERSTES_AUDIO_NACH_MS - 1);
    const angenommen = new Promise((fertig) => res.write(Buffer.alloc(MEHR_ALS_DIE_LEITUNG_PUFFERT), (fehler) => fertig(fehler ? "abgewiesen" : "angenommen")));
    assert.equal(
      await warteAufErgebnis(() => "Hermes nimmt 1 ms vor der Gesamtfrist noch Audio an", () => Promise.race([angenommen, geschlossen]), t.signal),
      "angenommen",
      "1 ms vor Ablauf der Gesamtfrist nimmt Hermes noch Audio von ElevenLabs an",
    );

    await uhrVorstellen(srv, 1);
    await warteAufErgebnis(() => "Hermes schliesst die Anfrage bei ElevenLabs 30000 ms nach Beginn", () => geschlossen, t.signal);
    const texml = await (await antwort).text();
    assert.doesNotMatch(texml, /<Play>/, "eine unvollstaendige Aufnahme wird nicht abgespielt");
    assert.match(texml, /<Say\b[^>]*>[^<]+<\/Say>/, "der Angerufene hoert den Satz mit der Ersatzstimme statt Stille");
  });
});
