import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const TAGFAEHIGE_MODELLE = ["eleven_v3", "eleven_v3_conversational"];
const KLAMMER = /[[\]]/;

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: ohne tagfähiges Modell ist der Ausdrucksmodus aus und kein Soft-Timeout-Text trägt eine Klammer`, () => {
    const { tts, turn } = agentKonfig(datei);
    if (!TAGFAEHIGE_MODELLE.includes(tts.model_id)) {
      assert.equal(tts.expressive_mode, false);
    }
    assert.deepEqual(tts.suggested_audio_tags, []);
    const weich = turn.soft_timeout_config;
    const texte = [
      weich.message,
      ...weich.additional_soft_timeout_messages,
      weich.llm_generated_message_prompt_override,
    ];
    assert.equal(texte.length, 2 + weich.additional_soft_timeout_messages.length);
    for (const text of texte) {
      assert.ok(!KLAMMER.test(text), text);
    }
  });
}
