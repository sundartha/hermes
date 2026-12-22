import assert from "node:assert/strict";
import { test } from "node:test";

import { eroeffnungsVariablen, offenlegungssatz } from "../../src/anrufe/start/anrufstart.ts";
import { localeFor } from "../../src/i18n/locales.ts";

test("eroeffnungsVariablen: opening_line und eroeffnung tragen genau die übergebenen Texte", () => {
  assert.deepEqual(eroeffnungsVariablen({ openingLine: "wegen der Lieferung", eroeffnung: "Guten Tag, hier KI" }), {
    opening_line: "wegen der Lieferung",
    eroeffnung: "Guten Tag, hier KI",
  });
  assert.deepEqual(eroeffnungsVariablen({ openingLine: "", eroeffnung: "" }), { opening_line: "", eroeffnung: "" });
});

for (const sprache of ["de", "en", "fr"]) {
  test(`offenlegungssatz (${sprache}): derselbe Wortlaut wie LOCALES.${sprache}.disclosure, mit und ohne Auftraggeber`, () => {
    const bundle = localeFor(sprache);
    assert.equal(offenlegungssatz(bundle, "Anna Beispiel"), bundle.disclosure("Anna Beispiel"));
    assert.equal(offenlegungssatz(bundle, null), bundle.disclosure(null));
    assert.notEqual(offenlegungssatz(bundle, "Anna Beispiel"), offenlegungssatz(bundle, null));
  });
}
