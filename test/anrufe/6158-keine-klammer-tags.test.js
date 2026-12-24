import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const TAGFAEHIGE_MODELLE = ["eleven_v3", "eleven_v3_conversational"];
const KLAMMER = /[[\]]/;

const TAG_ERLAUBNIS = /Selten darfst du|you may rarely|tu peux rarement|calm, thoughtful/;

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: ohne tagfähiges Modell keine Klammern und keine Tag-Ausnahme im Master-Prompt`, () => {
    const konfig = agentKonfig(datei);
    assert.ok(!TAGFAEHIGE_MODELLE.includes(konfig.tts.model_id));
    const prompt = konfig.agent.prompt.prompt;
    assert.ok(!KLAMMER.test(prompt));
    assert.ok(!TAG_ERLAUBNIS.test(prompt));
    assert.match(prompt, /Never write square brackets/);
  });
}

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: ohne tagfähiges Modell sind die vorgeschlagenen Audio-Tags leer`, () => {
    assert.deepEqual(agentKonfig(datei).tts.suggested_audio_tags, []);
  });
}
