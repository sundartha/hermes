import assert from "node:assert/strict";
import { test } from "node:test";

import { sprachangabeOf } from "../../src/i18n/eingang.ts";

const ANGENOMMEN = [
  { angabe: "es", sprache: "es" },
  { angabe: "ES", sprache: "es" },
  { angabe: " es ", sprache: "es" },
  { angabe: "pt-BR", sprache: "pt-br" },
  { angabe: "en-ab", sprache: "en-ab" },
  { angabe: "fil", sprache: "fil" },
  { angabe: "zh-hans123", sprache: "zh-hans123" },
];

for (const { angabe, sprache } of ANGENOMMEN)
  test(`Als Anrufsprache ist jede wohlgeformte Angabe erlaubt: ${JSON.stringify(angabe)} wird ${sprache}`, () => {
    assert.deepEqual(sprachangabeOf(angabe), { ok: true, wert: sprache });
  });

for (const angabe of ["zz9", "x", "deutsch bitte", "de_DE", "de-", "abcd", "en-x", "zh-hans12345", "x!", "", 42])
  test(`Keine Anrufsprache ist ${JSON.stringify(angabe)}`, () => {
    assert.equal(sprachangabeOf(angabe).ok, false);
  });
