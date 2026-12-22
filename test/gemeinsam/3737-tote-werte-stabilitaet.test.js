import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const STIMMWERTE = Object.freeze({ stability: 0.65, speed: 1.2, optimize_streaming_latency: 3 });

for (const datei of AGENT_DATEIEN) {
  describe(`${datei}: Stimmwerte wie bei den Agenten seit dem 12.12.`, () => {
    for (const [feld, wert] of Object.entries(STIMMWERTE)) {
      it(`${feld} steht auf ${wert}`, () => {
        assert.equal(agentKonfig(datei).tts[feld], wert);
      });
    }
  });
}
