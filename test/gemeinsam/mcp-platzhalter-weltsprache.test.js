import { test } from "node:test";
import assert from "node:assert/strict";

process.env.WORLD_DEFAULT_LANGUAGE_ENABLED = "true";
const { pickTranscript } = await import("../../src/mcp-tools.js");
const { localeFor } = await import("../../src/i18n/locales.ts");

const PLATZHALTER_DE = "(Noch keine Zusammenfassung verfuegbar - ggf. 5 Sekunden warten und erneut aufrufen.)";

test("WSP-17 (Rueckfall-Platzhalter) - ohne Texte des Mandanten bleibt der Platzhalter deutsch, auch wenn die Weltsprache englisch ist", () => {
  const fertig = { status: "completed", summary: null, failureReason: null };
  assert.equal(pickTranscript("call_1", fertig).result_summary, PLATZHALTER_DE);
});

test("WSP-17b (Rueckfall-Platzhalter) - Texte des Mandanten ohne Wartetext: Platzhalter bleibt deutsch, auch wenn die Weltsprache englisch ist", () => {
  const fertig = { status: "completed", summary: null, failureReason: null };
  const texteOhneWartetext = { callFailedSummary: () => null };
  const ergebnis = pickTranscript("call_2", fertig, texteOhneWartetext).result_summary;
  assert.equal(ergebnis, localeFor("de").anrufAnsicht.awaitSummary, "erwartet den deutschen Wartetext aus localeFor(\"de\").anrufAnsicht.awaitSummary");
  assert.equal(ergebnis, PLATZHALTER_DE, "erwartet den wörtlichen deutschen Platzhalter");
});
