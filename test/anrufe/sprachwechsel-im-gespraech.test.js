import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const SPRACHWECHSEL_AUF_BITTE =
  "When the other party asks you to speak another language, switch to it right away. Do not switch only because a short reply seems to be in another language.";
const ALTE_RUECKFRAGE = "ask once, briefly and in both languages";

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Agent fuehrt die Sprachwechsel-Systemfunktion language_detection`, () => {
    const { prompt } = agentKonfig(datei).agent;
    const werkzeug = prompt.built_in_tools.language_detection;
    assert.equal(werkzeug.type, "system");
    assert.equal(werkzeug.name, "language_detection");
  });
}

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: der Agent wechselt die Sprache sofort auf Bitte, nicht wegen einer kurzen Antwort, ohne Rueckfrage`, () => {
    const prompt = agentKonfig(datei).agent.prompt.prompt;
    assert.ok(prompt.includes(SPRACHWECHSEL_AUF_BITTE));
    assert.equal(prompt.includes(ALTE_RUECKFRAGE), false);
  });

  test(`${datei}: Prompt sagt, dass beim Sprachwechsel die Stimme gleich bleibt`, () => {
    const prompt = agentKonfig(datei).agent.prompt.prompt;
    assert.ok(prompt.includes("Your voice is the same in every language, including after a confirmed switch."));
  });
}
