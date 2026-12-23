import assert from "node:assert/strict";
import { test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { AGENT_DATEIEN, PROMPT_WORTLAUT_DATEIEN, ladeAgentDatei } from "../helpers/el-vorlage-variablen.mjs";

const SPRACHEN =
  "af ar as ast az be bg bn bs ca cs da de el es et fi fil fr ga gl gu ha he hi hr hu hy id is it ja jv ka kk kn ko ky lb lt lv mi mk ml ms mt nl no pl pt ro ru sk sv ta tr uk vi yue zh".split(
    " ",
  );
const ANZAHL_ANGENOMMEN = 60;

const LOCALE_PRESETS = new Set(["de", "fr"]);

test("sprachwechsel-jede-sprache: die Liste der von ElevenLabs angenommenen Sprachen ist vollstaendig", () => {
  assert.equal(SPRACHEN.length, ANZAHL_ANGENOMMEN);
  assert.equal(new Set(SPRACHEN).size, SPRACHEN.length);
});

for (const datei of AGENT_DATEIEN) {
  const teile = () => {
    const inhalt = ladeAgentDatei(datei);
    const konversation = inhalt.conversation_config;
    return { inhalt, konversation, presets: konversation.language_presets, prompt: konversation.agent.prompt.prompt };
  };

  test(`${datei}: sprachwechsel-jede-sprache: Presets sind genau die angenommenen Sprachen`, () => {
    const { presets } = teile();
    assert.deepEqual(Object.keys(presets).sort(), [...SPRACHEN].sort());
  });

  test(`${datei}: sprachwechsel-jede-sprache: die Agentensprache bekommt kein eigenes Preset`, () => {
    const { konversation, presets } = teile();
    assert.equal(konversation.agent.language, "en");
    assert.equal(presets.en, undefined);
  });

  test(`${datei}: sprachwechsel-jede-sprache: Presets ohne kuratierten Offenlegungssatz tragen ein leeres overrides.agent`, () => {
    for (const [code, preset] of Object.entries(teile().presets)) {
      if (LOCALE_PRESETS.has(code)) {
        assert.ok(LOCALES[code], code);
        assert.equal(preset.overrides.agent.first_message, "{{eroeffnung}}", code);
        continue;
      }
      assert.equal(LOCALES[code], undefined, `${code} hat einen Locale-Eintrag, braucht also ein eigenes Preset`);
      assert.deepEqual(preset, { overrides: { agent: {} } }, code);
    }
  });

  test(`${datei}: sprachwechsel-jede-sprache: keine Nutzer-Sprachauswahl, die Startsprache kommt aus dem Anruf`, () => {
    const { inhalt, konversation } = teile();
    const roh = JSON.stringify(konversation);
    assert.ok(!roh.includes("{{language}}"));
    assert.ok(!/tenant[_.]?language|user[_.]?language|default[_.]?language/i.test(roh));
    const override = inhalt.platform_settings.overrides.conversation_config_override;
    assert.equal(override.agent.language, true);
  });
}

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: sprachwechsel-jede-sprache: der Prompt behauptet keine begrenzte Sprachmenge und sagt, dass jede Sprache geht`, () => {
    const { agent } = ladeAgentDatei(datei).conversation_config;
    const { prompt } = agent.prompt;
    assert.match(prompt, /You can hold the conversation in any language the other party speaks/);
    assert.match(prompt, /never tell anyone that you cannot speak their language or that your languages are limited/);
    assert.ok(!/\b(only|just|exclusively|solely)\b[^.]*\b(German|English|French|Spanish)\b[^.]*\b(German|English|French|Spanish)\b/i.test(prompt));
    assert.ok(!/cannot speak[^.]*language/i.test(prompt.replace(/never tell anyone that you cannot speak their language/, "")));
  });
}
