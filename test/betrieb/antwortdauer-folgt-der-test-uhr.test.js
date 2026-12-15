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

const VORGESTELLT_MS = 4321;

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
  const res = await postTelnyxIncoming(srv, { callSid: "CAtestuhrantwortdauer" });
  assert.equal(res.status, HTTP_OK);
  await res.text();
  const callId = await letzterAnruf(srv);
  return abrufMitFrist(
    `${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`,
    { method: "POST", headers: TELNYX_TEST_SIGNATURE_HEADERS, body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }) },
    { wartezeitMs: ANFRAGE_WARTEZEIT_MS },
  );
}

const RUECKFALL_ANTWORTZEILE = /\[voice-antwort\] weg=\/voice\/el-rueckfall ms=\S+ status=\d+ ende=\S+/;

test(`antwortdauer-folgt-der-test-uhr: haelt der Test die Uhr an und stellt sie waehrend der Voice-Anfrage um ${VORGESTELLT_MS} ms vor, meldet Hermes fuer diese Anfrage genau ${VORGESTELLT_MS} ms Antwortdauer`, { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await starteHaltendeAttrappe();
  try {
    const srv = await starteHermesAufPglite({ seed: seedWithTelnyxNumber(), env: playTtsEnv(anbieter.url) });
    try {
      await uhrAnhalten(srv);
      const antwort = rueckfall(srv);
      const res = await srv.warteBis(t, anbieter.naechste, [anbieter.ereignisse]);
      await uhrVorstellen(srv, VORGESTELLT_MS);
      res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      res.end(Buffer.concat([Buffer.from(FAKE_FIRST_CHUNK), Buffer.from(FAKE_REST_CHUNK)]));
      assert.equal((await antwort).status, HTTP_OK);
      await (await antwort).text();
      await srv.warteBis(t, () => RUECKFALL_ANTWORTZEILE.test(srv.stdout));
      const zeile = srv.stdout.split("\n").find((eintrag) => RUECKFALL_ANTWORTZEILE.test(eintrag));
      assert.match(
        zeile,
        new RegExp(String.raw`\[voice-antwort\] weg=/voice/el-rueckfall ms=${VORGESTELLT_MS} status=${HTTP_OK} ende=beendet`),
        `die Antwortdauer der Voice-Anfrage kommt aus der Zeitquelle: Eingang und Ende liegen auf der Test-Uhr ${VORGESTELLT_MS} ms auseinander`,
      );
    } finally {
      await srv.stop();
    }
  } finally {
    await anbieter.close();
  }
});
