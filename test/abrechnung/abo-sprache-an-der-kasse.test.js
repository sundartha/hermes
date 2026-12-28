import assert from "node:assert/strict";
import { test } from "node:test";

import { seitenSprache } from "../../src/billing/eingang.ts";

for (const { angabe, sprache } of [
  { angabe: "de", sprache: "de" },
  { angabe: "DE", sprache: "de" },
  { angabe: "de-AT", sprache: "de" },
  { angabe: "en", sprache: "en" },
  { angabe: "en-GB", sprache: "en" },
  { angabe: "fr", sprache: "en" },
  { angabe: 1, sprache: "en" },
  { angabe: "", sprache: "en" },
  { angabe: undefined, sprache: "en" },
]) {
  test(`Die Seite nennt als Sprache ${JSON.stringify(angabe)}: Kasse, Zustimmung und spätere Mails sind auf ${sprache === "de" ? "Deutsch" : "Englisch"}`, () => {
    assert.equal(seitenSprache(angabe), sprache);
  });
}
