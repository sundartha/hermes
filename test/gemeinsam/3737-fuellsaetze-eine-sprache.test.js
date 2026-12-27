import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const NEUTRALER_LAUT = /^(?:Hm+|Mh+m*)(?:\.\.\.)?$/;
const EINFACHE_WOERTER = /\b(?:the|there|right|still|almost|bit|more|that|Genau|noch|gleich|dabei|Voilà|encore|presque)\b/i;
const KLAMMERVERBOT = /\b(?:never|no|not|without)\b[^.:]*\bbrackets?\b/i;

const gesprocheneFesteTexte = (datei) => {
  const config = agentKonfig(datei);
  const weiche = config.turn.soft_timeout_config;
  const presets = Object.values(config.language_presets).flatMap((preset) => {
    const uebersetzung = preset.soft_timeout_translation?.text;
    return uebersetzung ? [uebersetzung] : [];
  });
  return [weiche.message, ...weiche.additional_soft_timeout_messages, ...presets];
};

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: kein fester Fuellsatz steht in nur einer Sprache`, () => {
    const texte = gesprocheneFesteTexte(datei);
    assert.ok(texte.length >= 1);
    for (const text of texte) {
      assert.match(text, NEUTRALER_LAUT, `fester Text nicht sprachneutral: ${text}`);
      assert.ok(!EINFACHE_WOERTER.test(text), text);
    }
  });

  test(`${datei}: keine zusaetzlichen festen Fuellsaetze`, () => {
    const weiche = agentKonfig(datei).turn.soft_timeout_config;
    assert.deepEqual(weiche.additional_soft_timeout_messages, []);
    assert.equal(weiche.message, "Hmm...");
  });
}

test("produktion.json: die Anweisung fuer erzeugte Fuellsaetze nennt jede Gespraechssprache und verbietet Klammern, denn Klammern wuerden vorgelesen", () => {
  const text = agentKonfig("produktion.json").turn.soft_timeout_config.llm_generated_message_prompt_override;
  for (const sprache of ["German", "English", "French"]) assert.ok(text.includes(sprache), `${sprache} fehlt: ${text}`);
  assert.match(text, KLAMMERVERBOT);
  assert.ok(!/[[\]]/.test(text), text);
});
