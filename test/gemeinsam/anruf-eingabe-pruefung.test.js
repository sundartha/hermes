import assert from "node:assert/strict";
import { test } from "node:test";

import { invalidText, validateAssistantContext, validateMandate } from "../../src/i18n/anruf-eingabe-texte.ts";

const FAELLE = [
  ["Text über der Grenze: Kennung mit Feld und Grenze", () => invalidText("objective", "x".repeat(501)), { code: "too_long", field: "objective", max: 500 }],
  ["Text genau an der Grenze: kein Fehler", () => invalidText("objective", "x".repeat(500)), null],
  ["Zahl statt Text: Kennung mit Feld", () => invalidText("objective", 5), { code: "not_a_string", field: "objective" }],
  ["Briefing als Zahl: Kennung mit Feld", () => invalidText("briefing", 123), { code: "not_a_string", field: "briefing" }],
  ["Vorgaben als Liste: Kennung mit Feld", () => invalidText("constraints", ["a"]), { code: "not_a_string", field: "constraints" }],
  ["Kontext mit fremdem Feld: das fremde Feld fällt weg", () => validateAssistantContext({ summary: "a", fremd: 1 }), { value: { summary: "a" } }],
  ["Kontext als Text: Kennung mit Feld", () => validateAssistantContext("x"), { error: { code: "not_an_object", field: "context" } }],
  ["Fakt im Kontext mit 200 Zeichen: angenommen", () => validateAssistantContext({ key_facts: ["a".repeat(200)] }), { value: { key_facts: ["a".repeat(200)] } }],
  ["Fakt im Kontext mit 201 Zeichen: Kennung mit Feld und Grenze", () => validateAssistantContext({ key_facts: ["a".repeat(201)] }), { error: { code: "list_entry_too_long", field: "context.key_facts", max: 200 } }],
  ["offene Frage im Kontext mit 300 Zeichen: angenommen", () => validateAssistantContext({ open_questions: ["a".repeat(300)] }), { value: { open_questions: ["a".repeat(300)] } }],
  ["offene Frage im Kontext mit 301 Zeichen: Kennung mit Feld und Grenze", () => validateAssistantContext({ open_questions: ["a".repeat(301)] }), { error: { code: "list_entry_too_long", field: "context.open_questions", max: 300 } }],
  ["Zusammenfassung im Kontext mit 1000 Zeichen: angenommen", () => validateAssistantContext({ summary: "a".repeat(1000) }), { value: { summary: "a".repeat(1000) } }],
  ["Zusammenfassung im Kontext mit 1001 Zeichen: Kennung mit Feld und Grenze", () => validateAssistantContext({ summary: "a".repeat(1001) }), { error: { code: "too_long", field: "context.summary", max: 1000 } }],
  ["Mandat mit freier Entscheidung: bleibt unverändert", () => validateMandate({ decide_freely: "ja" }), { value: { decide_freely: "ja" } }],
  ["Mandat nur mit dem entfallenen Feld on_out_of_scope: gilt als kein Mandat", () => validateMandate({ on_out_of_scope: "nope" }), { value: null }],
  ["Mandat mit fremdem Feld: das fremde Feld fällt weg", () => validateMandate({ decide_freely: "x", hack: "y" }), { value: { decide_freely: "x" } }],
  ["Mandat als Text: Kennung mit Feld", () => validateMandate("text"), { error: { code: "not_an_object", field: "mandate" } }],
];

for (const [name, pruefe, erwartet] of FAELLE) {
  test(`Eingaben zum Anruf, ${name}`, () => {
    assert.deepEqual(pruefe(), erwartet);
  });
}

const mitZeichen = (anzahl) => "x".repeat(anzahl);
const liste = (anzahl, zeichen) => Array.from({ length: anzahl }, () => mitZeichen(zeichen));

for (const [feld, grenze] of [
  ["briefing", 5000],
  ["constraints", 2000],
]) {
  test(`Eingaben zum Anruf, ${feld}: ${grenze} Zeichen sind erlaubt, eines mehr nicht`, () => {
    assert.equal(invalidText(feld, mitZeichen(grenze)), null);
    assert.deepEqual(invalidText(feld, mitZeichen(grenze + 1)), { code: "too_long", field: feld, max: grenze });
  });
}

for (const [pruefe, objekt, feld, grenze] of [
  [validateAssistantContext, "context", "summary", 1000],
  [validateAssistantContext, "context", "recipient_relationship", 200],
  [validateAssistantContext, "context", "desired_outcome", 500],
  [validateMandate, "mandate", "decide_freely", 1000],
  [validateMandate, "mandate", "fallback_order", 500],
]) {
  test(`Eingaben zum Anruf, ${objekt}.${feld}: ${grenze} Zeichen sind erlaubt, eines mehr nicht`, () => {
    assert.deepEqual(pruefe({ [feld]: mitZeichen(grenze) }), { value: { [feld]: mitZeichen(grenze) } });
    assert.deepEqual(pruefe({ [feld]: mitZeichen(grenze + 1) }), { error: { code: "too_long", field: `${objekt}.${feld}`, max: grenze } });
  });
}

for (const [feld, zeichen] of [
  ["key_facts", 200],
  ["open_questions", 300],
]) {
  test(`Eingaben zum Anruf, context.${feld}: zehn Einträge zu ${zeichen} Zeichen sind erlaubt, einer mehr oder ein längerer nicht`, () => {
    const name = `context.${feld}`;
    assert.deepEqual(validateAssistantContext({ [feld]: liste(10, zeichen) }), { value: { [feld]: liste(10, zeichen) } });
    assert.deepEqual(validateAssistantContext({ [feld]: liste(11, 1) }), { error: { code: "too_many_entries", field: name, max: 10 } });
    assert.deepEqual(validateAssistantContext({ [feld]: liste(1, zeichen + 1) }), { error: { code: "list_entry_too_long", field: name, max: zeichen } });
  });
}
