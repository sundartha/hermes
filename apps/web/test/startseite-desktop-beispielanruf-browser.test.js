import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DESKTOP, exampleCallTests, PHONE_NODE, sameOnEveryDeviceTests, SKIP } from "./beispielanruf-ablauf-im-browser.js";
import { WORDS } from "./gespraech-im-browser.js";

const VISIBLE_REST_PX = 120;

describe("Startseite am Desktop: Wer annimmt, liest einen Beispielanruf mit", { skip: SKIP }, () => {
  const kit = exampleCallTests(DESKTOP);
  const { inTab, tools } = kit;
  sameOnEveryDeviceTests(kit);

  test("Ist noch ein Stück vom Telefon im Fenster, läuft der Anruf weiter", () =>
    inTab({}, async (tab) => {
      await tools.answerAtOnce(tab);
      await tools.waitForCall(tab);
      await tab.evaluate(`scrollBy({ top: ${PHONE_NODE}.getBoundingClientRect().bottom - ${VISIBLE_REST_PX}, behavior: "instant" })`);
      await tab.settle();
      await tools.playUntil(tab, WORDS.en.sentences[1]);
      assert.ok(!(await tools.ask(tab, `saysOnPhone(${JSON.stringify(WORDS.en.ended)})`)), "Der Anruf endet, obwohl das Telefon noch zu sehen ist");
    }));
});
