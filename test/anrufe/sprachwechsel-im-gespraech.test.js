import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Agent fuehrt die Sprachwechsel-Systemfunktion language_detection`, () => {
    const { prompt } = agentKonfig(datei).agent;
    const werkzeug = prompt.built_in_tools.language_detection;
    assert.equal(werkzeug.type, "system");
    assert.equal(werkzeug.name, "language_detection");
  });
}
