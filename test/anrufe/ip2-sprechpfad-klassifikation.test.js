import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { say } from "../../src/begriffe/directives.ts";
import { seedWithTelnyxNumber, postTelnyxIncoming, TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { stimmeDerAnsage } from "../helpers/gesprochene-saetze.js";
import { LOCALES } from "../../src/i18n/locales.ts";

const HTTP_OK = 200;

async function postElRueckfallDerLetztenAnrufs(srv) {
  const { calls } = await srv.leseSpeicher();
  const callId = calls.at(-1).id;
  return abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }),
  });
}

test("Faellt der Sprachagent bei einem eingehenden Anruf aus, spricht Hermes mit den Standardeinstellungen in der englischen Stimme", async () => {
  const srv = await starteHermesAufTestdatenbank({ seed: seedWithTelnyxNumber() });
  try {
    const res = await postTelnyxIncoming(srv, { callSid: "CAip2test" });
    assert.equal(res.status, HTTP_OK);
    assert.match(await res.text(), /<Dial/);
    const xml = await (await postElRueckfallDerLetztenAnrufs(srv)).text();
    const englischeStimme = stimmeDerAnsage(renderDirectives([say("-", LOCALES.en.voiceProfile)]));
    assert.ok(englischeStimme, "der Vergleichswert ist eine Stimme");
    assert.equal(stimmeDerAnsage(xml), englischeStimme, `der Rueckfall spricht mit der englischen Stimme: ${xml}`);
  } finally {
    await srv.stop();
  }
});
