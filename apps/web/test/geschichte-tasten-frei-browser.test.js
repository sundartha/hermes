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
const cooksPhoneIsConnected = `document.querySelector('[data-geschichte] [data-teil="telefon-koch"]').matches('[data-stand~="verbunden"]')`;

const TITLE = 0;
const BEDROOM = 1;
const TAVERN = 2;
const SENATE = 3;
const BANQUET = 4;
const IPHONES_WITH_BAR = [
  { device: "Großes iPhone mit Safaris Leiste", space: 40, visible: 34, width: 440, height: 796, bar: 98, touch: true },
  { device: "iPhone mini mit Safaris Leiste", space: 20, visible: 29, width: 375, height: 652, bar: 98, touch: true },
];
const ASSISTANT_SPEAKS = [BEDROOM, bubbleIsShown("a1"), "Der Assistent spricht"];
const HERMES_TALKS_TO_COOK = [TAVERN, cooksPhoneIsConnected, "Hermes spricht mit dem Koch"];
const HERMES_ANSWERS_CLEOPATRA = [SENATE, bubbleIsShown("c5"), "Hermes antwortet Kleopatra"];
const CAESAR_REPLIES = [BANQUET, bubbleIsShown("d4"), "Caesar sagt den letzten Satz"];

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

function topOfButtons() {
  const buttons = [...document.querySelectorAll("[data-geschichte] .fa-leiste button")].filter(isShown);
  return Math.min(...buttons.map((button) => button.getBoundingClientRect().top));
}

function coveredPart(selector) {
  const { bottom } = document.querySelector(`[data-geschichte] ${selector}`).getBoundingClientRect();
  return Math.max(0, Math.round(bottom - topOfButtons()));
}

function spaceBelow(selector) {
  const { bottom } = document.querySelector(`[data-geschichte] ${selector}`).getBoundingClientRect();
  return Math.round(topOfButtons() - bottom);
}

function buttonSizes({ half, reach }) {
  const reacts = (button, across, down) => document.elementFromPoint(across, down)?.closest("button") === button;
  return [...document.querySelectorAll("[data-geschichte] .fa-skip")].map((button) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    const [centre, middle] = [left + width * half, top + height * half];
    return { "sichtbar": Math.round(height), "antippbar": [-reach, reach].every((away) => reacts(button, centre, middle + away)) };
  });
}

function coveredBehindFrontOf(selector) {
  const parts = [...document.querySelectorAll(`[data-geschichte] ${selector}`)].map((part) => part.getBoundingClientRect());
  const { top } = parts.reduce((widest, part) => (part.width > widest.width ? part : widest));
  return Math.max(0, Math.round(top - topOfButtons()));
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

  const measure = (tab, call) => tab.evaluate(inPage(call, { functions: [isShown, topOfButtons, coveredPart, spaceBelow, buttonSizes, coveredBehindFrontOf] }));

  async function playUntil(tab, [scene, arrived, what]) {
    await holdStoryWhen(tab, arrived);
    await goToScene(tab, scene);
    await untilStoryHolds(tab, what);
  }

  for (const { device, ...size } of [
    { device: "Großes iPhone mit Safaris Leiste", width: 440, height: 796, bar: 98, touch: true },
    { device: "Kleines iPhone mit Safaris Leiste", width: 375, height: 553, bar: 94, touch: true },
    { device: "iPhone ohne Leiste", width: 390, height: 844, bar: 0, touch: true },
    { device: "iPhone quer", width: 874, height: 330, bar: 40, touch: true },
    { device: "iPad", width: 820, height: 1106, bar: 0, touch: true },
    { device: "Computer", width: 1800, height: 1043, bar: 0, touch: false },
  ]) {
    test(`${device} (${size.width}×${size.height}): In jeder Szene stehen Hahn, Telefone und Gäste über den Tasten`, async (context) => {
      const tab = await openStory(context, size);
      const title = await measure(tab, `coveredPart('[data-titelbild="Hahn"]')`);
      await playUntil(tab, ASSISTANT_SPEAKS);
      const bedroom = await measure(tab, `coveredPart('[data-teil="tagesplan"]')`);
      await playUntil(tab, HERMES_TALKS_TO_COOK);
      const tavern = await measure(tab, `coveredPart('[data-teil="telefon-koch"]')`);
      await playUntil(tab, HERMES_ANSWERS_CLEOPATRA);
      const senate = await measure(tab, `coveredPart('[data-teil="telefon-kleopatra"]')`);
      await playUntil(tab, CAESAR_REPLIES);
      const banquet = await measure(tab, `coveredBehindFrontOf('[data-teil="ort-garten"] .f-vorn rect')`);
      assert.deepEqual({ title, bedroom, tavern, senate, banquet }, { title: 0, bedroom: 0, tavern: 0, senate: 0, banquet: 0 }, "So viele Pixel sind verdeckt");
    });
  }

  for (const { device, space, visible, ...size } of IPHONES_WITH_BAR) {
    test(`${device} (${size.width}×${size.height}): Zwischen jedem Telefon und den Tasten bleiben mindestens ${space} Pixel Luft`, async (context) => {
      const tab = await openStory(context, size);
      await playUntil(tab, ASSISTANT_SPEAKS);
      const bedroom = await measure(tab, `spaceBelow('[data-teil="tagesplan"]')`);
      await playUntil(tab, HERMES_TALKS_TO_COOK);
      const tavern = await measure(tab, `spaceBelow('[data-teil="telefon-koch"]')`);
      await playUntil(tab, HERMES_ANSWERS_CLEOPATRA);
      const senate = await measure(tab, `spaceBelow('[data-teil="telefon-kleopatra"]')`);
      assert.ok(Math.min(bedroom, tavern, senate) >= space, `Luft in Pixeln: Schlafzimmer ${bedroom}, Taverne ${tavern}, Senat ${senate}`);
    });

    test(`${device} (${size.width}×${size.height}): Die Tasten sind ${visible} Pixel hoch und lassen sich auch knapp daneben antippen`, async (context) => {
      const tab = await openStory(context, size);
      await playUntil(tab, ASSISTANT_SPEAKS);
      const button = { "sichtbar": visible, "antippbar": true };
      assert.deepEqual(await measure(tab, "buttonSizes({ half: 0.5, reach: 21 })"), [button, button, button]);
    });

    test(`${device} (${size.width}×${size.height}): Die Begrüßung des Assistenten verdeckt das Wandbild nicht`, async (context) => {
      const tab = await openStory(context, size);
      await playUntil(tab, ASSISTANT_SPEAKS);
      const [picture, greeting] = await tab.evaluate(`[".f-wandbild", '[data-blase="a1"]'].map((selector) => document.querySelector("[data-geschichte] " + selector).getBoundingClientRect().toJSON())`);
      assert.equal(Math.max(0, Math.round(picture.bottom - greeting.top)), 0, "So viele Pixel sind verdeckt");
    });
  }

  for (const { device, ...size } of [
    { device: "iPhone quer", width: 874, height: 330, bar: 40, touch: true },
    { device: "Computer", width: 1800, height: 1043, bar: 0, touch: false },
  ]) {
    test(`${device} (${size.width}×${size.height}): Im Senat liegen die Tasten auf der Bank vor den Zuhörern, nicht auf den Zuhörern`, async (context) => {
      const tab = await openStory(context, size);
      await playUntil(tab, HERMES_ANSWERS_CLEOPATRA);
      assert.equal(await measure(tab, `coveredBehindFrontOf(".f-bank rect")`), 0, "So viele Pixel sind verdeckt");
    });
  }

  for (const { device, ...size } of IPHONES_WITH_BAR) {
    test(`${device} (${size.width}×${size.height}): Im Senat hängt der Zettel nicht auf der Antwort von Hermes`, async (context) => {
      const tab = await openStory(context, size);
      await playUntil(tab, HERMES_ANSWERS_CLEOPATRA);
      const [note, answer] = await tab.evaluate(`[".zt", '[data-blase="c5"]'].map((selector) => document.querySelector("[data-geschichte] " + selector).getBoundingClientRect().toJSON())`);
      assert.equal(Math.max(0, Math.round(note.bottom - answer.top)), 0, "So viele Pixel sind verdeckt");
    });
  }
});
