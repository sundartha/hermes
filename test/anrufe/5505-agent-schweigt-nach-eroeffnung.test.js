import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const FESTE_FRAGE =
  /sind sie noch da|bist du noch da|können sie mich hören|kannst du mich hören|are you still there|can you hear me|êtes-vous encore là|vous m'entendez/i;

const promptVon = (datei) => agentKonfig(datei).agent.prompt.prompt;

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`5505-K1 ${datei}: der Prompt verbietet die Frage, ob die Gegenseite noch da ist oder hören kann`, () => {
    assert.match(promptVon(datei), /Never ask whether the other person is still there or can hear you\b/);
  });
}

for (const datei of AGENT_DATEIEN) {
  test(`5505-K2 ${datei}: keine feste Schweigeregel nach der Eröffnung mehr, auch nicht für 8 Sekunden Stille`, () => {
    const prompt = promptVon(datei);
    assert.doesNotMatch(prompt, /stay silent until the other person speaks for the first time/);
    assert.doesNotMatch(prompt, /8 seconds/);
  });

  test(`5505-K3 ${datei}: die Regel nennt keine feste Frageformulierung in irgendeiner Sprache`, () => {
    assert.doesNotMatch(promptVon(datei), FESTE_FRAGE);
  });
}
