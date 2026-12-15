import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";


const karte = JSON.parse(readFileSync(new URL("../../tools/bausteine.json", import.meta.url), "utf8"));

test("anruf-pruefung-importrichtung: anrufe importiert nichts mehr aus betrieb, der Bestand führt das Paar nicht mehr", () => {
  const paar = karte.altlast.find((eintrag) => eintrag.von === "anrufe" && eintrag.nach === "betrieb");
  assert.equal(paar, undefined);
});

test("anruf-pruefung-importrichtung: Prüfergebnisse bleiben gleich", async () => {
  const { invalidText, validateAssistantContext, validateMandate } = await import("../../src/i18n/anruf-eingabe-texte.ts");
  assert.deepEqual(invalidText("objective", "x".repeat(501)), { code: "too_long", field: "objective", max: 500 }, "die Länge kommt als Kennung mit Feld und Grenze");
  assert.equal(invalidText("objective", "x".repeat(500)), null);
  assert.deepEqual(invalidText("objective", 5), { code: "not_a_string", field: "objective" }, "der Typfehler kommt als Kennung mit Feld");
  assert.deepEqual(validateAssistantContext({ summary: "a", fremd: 1 }), { value: { summary: "a" } });
  assert.deepEqual(validateAssistantContext("x"), { error: { code: "not_an_object", field: "context" } }, "der Objektfehler kommt als Kennung mit Feld");
  const auswahl = validateMandate({ on_out_of_scope: "nein" }).error;
  assert.equal(auswahl?.code, "not_allowed_value", "der Auswahlfehler kommt als Kennung");
  assert.equal(auswahl?.field, "mandate.on_out_of_scope");
  assert.ok(Array.isArray(auswahl?.allowed) && auswahl.allowed.length > 0, "der Auswahlfehler nennt die erlaubten Werte als Liste");
  assert.deepEqual(validateMandate({ decide_freely: "ja" }), { value: { decide_freely: "ja" } });
});
