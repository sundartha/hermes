import assert from "node:assert/strict";
import { test } from "node:test";
import { spracheAus } from "../src/lib/i18n.js";

for (const { suche, sprache } of [
  { suche: "?tarif=plus&sprache=de", sprache: "de" },
  { suche: "?tarif=plus&sprache=en", sprache: "en" },
  { suche: "?tarif=plus", sprache: null },
  { suche: "?sprache=fr", sprache: null },
  { suche: "?sprache=", sprache: null },
  { suche: "?sprache=DE", sprache: null },
]) {
  test(`Die Adresse „/app/bezahlen${suche}“ gibt ${sprache ? `die Sprache ${sprache}` : "keine Sprache"} vor`, () => {
    assert.equal(spracheAus(suche), sprache);
  });
}
