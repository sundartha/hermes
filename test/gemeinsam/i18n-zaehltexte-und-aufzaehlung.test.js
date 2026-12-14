import assert from "node:assert/strict";
import { test } from "node:test";

import { MCP_TEXTS } from "../../src/i18n/mcp-texts.ts";

const ANGABEN = [
  [1, "1 detail passed on to the call."],
  [2, "2 details passed on to the call."],
];

for (const [anzahl, erwartet] of ANGABEN) {
  test(`consultAnswerAccepted(en, ${anzahl}): Angaben im Singular oder Plural`, () => {
    assert.equal(MCP_TEXTS.en.consultAnswerAccepted(anzahl), erwartet);
  });
}

test("planUsage(en): Prozentwert im Text", () => {
  assert.equal(MCP_TEXTS.en.agentStatus.planUsage(42), "Monthly usage: 42% of your included minutes");
});
