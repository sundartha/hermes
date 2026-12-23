import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const KLAMMER = /[[\]]/;

const AUSDRUCKSMODUS = { "staging.json": true, "produktion.json": false };

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Ausdrucksmodus ist ${AUSDRUCKSMODUS[datei] ? "an" : "aus"}`, () => {
    assert.equal(agentKonfig(datei).tts.expressive_mode, AUSDRUCKSMODUS[datei]);
  });

  test(`${datei}: keine vorgeschlagenen Audio-Tags und kein Soft-Timeout-Text trägt eine Klammer`, () => {
    const { tts, turn } = agentKonfig(datei);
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
