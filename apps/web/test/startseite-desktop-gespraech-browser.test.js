import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { conversationTests, DESKTOP, PHONE_NODE, SKIP } from "./gespraech-ablauf-im-browser.js";
import { hermes, says, SENTENCE } from "./gespraech-im-browser.js";

const VISIBLE_REST_PX = 120;

describe("Startseite /neu/ am Desktop: Wer annimmt, spricht mit Hermes", { skip: SKIP }, () => {
  const { inTab, tools } = conversationTests(DESKTOP);

  test("Ist noch ein Stück vom Telefon im Fenster, läuft das Gespräch weiter", () =>
    inTab({}, async (tab) => {
      await tools.answerAtOnce(tab);
      await tools.waitForState(tab, "listening");
      await tab.evaluate(`scrollBy({ top: ${PHONE_NODE}.getBoundingClientRect().bottom - ${VISIBLE_REST_PX}, behavior: "instant" })`);
      await tab.settle();
      await hermes(tab, says(SENTENCE.en));
      await tools.waitForText(tab, SENTENCE.en);
      assert.equal(await tab.evaluate("window.elevenLabs.lastCall().state"), "läuft", "Das Gespräch endet, obwohl das Telefon noch zu sehen ist");
    }));
});
