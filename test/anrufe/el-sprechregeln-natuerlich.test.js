import assert from "node:assert/strict";
import { test } from "node:test";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const VORLAGE_NATUERLICH =
  'Sound like a person on the phone, not like text being read out: everyday speech instead of written language, no filler phrases like "Happy to help you with that". Acknowledge briefly, for example "Ah, okay" or "I see", respond to what was said first, then ask on. Stay calm and matter-of-fact but friendly: no enthusiasm, no exclamations, no gushing confirmations like "Great" or "Wonderful". Show feeling only when the other person sets that tone.';

const masterPrompt = (datei) => agentKonfig(datei).agent.prompt.prompt;
const abschnitt = (prompt, titel) => {
  const start = prompt.indexOf(`${titel}:\n`);
  const ende = prompt.indexOf("\n\n", start);
  return prompt.slice(start, ende);
};

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: der Master-Prompt traegt dieselben Regeln in HOW YOU SPEAK`, () => {
    const sprechen = abschnitt(masterPrompt(datei), "HOW YOU SPEAK");
    assert.ok(sprechen.includes(VORLAGE_NATUERLICH));
    assert.ok(sprechen.includes("Keep your replies short (one to two sentences), at most one question per turn."));
  });
}
