import assert from "node:assert/strict";
import { test } from "node:test";

import { testschutzLauf } from "../helpers/testschutz-uebersicht-lauf.mjs";

const ALT = "erwartung alt\nzweite\n";

test("Geschwächter bestehender Test: die CI schreibt die entfernte Zeile selbst in die Zusammenfassung", () => {
  const lauf = testschutzLauf({ basis: ALT, kopf: "erwartung neu\nzweite\n" });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  for (const text of [lauf.ausgabe, lauf.zusammenfassung]) {
    assert.match(text, /## Geänderte bestehende Tests/);
    assert.match(text, /test\/anrufe\/beispiel\.test\.js: 1 bestehende Zeilen geändert oder entfernt/);
    assert.match(text, /`erwartung alt`/);
  }
});

test("Bestehende Tests nur ergänzt: keine Übersicht", () => {
  const lauf = testschutzLauf({ basis: ALT, kopf: `${ALT}ergaenzt\n` });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  assert.match(lauf.ausgabe, /Testschutz: bestehende Tests nur ergänzt\./);
  assert.equal(lauf.zusammenfassung, "");
});
