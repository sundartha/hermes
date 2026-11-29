import assert from "node:assert/strict";
import { test } from "node:test";

import * as dashboardDaten from "../../apps/web/src/lib/api.js";
import { STRINGS } from "../../apps/web/src/lib/i18n.js";

test("Dashboard-Texte bieten weder deutsch noch englisch eine Wahl der Agentensprache an", () => {
  assert.deepEqual(Object.keys(STRINGS).sort(), ["de", "en"]);
  for (const [sprache, texte] of Object.entries(STRINGS)) {
    assert.ok("settingsTitle" in texte, `${sprache}: Einstellungstexte fehlen`);
    assert.deepEqual(
      Object.keys(texte).filter((schluessel) => schluessel.startsWith("agentLanguage")),
      [],
      sprache,
    );
  }
});

test("Dashboard-Einstellungen haben weder Sprachliste noch Sprachbeschriftung", () => {
  assert.deepEqual(
    Object.keys(dashboardDaten).filter((name) => /language/i.test(name)),
    [],
  );
});
