import assert from "node:assert/strict";
import { test } from "node:test";

import { invalidText, validateAssistantContext, validateMandate } from "../../src/i18n/anruf-eingabe-texte.ts";

const FAELLE = [
  ["Text über der Grenze: Kennung mit Feld und Grenze", () => invalidText("objective", "x".repeat(501)), { code: "too_long", field: "objective", max: 500 }],
  ["Text genau an der Grenze: kein Fehler", () => invalidText("objective", "x".repeat(500)), null],
  ["Zahl statt Text: Kennung mit Feld", () => invalidText("objective", 5), { code: "not_a_string", field: "objective" }],
  ["Kontext mit fremdem Feld: das fremde Feld fällt weg", () => validateAssistantContext({ summary: "a", fremd: 1 }), { value: { summary: "a" } }],
  ["Kontext als Text: Kennung mit Feld", () => validateAssistantContext("x"), { error: { code: "not_an_object", field: "context" } }],
  ["Fakt im Kontext mit 200 Zeichen: angenommen", () => validateAssistantContext({ key_facts: ["a".repeat(200)] }), { value: { key_facts: ["a".repeat(200)] } }],
  ["Fakt im Kontext mit 201 Zeichen: Kennung mit Feld und Grenze", () => validateAssistantContext({ key_facts: ["a".repeat(201)] }), { error: { code: "list_entry_too_long", field: "context.key_facts", max: 200 } }],
  ["offene Frage im Kontext mit 300 Zeichen: angenommen", () => validateAssistantContext({ open_questions: ["a".repeat(300)] }), { value: { open_questions: ["a".repeat(300)] } }],
  ["offene Frage im Kontext mit 301 Zeichen: Kennung mit Feld und Grenze", () => validateAssistantContext({ open_questions: ["a".repeat(301)] }), { error: { code: "list_entry_too_long", field: "context.open_questions", max: 300 } }],
  ["Zusammenfassung im Kontext mit 1000 Zeichen: angenommen", () => validateAssistantContext({ summary: "a".repeat(1000) }), { value: { summary: "a".repeat(1000) } }],
  ["Zusammenfassung im Kontext mit 1001 Zeichen: Kennung mit Feld und Grenze", () => validateAssistantContext({ summary: "a".repeat(1001) }), { error: { code: "too_long", field: "context.summary", max: 1000 } }],
  ["Mandat mit freier Entscheidung: bleibt unverändert", () => validateMandate({ decide_freely: "ja" }), { value: { decide_freely: "ja" } }],
];

for (const [name, pruefe, erwartet] of FAELLE) {
  test(`Eingaben zum Anruf, ${name}`, () => {
    assert.deepEqual(pruefe(), erwartet);
  });
}
