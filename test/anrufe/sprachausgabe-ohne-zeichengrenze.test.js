import assert from "node:assert/strict";
import { test } from "node:test";

import { TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { playTtsEnv, startSyntheseOrigin } from "../gemeinsam/play-tts-server.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;

const VERBRAUCH_ALLER_KUNDEN = "INSERT INTO platform_tts_usage (id, cycle_key, characters) VALUES (1, '9999-12', 100000)";

async function rueckfallAnsage(srv) {
  const eingehend = await postTelnyxIncoming(srv, { callSid: "CAohnezeichengrenze" });
  assert.equal(eingehend.status, HTTP_OK);
  await eingehend.text();
  const { calls } = await srv.leseSpeicher();
  const callId = calls.at(-1).id;
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }),
  });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.text();
}

test("sprachausgabe-ohne-zeichengrenze: haben alle Kunden zusammen schon 100.000 Zeichen verbraucht, hoert der Anrufer weiter die ElevenLabs-Stimme statt der Azure-Stimme", { timeout: ZEITGRENZE_MS }, async () => {
  const anbieter = await startSyntheseOrigin((res) => res.end());
  try {
    const srv = await starteHermesAufPglite({ seed: seedWithTelnyxNumber(), env: playTtsEnv(anbieter.url) });
    try {
      await srv.sql(VERBRAUCH_ALLER_KUNDEN);
      const texml = await rueckfallAnsage(srv);
      assert.match(texml, /<Play>[^<]*\/voice\/tts\/[^<]+<\/Play>/, "die Ansage wird als ElevenLabs-Audio abgespielt");
      assert.doesNotMatch(texml, /<Say/, "kein Satz faellt auf die Azure-Stimme zurueck");
    } finally {
      await srv.stop();
    }
  } finally {
    await anbieter.close();
  }
});
