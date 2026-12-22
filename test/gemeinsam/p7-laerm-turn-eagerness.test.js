import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const SOLL_WERT = "patient";
const RUECKFALL_WERT = "normal";

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: P7-1: turn_eagerness ist "patient"`, () => {
    const wert = agentKonfig(datei).turn.turn_eagerness;
    assert.equal(wert, SOLL_WERT);
    assert.notEqual(wert, RUECKFALL_WERT);
  });
}
