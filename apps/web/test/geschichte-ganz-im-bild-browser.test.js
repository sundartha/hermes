import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { goToScene, holdStoryWhen, rewindStory, STORY_CLOCK, TAVERN, untilStoryHolds } from "./anrufkarte-im-browser.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { inPage } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SENATE = 3;
const BANQUET = 4;
const LAST_SENTENCE = 5;
const BROWSER_LANGUAGE = Object.freeze({ en: "en-US", de: "de-DE" });
const HERMES_ASKS_COOK = "Can you cook for 40 guests tonight?";
const COOK_REPLIES = "40 guests? Tonight?";
const HERMES_ANSWERS = "Caesar is speaking in the Senate right now.";
const LAST_REPLY = "Ever since it got Hermes.";

const bubbleWith = (sentence) => `[...document.querySelectorAll("[data-geschichte] [data-blase]")].some((bubble) => (${isShown})(bubble) && bubble.innerText.replace(/\\s+/gu, " ").includes("${sentence}"))`;

const onlyBubbleWith = (sentence) => `((bubbles) => bubbles.length === 1 && getComputedStyle(bubbles[0]).opacity === "1")([...document.querySelectorAll("[data-geschichte] [data-blase]")].filter(${isShown})) && ${bubbleWith(sentence)}`;

const CLOSING_IS_READABLE = `((closing) => (${isShown})(closing) && getComputedStyle(closing).opacity === "1")(document.querySelector("[data-geschichte] .fa-schluss"))`;

function widthOutsideNote() {
  const note = document.querySelector("[data-geschichte] .zt").getBoundingClientRect();
  const heading = document.createRange();
  heading.selectNodeContents(document.querySelector("[data-geschichte] .zt-kopf"));
  const { right } = heading.getBoundingClientRect();
  return Math.max(0, Math.round(right - note.right), Math.round(note.right - innerWidth));
}

async function loadFigures() {
  const pictures = [...document.querySelectorAll("[data-geschichte] .f-fig img")];
  for (const picture of pictures) picture.loading = "eager";
  await Promise.all(pictures.map((picture) => picture.decode()));
}

function outlineOfPicture(picture) {
  const VISIBLE_FROM = 40;
  const RGBA = 4;
  const canvas = Object.assign(document.createElement("canvas"), { width: picture.naturalWidth, height: picture.naturalHeight });
  const pen = canvas.getContext("2d");
  pen.drawImage(picture, 0, 0);
  const { data, width } = pen.getImageData(0, 0, canvas.width, canvas.height);
  const columns = [...data].flatMap((value, place) => (place % RGBA === RGBA - 1 && value > VISIBLE_FROM ? [Math.floor(place / RGBA) % width] : []));
  const edges = columns.reduce(([from, to], column) => [Math.min(from, column), Math.max(to, column)], [width, 0]);
  const share = edges.map((column) => column / width);
  const isMirrored = new DOMMatrix(getComputedStyle(picture).transform).a < 0 || new DOMMatrix(getComputedStyle(picture.parentElement).transform).a < 0;
  const [from, to] = isMirrored ? share.map((part) => 1 - part).reverse() : share;
  const { left, width: shown } = picture.getBoundingClientRect();
  return [left + from * shown, left + to * shown];
}

function cutFigures() {
  const figures = [...document.querySelectorAll("[data-geschichte] .f-fig img")].filter(isShown);
  const outlines = figures.map((guest) => {
    const [left, right] = outlineOfPicture(guest);
    return { picture: guest.getAttribute("src"), left: Math.round(left), right: Math.round(right) };
  });
  const isCutAt = (edge) => ({ left, right }) => left < edge && right > edge;
  return outlines.filter((outline) => isCutAt(0)(outline) || isCutAt(innerWidth)(outline));
}

function overlapOfBubbles() {
  const [first, second] = [...document.querySelectorAll("[data-geschichte] [data-blase]")].filter(isShown).map((bubble) => bubble.getBoundingClientRect());
  return Math.max(0, Math.round(first.bottom - second.top));
}

function overlapsAtTheTop() {
  const parts = { Uhr: ".fa-uhr", Satz: ".fa-satz", Zettel: ".zt", Sprechblase: "[data-blase]" };
  const boxes = Object.entries(parts).flatMap(([name, selector]) => {
    const shown = [...document.querySelectorAll(`[data-geschichte] ${selector}`)].filter(isShown);
    return shown.map((element) => ({ name, box: element.getBoundingClientRect() }));
  });
  const isOn = (one, other) => Math.min(one.right, other.right) - Math.max(one.left, other.left) > 1 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 1;
  return boxes.flatMap(({ name, box }, place) => boxes.slice(place + 1).filter((other) => isOn(box, other.box)).map((other) => `${name} auf ${other.name}`));
}

describe("Startseite: In der Geschichte ist nichts angeschnitten", { skip: SKIP }, () => {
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

  async function openHome(options) {
    const tab = await browser.openTab({ beforeScripts: [STORY_CLOCK], ...options });
    assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    return tab;
  }

  const { onShared, describePages } = sharedPages(openHome);

  function onStory(name, options, check) {
    onShared(name, { browserLanguage: BROWSER_LANGUAGE.en, ...options }, async (tab) => {
      await rewindStory(tab);
      await check(tab);
    });
  }

  onStory("320×454: Die Überschrift des Zettels mit den Aufgaben steht ganz auf dem Zettel (de)", { width: 320, height: 454, browserLanguage: BROWSER_LANGUAGE.de }, async (tab) => {
    await goToScene(tab, TAVERN);
    await tab.until("Der Zettel hängt da", `(${isShown})(document.querySelector("[data-geschichte] .zt"))`);
    assert.equal(await tab.evaluate(inPage("widthOutsideNote()", { functions: [widthOutsideNote] })), 0, "So viele Pixel ragen über den Rand");
  });

  for (const [scene, situation, arrived] of [
    [BANQUET, "Beim letzten Satz des Gastmahls", bubbleWith(LAST_REPLY)],
    [LAST_SENTENCE, "Beim Schlusssatz", CLOSING_IS_READABLE],
  ]) {
    onStory(`390×844: ${situation} ist niemand angeschnitten`, { width: 390, height: 844 }, async (tab) => {
      await holdStoryWhen(tab, arrived);
      await goToScene(tab, scene);
      await untilStoryHolds(tab, situation);
      await tab.evaluate(inPage("loadFigures()", { functions: [loadFigures] }));
      assert.deepEqual(await tab.evaluate(inPage("cutFigures()", { functions: [isShown, outlineOfPicture, cutFigures] })), [], "Angeschnitten sind");
    });
  }

  onStory("1366×600: Bei Kleopatras Anruf verdeckt die Antwort von Hermes ihren Satz nicht", { width: 1366, height: 600 }, async (tab) => {
    await holdStoryWhen(tab, bubbleWith(HERMES_ANSWERS));
    await goToScene(tab, SENATE);
    await untilStoryHolds(tab, "Hermes antwortet Kleopatra");
    assert.equal(await tab.evaluate(inPage("overlapOfBubbles()", { functions: [isShown, overlapOfBubbles] })), 0, "So viele Pixel sind verdeckt");
  });

  for (const size of [{ width: 560, height: 800 }, { width: 740, height: 990 }]) {
    onStory(`${size.width}×${size.height}: Uhr, Satz, Zettel und Sprechblasen liegen in der Taverne nebeneinander, nichts verdeckt etwas anderes (en)`, size, async (tab) => {
      await holdStoryWhen(tab, onlyBubbleWith(HERMES_ASKS_COOK));
      await goToScene(tab, TAVERN);
      const overlaps = () => tab.evaluate(inPage("overlapsAtTheTop()", { functions: [isShown, overlapsAtTheTop] }));
      await untilStoryHolds(tab, "Hermes fragt den Koch");
      const whileHermesAsks = await overlaps();
      await holdStoryWhen(tab, onlyBubbleWith(COOK_REPLIES));
      await untilStoryHolds(tab, "Der Koch antwortet Hermes");
      assert.deepEqual({ whileHermesAsks, whileCookAnswers: await overlaps() }, { whileHermesAsks: [], whileCookAnswers: [] });
    });
  }

  describePages();
});
