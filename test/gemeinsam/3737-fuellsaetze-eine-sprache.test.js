import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const NEUTRALER_LAUT = /^(?:Hm+|Mh+m*)(?:\.\.\.)?$/;
const EINFACHE_WOERTER = /\b(?:the|there|right|still|almost|bit|more|that|Genau|noch|gleich|dabei|Voilà|encore|presque)\b/i;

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

  test(`${datei}: die Anweisung fuer erzeugte Fuellsaetze verlangt ausdruecklich die Sprache des Gespraechs`, () => {
    const text = agentKonfig(datei).turn.soft_timeout_config.llm_generated_message_prompt_override;
    assert.ok(
      text.startsWith(
        "Generate a short, natural acknowledgement (max. 6-8 words) that you are working on the answer, " +
          "spoken in the language of the conversation: German in a German conversation, English in an English one, " +
          "French in a French one. ",
      ),
      text,
    );
    assert.ok(text.includes("Never write anything in square brackets"));
    assert.ok(!/[[\]]/.test(text));
  });

  test(`${datei}: keine zusaetzlichen festen Fuellsaetze`, () => {
    const weiche = agentKonfig(datei).turn.soft_timeout_config;
    assert.deepEqual(weiche.additional_soft_timeout_messages, []);
    assert.equal(weiche.message, "Hmm...");
  });
}
