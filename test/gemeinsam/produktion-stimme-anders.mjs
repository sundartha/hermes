import { env } from "node:process";

import { AUSTAUSCH_DATEI_VARIABLE, TTS_AUSTAUSCH_VARIABLE } from "./vorlage-tts-austausch.mjs";

export const NUR_PRODUKTION_TTS = Object.freeze({
  model_id: "eleven_v3",
  stability: 0.33,
  similarity_boost: 0.44,
  speed: 0.95,
});

env[AUSTAUSCH_DATEI_VARIABLE] = "produktion.json";
env[TTS_AUSTAUSCH_VARIABLE] = JSON.stringify(NUR_PRODUKTION_TTS);
