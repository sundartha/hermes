import assert from "node:assert/strict";
import { test } from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const { voiceId: STIMME_IM_ANRUF } = elevenlabsOutbound().callLocaleOf({ call: { language: "de" } });

function stimmeUndModell(datei) {
  const { voice_id, model_id, stability, similarity_boost, speed } = agentKonfig(datei).tts;
  return { voice_id, model_id, stability, similarity_boost, speed };
}

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Agent spricht mit der einen Stimme, die der Code für einen Anruf wählt`, () => {
    assert.equal(stimmeUndModell(datei).voice_id, STIMME_IM_ANRUF);
  });
}

test("Staging und Produktion klingen gleich: Stimme, Sprachmodell, Stabilität, Ähnlichkeit und Tempo stimmen überein", () => {
  assert.deepEqual(stimmeUndModell("produktion.json"), stimmeUndModell("staging.json"));
});
