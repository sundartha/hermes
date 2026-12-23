import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: suggested_audio_tags sind leer, der Master-Prompt erlaubt kein Tag und bleibt frei von Klammerzeichen`, () => {
    const konfig = agentKonfig(datei);
    assert.deepEqual(konfig.tts.suggested_audio_tags, []);
    const prompt = konfig.agent.prompt.prompt;
    assert.ok(!/[[\]]/.test(prompt));
    assert.ok(!prompt.includes("exception"));
  });
}

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: Soft-Timeout-Anweisung verbietet weiter jede Klammer (Füllsätze bekommen keine Tags)`, () => {
    const text = agentKonfig(datei).turn.soft_timeout_config.llm_generated_message_prompt_override;
    assert.ok(text.includes("Never write anything in square brackets"));
  });
}
