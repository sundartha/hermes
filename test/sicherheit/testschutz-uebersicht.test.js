import assert from "node:assert/strict";
import { test } from "node:test";

import { testschutzLauf } from "../helpers/testschutz-uebersicht-lauf.mjs";

const ALT = "erwartung alt\nzweite\n";

test("Geschwächter bestehender Test ohne Test-Commit: Job rot, die entfernte Zeile steht in der Zusammenfassung", () => {
  const lauf = testschutzLauf({ basis: ALT, kopf: "erwartung neu\nzweite\n" });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  for (const text of [lauf.ausgabe, lauf.zusammenfassung]) {
    assert.match(text, /## Geänderte bestehende Tests/);
    assert.match(text, /test\/anrufe\/beispiel\.test\.js: 1 bestehende Zeilen geändert oder entfernt/);
    assert.match(text, /`erwartung alt`/);
  }
});

test("Geänderter bestehender Test mit Trailer im Commit, ohne Test-Commit: Job rot, Übersicht bleibt", () => {
  const lauf = testschutzLauf({ basis: ALT, kopf: "erwartung neu\nzweite\n", nachricht: "kopf\n\nTesterwartung-geaendert: #12" });
  assert.equal(lauf.status, 1, `Der Trailer gibt keine Änderung bestehender Tests mehr frei:\n${lauf.ausgabe}`);
  assert.match(lauf.zusammenfassung, /`erwartung alt`/);
});

test("Bestehende Tests nur ergänzt: keine Übersicht", () => {
  const lauf = testschutzLauf({ basis: ALT, kopf: `${ALT}ergaenzt\n` });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  assert.match(lauf.ausgabe, /Testschutz: bestehende Tests nur ergänzt\./);
  assert.equal(lauf.zusammenfassung, "");
});
