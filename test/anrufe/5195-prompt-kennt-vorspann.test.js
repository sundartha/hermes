import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const VORLAGE = new URL("../../elevenlabs/agent_configs/outbound-agent.template.json", import.meta.url);
const konfiguration = JSON.parse(readFileSync(VORLAGE, "utf8")).agent.conversation_config;
const prompt = konfiguration.agent.prompt.prompt;
const SPERRE = /Do not repeat or rephrase it\./;
const ANLIEGEN_VARIABLEN = ["{{opening_line}}", "{{objective}}"];

test("5195-K4: der Prompt nennt die gesprochene Begruessung ueber eroeffnung_gesagt und verbietet, sie zu wiederholen", () => {
  assert.ok(prompt.includes('heard this greeting spoken for you: "{{eroeffnung_gesagt}}"'), "der Prompt nennt die gesprochene Begruessung wortgleich");
  assert.match(prompt, SPERRE);
});

test("5195-K4b: das Anliegen steht im Prompt nur zusammen mit dieser Sperre", () => {
  const mitAnliegen = ANLIEGEN_VARIABLEN.filter((name) => prompt.includes(name));
  assert.ok(mitAnliegen.length > 0);
  assert.match(prompt, SPERRE);
});

test("5195-K4c: nach Reaktion oder Schweigen entscheidet der Agent aus Begruessung und Auftrag, wie es weitergeht", () => {
  assert.match(prompt, /When they react or stay silent, decide from this greeting and your task what comes next/);
});

test("5195-K4d: die Sperre gilt nur gegenueber der Gegenseite, die die Begruessung gehoert hat", () => {
  assert.match(prompt, /Before you joined the line, the other party heard this greeting spoken for you/);
});

test("5195-K4e: nach Menue, Weiterleitung oder Partnerwechsel nennt der Agent dem neuen Menschen den Grund einmal", () => {
  assert.match(
    prompt,
    /A new person on the line after an automated menu, a transfer or a change of conversation partner has not heard your opening: tell that person your reason for calling once\./,
  );
});
