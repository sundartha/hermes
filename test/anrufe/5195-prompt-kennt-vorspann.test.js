import { test } from "node:test";
import assert from "node:assert/strict";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const SPERRE = /Do not repeat or rephrase it\./;
const ANLIEGEN_VARIABLEN = ["{{opening_line}}", "{{objective}}"];

const promptVon = (datei) => agentKonfig(datei).agent.prompt.prompt;

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`5195-K4 ${datei}: der Prompt nennt die gesprochene Begruessung ueber eroeffnung_gesagt und verbietet, sie zu wiederholen`, () => {
    const prompt = promptVon(datei);
    assert.ok(prompt.includes('heard this greeting spoken for you: "{{eroeffnung_gesagt}}"'), "der Prompt nennt die gesprochene Begruessung wortgleich");
    assert.match(prompt, SPERRE);
  });

  test(`5195-K4b ${datei}: das Anliegen steht im Prompt nur zusammen mit dieser Sperre`, () => {
    const prompt = promptVon(datei);
    const mitAnliegen = ANLIEGEN_VARIABLEN.filter((name) => prompt.includes(name));
    assert.ok(mitAnliegen.length > 0);
    assert.match(prompt, SPERRE);
  });

  test(`5195-K4c ${datei}: nach Reaktion oder Schweigen entscheidet der Agent aus Begruessung und Auftrag, wie es weitergeht`, () => {
    assert.match(promptVon(datei), /When they react or stay silent, decide from this greeting and your task what comes next/);
  });

  test(`5195-K4d ${datei}: die Sperre gilt nur gegenueber der Gegenseite, die die Begruessung gehoert hat`, () => {
    assert.match(promptVon(datei), /Before you joined the line, the other party heard this greeting spoken for you/);
  });

  test(`5195-K4e ${datei}: nach Menue, Weiterleitung oder Partnerwechsel nennt der Agent dem neuen Menschen den Grund einmal`, () => {
    assert.match(
      promptVon(datei),
      /A new person on the line after an automated menu, a transfer or a change of conversation partner has not heard your opening: tell that person your reason for calling once\./,
    );
  });
}
