import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedWithTelnyxNumber, warteAufEreignis } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { playTtsEnv } from "../gemeinsam/play-tts-server.mjs";
import { FAKE_FIRST_CHUNK, FAKE_REST_CHUNK } from "../helpers/fake-tts-stream.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const KIND_FRIST = { timeout: 30_000 };
const HOECHSTENS_WARTEN_MS = 20_000;

const ERSTES_AUDIO_NACH_MS = 1234;
const GESAMTFRIST_SPRACHAUSGABE_MS = 30_000;
const ABBRUCH_HOECHSTENS_MS = 10_000;

function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(res);
      angekommen.emit("anfrage", res);
    });
  });
  return new Promise((bereit) =>
    server.listen(0, "127.0.0.1", () =>
      bereit({
        url: `http://127.0.0.1:${server.address().port}`,
        naechste: () =>
          anfragen.length > 0
            ? Promise.resolve(anfragen.shift())
            : once(angekommen, "anfrage", { signal: AbortSignal.timeout(HOECHSTENS_WARTEN_MS) }).then(([res]) => {
                anfragen.splice(anfragen.indexOf(res), 1);
                return res;
              }),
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
    { wartezeitMs: HOECHSTENS_WARTEN_MS },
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

async function synthesezeile(srv) {
  await warteAufEreignis([srv.ereignisse], () => SYNTHESEZEILE.test(srv.stdout), { timeoutMs: HOECHSTENS_WARTEN_MS });
  return srv.stdout.split("\n").find((zeile) => SYNTHESEZEILE.test(zeile));
}

async function zeichenGebucht(srv) {
  const { rows } = await srv.sql("SELECT characters FROM platform_tts_usage");
  return rows.some((zeile) => Number(zeile.characters) > 0);
}

async function warteBisErstesAudioVerarbeitet(srv) {
  const frist = AbortSignal.timeout(HOECHSTENS_WARTEN_MS);
  while (!(await zeichenGebucht(srv))) {
    assert.equal(frist.aborted, false, "nach dem ersten Audio bucht Hermes die gesprochenen Zeichen, erst danach kommt der Rest");
  }
}

async function abbruchDesAnbieterstroms(res) {
  const abgebrochen = await once(res, "close", { signal: AbortSignal.timeout(ABBRUCH_HOECHSTENS_MS) }).then(
    () => true,
    () => false,
  );
  assert.equal(
    abgebrochen,
    true,
    `ist die Gesamtfrist von ${GESAMTFRIST_SPRACHAUSGABE_MS} ms auf der Test-Uhr beim ersten Audio verbraucht, ` +
      "bricht Hermes den Strom des Anbieters sofort ab, statt auf eine neue Frist zu warten",
  );
}

async function erstesAudioNach(srv, anbieter, { vorstellenMs, mitRest }) {
  await uhrAnhalten(srv);
  const antwort = rueckfall(srv);
  const res = await anbieter.naechste();
  await uhrVorstellen(srv, vorstellenMs);
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.write(Buffer.from(FAKE_FIRST_CHUNK));
  if (mitRest) {
    await warteBisErstesAudioVerarbeitet(srv);
    res.end(Buffer.from(FAKE_REST_CHUNK));
  } else {
    await abbruchDesAnbieterstroms(res);
  }
  const texml = await (await antwort).text();
  return { texml, zeile: await synthesezeile(srv) };
}

test("sprachausgabe-folgt-der-test-uhr: kommt das erste Audio 1234 ms spaet auf der Test-Uhr, meldet Hermes 1234 ms und laesst den Rest innerhalb der verbleibenden Frist fertig laufen", KIND_FRIST, async () => {
  await mitSprachausgabe(async (srv, anbieter) => {
    const { texml, zeile } = await erstesAudioNach(srv, anbieter, { vorstellenMs: ERSTES_AUDIO_NACH_MS, mitRest: true });
    assert.match(
      zeile,
      new RegExp(`Synthese vollstaendig \\(erstes Audio ${ERSTES_AUDIO_NACH_MS} ms, Gesamt ${ERSTES_AUDIO_NACH_MS} ms\\)`),
      "erstes Audio und Gesamtdauer kommen aus der Zeitquelle, und die verbleibende Frist laesst den Rest fertig laufen",
    );
    assert.match(texml, /<Play>/, "der vollstaendige Satz wird als Audio abgespielt");
  });
});

test("sprachausgabe-folgt-der-test-uhr: ist die Gesamtfrist von 30000 ms auf der Test-Uhr schon beim ersten Audio verbraucht, bricht Hermes den Rest sofort ab, statt die Frist neu beginnen zu lassen", KIND_FRIST, async () => {
  await mitSprachausgabe(async (srv, anbieter) => {
    const { texml, zeile } = await erstesAudioNach(srv, anbieter, { vorstellenMs: GESAMTFRIST_SPRACHAUSGABE_MS, mitRest: false });
    assert.match(
      zeile,
      new RegExp(`Synthese abgebrochen \\(erstes Audio ${GESAMTFRIST_SPRACHAUSGABE_MS} ms, Gesamt ${GESAMTFRIST_SPRACHAUSGABE_MS} ms\\)`),
      "die Gesamtfrist fuer den Rest wird um die auf der Test-Uhr verstrichene Zeit kuerzer: " +
        `nach ${GESAMTFRIST_SPRACHAUSGABE_MS} ms auf der Test-Uhr bleibt nichts uebrig, und Hermes bricht den Rest ab`,
    );
    assert.doesNotMatch(texml, /<Play>/, "ein abgebrochener Satz vor dem Auflegen wird nicht abgespielt");
  });
});
