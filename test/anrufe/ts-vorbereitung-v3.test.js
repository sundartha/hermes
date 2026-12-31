import assert from "node:assert/strict";
import { test } from "node:test";

import { medienwegZeilen } from "../../src/elevenlabs/medienweg.ts";

const zeilen = (callSid, erwartet) =>
  medienwegZeilen({ conversation: { metadata: { phone_call: { call_sid: callSid } } }, callId: "c1", conversationId: "k1", erwartet });

test("Medienweg: Hermes meldet eine Abweichung genau dann, wenn ElevenLabs den Anruf über einen anderen Weg führt als eingestellt", () => {
  const tabelle = [
    ["SCL_abc", "livekit", false],
    ["SCL_abc", "sipgo", true],
    ["otb_abc", "sipgo", false],
    ["otb_abc", "livekit", true],
    ["xyz_abc", "livekit", true],
    ["xyz_abc", "sipgo", true],
    ["SCLabc", "livekit", true],
    ["xSCL_abc", "livekit", true],
    ["SCL_abc", undefined, false],
  ];
  for (const [callSid, erwartet, abweichung] of tabelle) {
    assert.equal(zeilen(callSid, erwartet).abweichung !== null, abweichung, `${callSid}, eingestellt: ${erwartet}`);
  }
});

test("Medienweg: Nennt ElevenLabs keine Kennung der Leitung, macht Hermes keine Angabe zum Weg", () => {
  for (const callSid of [undefined, "", 5]) assert.equal(zeilen(callSid, "sipgo"), null, String(callSid));
  for (const conversation of [undefined, null, {}, { metadata: {} }, { metadata: { phone_call: null } }]) {
    assert.equal(medienwegZeilen({ conversation, callId: "c1", conversationId: "k1", erwartet: "sipgo" }), null, JSON.stringify(conversation));
  }
});
