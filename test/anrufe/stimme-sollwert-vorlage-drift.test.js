import assert from "node:assert/strict";
import { test } from "node:test";

import { EINE_STIMME_ID } from "../../src/elevenlabs/stimme-festlegen.ts";
import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

function stimmeUndModell(datei) {
  const { voice_id, model_id, stability, similarity_boost, speed } = agentKonfig(datei).tts;
  return { voice_id, model_id, stability, similarity_boost, speed };
}

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Agent spricht mit der einen Stimme, die auch der Code verwendet`, () => {
    assert.equal(stimmeUndModell(datei).voice_id, EINE_STIMME_ID);
  });
}

test("Staging und Produktion klingen gleich: Stimme, Sprachmodell, Stabilität, Ähnlichkeit und Tempo stimmen überein", () => {
  assert.deepEqual(stimmeUndModell("produktion.json"), stimmeUndModell("staging.json"));
});
