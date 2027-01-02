import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { goToScene, holdStoryWhen, STORY_CLOCK, untilStoryHolds, untilTitleIsReadable } from "./anrufkarte-im-browser.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { inPage } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const bubbleIsShown = (id) => `((bubble) => (${isShown})(bubble) && getComputedStyle(bubble).opacity === "1")(document.querySelector('[data-geschichte] [data-blase="${id}"]'))`;

const TITLE = 0;
const BEDROOM = 1;
const SENATE = 3;
const LARGE_IPHONE_WITH_BAR = Object.freeze({ width: 440, height: 796, bar: 98, touch: true });
const IPHONE_MINI_WITH_BAR = Object.freeze({ width: 375, height: 652, bar: 98, touch: true });
const ASSISTANT_SPEAKS = [BEDROOM, bubbleIsShown("a1"), "Der Assistent spricht"];
const HERMES_ANSWERS_CLEOPATRA = [SENATE, bubbleIsShown("c5"), "Hermes antwortet Kleopatra"];

function imitateSafariBar(height) {
  for (const sheet of [...document.styleSheets]) {
    const rules = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
    if (!rules.includes("100lvh")) continue;
    const style = document.createElement("style");
    style.textContent = rules.replaceAll("100lvh", `(100vh + ${height}px)`).replaceAll(/--voll:\s*\(([^;]+)\)/gu, "--voll: calc($1)");
    sheet.ownerNode.after(style);
    sheet.disabled = true;
  }
  dispatchEvent(new Event("resize"));
}

function buttonSizes({ half, reach }) {
  const reacts = (button, across, down) => document.elementFromPoint(across, down)?.closest("button") === button;
  return [...document.querySelectorAll("[data-geschichte] .fa-skip")].map((button) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    const [centre, middle] = [left + width * half, top + height * half];
    return { "sichtbar": Math.round(height), "antippbar": [-reach, reach].every((away) => reacts(button, centre, middle + away)) };
  });
}

describe("Startseite: Die Tasten der Geschichte liegen auf keinem Telefon und auf keiner Person", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function openStory(context, { width, height, bar, touch }) {
    const tab = await browser.openTab({ width, height, touch, beforeScripts: [STORY_CLOCK] });
    context.after(() => tab.close());
    assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    await tab.evaluate(inPage(`imitateSafariBar(${bar})`, { functions: [imitateSafariBar] }));
    await goToScene(tab, TITLE);
    await untilTitleIsReadable(tab);
    await tab.until("Die Tasten stehen da", `[...document.querySelectorAll("[data-geschichte] :is(.fa-ton, .fa-spiel)")].every(${isShown})`);
    return tab;
  }

  async function playUntil(tab, [scene, arrived, what]) {
    await holdStoryWhen(tab, arrived);
    await goToScene(tab, scene);
    await untilStoryHolds(tab, what);
  }

  for (const { device, visible, size } of [
    { device: "Großes iPhone mit Safaris Leiste", visible: 34, size: LARGE_IPHONE_WITH_BAR },
    { device: "iPhone mini mit Safaris Leiste", visible: 29, size: IPHONE_MINI_WITH_BAR },
  ]) {
    test(`${device} (${size.width}×${size.height}): Die Tasten sind ${visible} Pixel hoch und lassen sich auch knapp daneben antippen`, async (context) => {
      const tab = await openStory(context, size);
      await playUntil(tab, ASSISTANT_SPEAKS);
      const button = { "sichtbar": visible, "antippbar": true };
      assert.deepEqual(await tab.evaluate(inPage("buttonSizes({ half: 0.5, reach: 21 })", { functions: [buttonSizes] })), [button, button, button]);
    });
  }

  test("iPhone mini mit Safaris Leiste (375×652): Im Senat hängt der Zettel nicht auf der Antwort von Hermes", async (context) => {
    const tab = await openStory(context, IPHONE_MINI_WITH_BAR);
    await playUntil(tab, HERMES_ANSWERS_CLEOPATRA);
    const [note, answer] = await tab.evaluate(`[".zt", '[data-blase="c5"]'].map((selector) => document.querySelector("[data-geschichte] " + selector).getBoundingClientRect().toJSON())`);
    assert.equal(Math.max(0, Math.round(note.bottom - answer.top)), 0, "So viele Pixel sind verdeckt");
  });
});
