import assert from "node:assert/strict";
import { test } from "node:test";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const FESTE_FRAGE =
  /sind sie noch da|bist du noch da|können sie mich hören|kannst du mich hören|are you still there|can you hear me|êtes-vous encore là|vous m'entendez/i;
const REGEL =
  /A user line without any words, only dots or punctuation marks, before the first real utterance is noise: stay silent, no greeting and no question\./;

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: 5543-K3 Prompt: eine Zeile ohne Wörter vor der ersten Äußerung ist Rauschen, ohne feste Frage und ohne eckige Klammer`, () => {
    const prompt = agentKonfig(datei).agent.prompt.prompt;
    assert.match(prompt, REGEL);
    assert.doesNotMatch(prompt, FESTE_FRAGE);
    const satz = prompt.match(REGEL)[0];
    assert.doesNotMatch(satz, /[[\]]/);
  });
}
