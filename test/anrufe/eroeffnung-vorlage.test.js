import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { AGENT_DATEIEN, agentDateiPfad, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const EROEFFNUNG_PLATZHALTER = "{{eroeffnung}}";
const ALTE_SATZANFAENGE = ["Ich bin der KI-Assistent von", "I am the AI assistant of", "Je suis l'assistant IA de"];

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: first_message und jedes Sprach-Preset mit erstem Satz tragen nur die Variable eroeffnung`, () => {
    const konfig = agentKonfig(datei);
    assert.equal(konfig.agent.first_message, EROEFFNUNG_PLATZHALTER);
    const presetSaetze = Object.entries(konfig.language_presets).map(([sprache, preset]) => [
      sprache,
      preset?.overrides?.agent?.first_message ?? null,
    ]);
    assert.deepEqual(
      presetSaetze.filter(([, satz]) => satz !== null),
      [
        ["de", EROEFFNUNG_PLATZHALTER],
        ["fr", EROEFFNUNG_PLATZHALTER],
      ],
    );
  });

  test(`${datei}: kein ausgeschriebener Eroeffnungssatz mehr`, () => {
    const text = readFileSync(agentDateiPfad(datei), "utf8");
    for (const anfang of ALTE_SATZANFAENGE) assert.equal(text.includes(anfang), false, anfang);
    assert.equal(text.includes("{{opening_line}} I am"), false);
  });
}
