import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: Soft-Timeout-Anweisung verbietet weiter jede Klammer (Füllsätze bekommen keine Tags)`, () => {
    const text = agentKonfig(datei).turn.soft_timeout_config.llm_generated_message_prompt_override;
    assert.ok(text.includes("Never write anything in square brackets"));
  });
}
