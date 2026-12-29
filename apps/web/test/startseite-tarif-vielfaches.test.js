import assert from "node:assert/strict";
import { test } from "node:test";
import { malGeschrieben } from "../src/lib/startseite/tarife.js";

const CASES = [
  { minutes: 50, smallest: 20, lang: "de", written: "2,5" },
  { minutes: 50, smallest: 20, lang: "en", written: "2.5" },
  { minutes: 100, smallest: 20, lang: "de", written: "5" },
  { minutes: 100, smallest: 20, lang: "en", written: "5" },
  { minutes: 60, smallest: 25, lang: "de", written: "2,4" },
  { minutes: 70, smallest: 30, lang: "de", written: "2,3" },
  { minutes: 70, smallest: 30, lang: "en", written: "2.3" },
];

for (const { minutes, smallest, lang, written } of CASES) {
  test(`Ein Tarif mit ${minutes} Minuten neben dem kleinsten mit ${smallest} trägt auf „${lang}“ das Vielfache „${written}“ auf dem Schild`, () => {
    assert.equal(malGeschrieben(minutes / smallest, lang), written);
  });
}
