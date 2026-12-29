import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { exampleCallTests, HANDY, SKIP } from "./beispielanruf-ablauf-im-browser.js";
import { WORDS } from "./gespraech-im-browser.js";
import { chooseLanguage } from "./startseite-im-browser.js";

const VERY_LOW_PHONE = Object.freeze({ width: 390, height: 520 });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });
const SMALLEST_PHONE_DRAWN = Object.freeze({ width: 375, height: 553 });

describe("Startseite auf dem Handy: Wer annimmt, liest einen Beispielanruf mit", { skip: SKIP }, () => {
  const { inTab, tools } = exampleCallTests(HANDY);

  for (const size of [VERY_LOW_PHONE, NARROW_PHONE, SMALLEST_PHONE_DRAWN]) {
    test(`${size.width}×${size.height}: Auch hier steht am klingelnden Telefon sichtbar, dass ein KI-Assistent anruft, in beiden Sprachen`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          assert.deepEqual(await tools.ask(tab, `problemsOfCaller("${lang}")`), [], `„${WORDS[lang].caller}“ am klingelnden Telefon`);
        }
      }));
  }
});
