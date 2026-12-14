import { test } from "node:test";
import assert from "node:assert/strict";
import { classifySprechpfad, SPRECHPFAD } from "../../src/telephony/sprechpfad.ts";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { say, gather, VOICE_PROFILE } from "../../src/telephony/directives.ts";
import { seedWithTelnyxNumber, postTelnyxIncoming, TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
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

test("Klassifikation: <Play> -> play_tts", () => {
  const xml = renderDirectives([
    gather({ action: "/voice/turn", promptAudioUrl: "https://agent.test/voice/tts/tok123" }),
  ]);
  assert.equal(classifySprechpfad(xml), SPRECHPFAD.PLAY_TTS);
});

test('Klassifikation: <Say voice="Azure..."> -> azure_say', () => {
  const xml = renderDirectives([say("Hallo, hier ist der Assistent.", VOICE_PROFILE.DE_FEMALE_NEURAL)]);
  assert.equal(classifySprechpfad(xml), SPRECHPFAD.AZURE_SAY);
});

test('Klassifikation: <Say voice="ElevenLabs..."> (historische Relay-Form, seit IP3 am Renderer nicht mehr erzeugbar) -> telnyx_relay', () => {
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><Response>' +
    '<Say voice="ElevenLabs.eleven_flash_v2_5.voice123" api_key_ref="ref">Hallo</Say></Response>';
  assert.equal(classifySprechpfad(xml), SPRECHPFAD.TELNYX_RELAY);
});

test("Klassifikation Grenzfall: leeres Gather ohne Prompt -> null", () => {
  const xml = renderDirectives([gather({ action: "/voice/turn" })]);
  assert.equal(classifySprechpfad(xml), null);
});

test("Integration: Repo-Defaults rendern azure_say mit der englischen Stimme (IP3/IP4-Regressionsfang)", async () => {
  const srv = await starteHermesAufPglite({ seed: seedWithTelnyxNumber() });
  try {
    const res = await postTelnyxIncoming(srv, { callSid: "CAip2test" });
    assert.equal(res.status, HTTP_OK);
    assert.match(await res.text(), /<Dial/);
    const xml = await (await postElRueckfallDerLetztenAnrufs(srv)).text();
    assert.equal(classifySprechpfad(xml), SPRECHPFAD.AZURE_SAY);
    const englischeStimme = stimmeDerAnsage(renderDirectives([say("-", LOCALES.en.voiceProfile)]));
    assert.equal(stimmeDerAnsage(xml), englischeStimme, `der Rueckfall spricht mit der englischen Stimme: ${xml}`);
  } finally {
    await srv.stop();
  }
});
