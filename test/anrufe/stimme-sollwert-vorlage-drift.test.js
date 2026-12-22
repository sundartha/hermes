import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const EINE_STIMME_ID = "cqPdIo76zSHFDcSZpFov";
const SOLL_MODELL = "eleven_v4_turbo";
const SOLL_STABILITY = 0.65;
const SOLL_SIMILARITY = 0.75;
const SOLL_SPEED = 1.2;

for (const datei of AGENT_DATEIEN) {
  const { tts } = agentKonfig(datei);

  test(`${datei}: tts.voice_id ist die eine Stimme`, () => {
    assert.equal(tts.voice_id, EINE_STIMME_ID);
  });

  test(`${datei} (die der Vorspann liest): Modell, stability, similarity_boost und speed stehen auf dem Sollwert`, () => {
    assert.equal(tts.model_id, SOLL_MODELL);
    assert.equal(tts.stability, SOLL_STABILITY);
    assert.equal(tts.similarity_boost, SOLL_SIMILARITY);
    assert.equal(tts.speed, SOLL_SPEED);
  });
}
