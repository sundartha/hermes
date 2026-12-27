import assert from "node:assert/strict";
import { test } from "node:test";

import { invalidText, validateAssistantContext, validateMandate } from "../../src/i18n/anruf-eingabe-texte.ts";

const FAELLE = [
  ["Text über der Grenze: Kennung mit Feld und Grenze", () => invalidText("objective", "x".repeat(501)), { code: "too_long", field: "objective", max: 500 }],
  ["Text genau an der Grenze: kein Fehler", () => invalidText("objective", "x".repeat(500)), null],
  ["Zahl statt Text: Kennung mit Feld", () => invalidText("objective", 5), { code: "not_a_string", field: "objective" }],
  ["Kontext mit fremdem Feld: das fremde Feld fällt weg", () => validateAssistantContext({ summary: "a", fremd: 1 }), { value: { summary: "a" } }],
  ["Kontext als Text: Kennung mit Feld", () => validateAssistantContext("x"), { error: { code: "not_an_object", field: "context" } }],
  ["Mandat mit freier Entscheidung: bleibt unverändert", () => validateMandate({ decide_freely: "ja" }), { value: { decide_freely: "ja" } }],
];

for (const [name, pruefe, erwartet] of FAELLE) {
  test(`Eingaben zum Anruf, ${name}`, () => {
    assert.deepEqual(pruefe(), erwartet);
  });
}
