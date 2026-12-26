import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { conversationTests, HANDY, SKIP } from "./gespraech-ablauf-im-browser.js";
import { assertCallEnded, WORDS } from "./gespraech-im-browser.js";
import { chooseLanguage } from "./startseite-im-browser.js";

const LANDSCAPE = Object.freeze({ width: 844, height: 390 });
const VERY_LOW_PHONE = Object.freeze({ width: 390, height: 520 });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });
const SMALLEST_PHONE_DRAWN = Object.freeze({ width: 375, height: 553 });

describe("Startseite /neu/ auf dem Handy: Wer annimmt, spricht mit Hermes", { skip: SKIP }, () => {
  const { inTab, tools } = conversationTests(HANDY);

  for (const size of [VERY_LOW_PHONE, NARROW_PHONE, SMALLEST_PHONE_DRAWN]) {
    test(`${size.width}×${size.height}: Auch hier steht am klingelnden Telefon sichtbar, dass ein KI-Assistent anruft, in beiden Sprachen`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          assert.deepEqual(await tools.ask(tab, `problemsOfCaller("${lang}")`), [], `„${WORDS[lang].caller}“ am klingelnden Telefon`);
        }
      }));
  }

  test("Dreht man das Handy im Gespräch, sodass die Desktop-Fassung erscheint, endet das Gespräch, und das Mikrofon ist aus", () =>
    inTab({}, async (tab) => {
      await tools.answerAtOnce(tab);
      await tools.waitForState(tab, "listening");
      await tab.resize(LANDSCAPE);
      assert.ok(await tab.evaluate(`document.querySelector('[data-fassung="desktop"]').checkVisibility()`), "Die Desktop-Fassung erscheint nicht, der Test misst nichts");
      await assertCallEnded(tab);
    }));
});
