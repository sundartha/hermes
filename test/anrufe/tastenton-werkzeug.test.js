import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const TOOL_NAME = "play_keypad_touch_tone";

for (const datei of AGENT_DATEIEN) {
  const tool = () => {
    const { prompt } = agentKonfig(datei).agent;
    return prompt.built_in_tools[TOOL_NAME];
  };

  test(`${datei}: Tastenton-Werkzeug: der Anruf-Agent hat das Systemwerkzeug des Sprachanbieters`, () => {
    assert.equal(tool()?.type, "system");
    assert.equal(tool()?.name, TOOL_NAME);
    assert.equal(tool()?.params?.system_tool_type, TOOL_NAME);
    assert.equal(tool()?.interruption_mode, "allow");
  });
}
