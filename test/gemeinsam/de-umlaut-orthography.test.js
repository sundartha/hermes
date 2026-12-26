import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCALES } from "../../src/i18n/locales.ts";
import { SPOKEN_TRANSLITERATION_STEMS as TRANSLITERATION_STEMS } from "../umlaut-stems-helper.js";
import { greetingTemplatesFor } from "../../src/i18n/greeting-catalog.ts";

const OWNER_NAME = "Jonas Beispiel";
const OWNER_VORNAME = "Jonas";

const SPOKEN_DE_FIELDS = [
  ["S1 disclosure", LOCALES.de.disclosure(OWNER_NAME)],
  ["S2 llmDegradedSpeech", LOCALES.de.llmDegradedSpeech],
  ["S3 turnErrorSpeech", LOCALES.de.turnErrorSpeech],
  ["S5 budgetExhaustedHangup", LOCALES.de.budgetExhaustedHangup],
  ["S12 inboundNotice", LOCALES.de.inboundNotice],
  ["S13 consultFillerSpeech", LOCALES.de.consultFillerSpeech],
  ["S15 greetingDefault (gesprochen)", greetingTemplatesFor("de")[0]],
  ["S16.0 greetingVariants[0] (gesprochen)", greetingTemplatesFor("de")[1]],
  ["S17 inboundFehlersatz (mit Name)", LOCALES.de.inboundFehlersatz(OWNER_NAME)],
  ["S18 inboundFehlersatz (ohne Name, O4)", LOCALES.de.inboundFehlersatz("")],
  ["S19 inboundEroeffnung (mit Name)", LOCALES.de.inboundEroeffnung(OWNER_NAME)],
  ["S20 inboundEroeffnung (ohne Name, O4)", LOCALES.de.inboundEroeffnung("")],
  ["S21 inboundEroeffnungOwner", LOCALES.de.inboundEroeffnungOwner(OWNER_VORNAME)],
];

test("P1-U1: gesprochene DE-Strings (S1-S7) tragen keine ASCII-Transliteration mehr", () => {
  for (const [id, value] of SPOKEN_DE_FIELDS) {
    assert.equal(typeof value, "string", `${id}: kein String`);
    const hit = value.match(TRANSLITERATION_STEMS);
    assert.equal(hit, null, `${id}: Transliteration "${hit?.[0]}" in: ${value}`);
  }
});

test("P1-U2: Gegenprobe - jedes dieser Felder traegt echte Umlaut-Zeichen", () => {
  for (const [id, value] of SPOKEN_DE_FIELDS.filter(([id]) => !id.startsWith("S21"))) {
    assert.match(value, /[äöü]/u, `${id}: kein Umlaut - Wortlaut versehentlich entfernt? ${value}`);
  }
});
