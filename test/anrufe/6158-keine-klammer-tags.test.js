import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: ohne tagfähiges Modell sind die vorgeschlagenen Audio-Tags leer`, () => {
    assert.deepEqual(agentKonfig(datei).tts.suggested_audio_tags, []);
  });
}
