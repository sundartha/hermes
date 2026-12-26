import { test } from "node:test";
import assert from "node:assert/strict";

process.env.WORLD_DEFAULT_LANGUAGE_ENABLED = "true";
const { pickTranscript } = await import("../../src/mcp/mcp-tools.js");

test("WSP-17 (Rueckfall-Platzhalter) - auch mit englischer Weltsprache liefert ein wartendes Ergebnis keinen Platzhaltertext, sondern result_pending", () => {
  const fertig = { status: "completed", auswertung: "offen", summary: null, failureReason: null };
  const ergebnis = pickTranscript("call_1", fertig);
  assert.equal(ergebnis.result_summary, null, "ohne ausgewertetes Ergebnis steht kein Wartetext in result_summary");
  assert.equal(ergebnis.result_pending, true, "ohne ausgewertetes Ergebnis meldet das Ergebnis result_pending");
});
