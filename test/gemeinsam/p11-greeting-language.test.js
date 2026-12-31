import { test } from "node:test";
import assert from "node:assert/strict";
import { greetingForLanguage, greetingTemplatesFor, withInboundNotice } from "../../src/i18n/eingang.ts";
import { LOCALES, SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";

test("P11-G4 jede Katalog-Vorlage jeder Sprache bleibt in ihrer eigenen Sprache unveraendert", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    for (const template of greetingTemplatesFor(lang)) {
      assert.equal(greetingForLanguage(template, lang), template, `${lang}: Vorlage veraendert`);
    }
  }
});

test("Ist die gespeicherte Begruessung eine Vorlage einer anderen Sprache, hoert der Anrufer die Standardbegruessung der Anrufsprache mit Hinweis", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const erwartet = withInboundNotice(LOCALES[lang].greetingDefault, LOCALES[lang].inboundNotice);
    const fremdeVorlagen = SUPPORTED_LANGUAGES.filter((andere) => andere !== lang).flatMap((andere) => greetingTemplatesFor(andere));
    for (const vorlage of fremdeVorlagen) assert.equal(greetingForLanguage(vorlage, lang), erwartet, `${lang}: ${vorlage}`);
  }
});
