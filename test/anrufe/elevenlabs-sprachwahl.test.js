import assert from "node:assert/strict";
import { test } from "node:test";

import { setWorldDefaultLanguageEnabled } from "../../src/konfiguration/standardsprache.ts";
import { LOCALES, localeFor } from "../../src/i18n/locales.ts";

const BEKANNTE_SPRACHEN = Object.freeze(["de", "fr", "en"]);
const UNBEKANNTE_SPRACHEN = Object.freeze(["toString", "constructor", "__proto__", "hasOwnProperty", "xx", ""]);

test("localeFor: eine bekannte Sprache liefert ihren eigenen Eintrag", () => {
  for (const sprache of BEKANNTE_SPRACHEN) {
    assert.equal(localeFor(sprache), LOCALES[sprache]);
  }
  assert.notEqual(localeFor("de"), localeFor("fr"));
});

test("localeFor: eine unbekannte Sprache oder ein Vererbungsname liefert den englischen Eintrag", () => {
  for (const sprache of UNBEKANNTE_SPRACHEN) {
    assert.equal(localeFor(sprache), LOCALES.en, sprache);
  }
  assert.equal(localeFor(undefined), LOCALES.en);
});

test("localeFor: ohne Sprache (undefined, null, leer) liefert den englischen Eintrag, auch bei WORLD_DEFAULT_LANGUAGE_ENABLED=false", () => {
  setWorldDefaultLanguageEnabled(false);
  try {
    for (const sprache of [undefined, null, ""]) {
      assert.equal(localeFor(sprache), LOCALES.en, `localeFor(${JSON.stringify(sprache)}) liefert LOCALES.en, unabhaengig vom Schalter`);
    }
  } finally {
    setWorldDefaultLanguageEnabled(true);
  }
});

test("localeFor: eine grossgeschriebene Sprache liefert den Eintrag ihrer Sprache", () => {
  assert.equal(localeFor("DE"), LOCALES.de, "DE ergibt die deutschen Texte");
});
