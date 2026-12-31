import assert from "node:assert/strict";
import { test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { AGENT_DATEIEN, ladeAgentDatei } from "../helpers/el-vorlage-variablen.mjs";

const SPRACHEN =
  "af ar as ast az be bg bn bs ca cs da de el es et fi fil fr ga gl gu ha he hi hr hu hy id is it ja jv ka kk kn ko ky lb lt lv mi mk ml ms mt nl no pl pt ro ru sk sv ta tr uk vi yue zh".split(
    " ",
  );

const LOCALE_PRESETS = new Set(["de", "fr"]);

for (const datei of AGENT_DATEIEN) {
  const teile = () => {
    const { conversation_config: konversation } = ladeAgentDatei(datei);
    return { konversation, presets: konversation.language_presets };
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
}
