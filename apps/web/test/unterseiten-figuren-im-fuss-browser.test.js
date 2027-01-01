import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { meanColorOnPage } from "./farbe-im-browser.js";
import { builtSite, GATEWAY_URL, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const MOUSE_THAT_CAN_HOVER = ["--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"];

const HOME = "/";
const WITHDRAWAL = "/widerruf";
const MINUTE_USAGE = "/minutenverbrauch";
const LIGHT_PAGES = [
  { where: "der Seite zum Kündigen", path: "/kuendigen" },
  { where: "der Seite zum Widerruf", path: WITHDRAWAL },
  { where: "der Seite zum Zurücknehmen des Widerrufs", path: "/widerruf/rueckgaengig" },
  { where: "der Hilfeseite", path: "/support" },
  { where: "der Seite für unbekannte Adressen", path: UNKNOWN_ADDRESS },
];

const TABLET = Object.freeze({ width: 820, height: 1180 });
const SIZES = [
  { width: 1800, height: 1000 },
  { width: 1440, height: 815 },
  { width: 1280, height: 720 },
  { width: 900, height: 815 },
  TABLET,
  { width: 1180, height: 820 },
  { width: 402, height: 714 },
  { width: 375, height: 553 },
  { width: 874, height: 402 },
];

const FIGURES = ["Cäsar", "Sokrates", "Aphrodite", "Marcus", "Kleopatra", "Napoleon"];
const AIR_AT_REST_PX = 8;
const AIR_WHEN_RAISED_PX = 4;
const LEAST_RISE_PX = 2;
const SAME_PLACE_PX = 1;

const AUBERGINE = "rgb(85, 34, 46)";
const GRAIN_STEPS = 15;
const LEFT_OF_ALL_FIGURES_PX = 30;
const ABOVE_STRIP_PX = 40;
const OVERVIEW_UNAVAILABLE = Object.freeze({
  status: 503,
  headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" },
  body: `{ "error": "nicht_verfuegbar" }`,
});
const UNAVAILABLE = "Die Übersicht ist gerade nicht verfügbar.";

const NECESSARY_ONLY = "Nur notwendige";
const COOKIE_QUESTION_GONE = `!(${isShown})(document.querySelector("[data-consent-root]"))`;
const CARDS = `document.querySelectorAll("footer nav a")`;
const STRIP_TOP = `document.querySelector("body > .borte").getBoundingClientRect().top`;
const AWAY_FROM_ALL_CARDS = Object.freeze({ left: 0, top: 0 });
const HALF = 2;

const channelsOf = (color) => color.match(/\d+/g).map(Number);
const rounded = (px) => Number(px.toFixed(1));
const named = ({ width, height }) => `${width} × ${height}`;

async function moveMouse(tab, { left, top }) {
  await tab.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ["x"]: left, ["y"]: top });
  await tab.settle();
}

async function pointAtCard(tab, place) {
  const card = await tab.evaluate(`(() => {
    const card = ${CARDS}[${place}];
    card.scrollIntoView({ block: "center", behavior: "instant" });
    return card.getBoundingClientRect().toJSON();
  })()`);
  await moveMouse(tab, { left: card.left + card.width / HALF, top: card.top + card.height / HALF });
}

async function boxOfFigureDrawnBeforeCard(tab, place) {
  const { result } = await tab.cdp("Runtime.evaluate", { expression: `${CARDS}[${place}]` });
  const { node } = await tab.cdp("DOM.describeNode", { objectId: result.objectId });
  const { backendNodeId } = node.pseudoElements.find(({ pseudoType }) => pseudoType === "before");
  const { quads } = await tab.cdp("DOM.getContentQuads", { backendNodeId });
  const [x1, y1, x2, y2, x3, y3, x4, y4] = quads[0];
  const left = Math.min(x1, x2, x3, x4);
  const top = Math.min(y1, y2, y3, y4);
  const air = top - (await tab.evaluate(STRIP_TOP));
  return { air, left, width: Math.max(x1, x2, x3, x4) - left, height: Math.max(y1, y2, y3, y4) - top };
}

async function figuresAtRest(tab) {
  await moveMouse(tab, AWAY_FROM_ALL_CARDS);
  assert.equal(await tab.evaluate(`${CARDS}.length`), FIGURES.length, "Anzahl der Tischkarten im Fuß");
  const figures = [];
  for (const [place, name] of FIGURES.entries()) figures.push({ name, ...(await boxOfFigureDrawnBeforeCard(tab, place)) });
  return figures;
}

async function raisedFigures(tab) {
  const figures = [];
  for (const [place, resting] of (await figuresAtRest(tab)).entries()) {
    await pointAtCard(tab, place);
    const { air } = await boxOfFigureDrawnBeforeCard(tab, place);
    figures.push({ name: resting.name, air, rise: resting.air - air });
  }
  return figures;
}

async function inEverySize(tab, look) {
  const seen = [];
  for (const size of SIZES) {
    await tab.resize(size);
    const figures = await look(tab);
    seen.push(...figures.map((figure) => ({ size: named(size), ...figure })));
  }
  return seen;
}

function assertAir(figures, { path, least }) {
  const tooHigh = figures.filter(({ air }) => air < least).map(({ size, name, air }) => `${size}: ${name} ${rounded(air)} px`);
  assert.equal(tooHigh.length, 0, `${path}: Jeder Kopf braucht mindestens ${least} px dunklen Streifen über sich (minus heißt, er ragt heraus). Zu wenig haben:\n${tooHigh.join("\n")}`);
}

describe("Die sechs Figuren im Fuß sitzen ganz vor dunklem Grund", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin, MOUSE_THAT_CAN_HOVER);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function visit(path, check, options = {}) {
    const tab = await browser.openTab({ ...SIZES[0], browserLanguage: "de-DE", reducedMotion: true, ...options });
    try {
      assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", NECESSARY_ONLY)), `In der Cookie-Frage fehlt der Knopf „${NECESSARY_ONLY}“`);
      await tab.until("Die Cookie-Frage ist weg", COOKIE_QUESTION_GONE);
      await tab.settle();
      return await check(tab);
    } finally {
      await tab.close();
    }
  }

  for (const { where, path } of LIGHT_PAGES) {
    test(`Am Ende ${where} liegt jeder Kopf mit Luft darüber im dunklen Streifen, vom großen Fenster bis zum iPhone`, () =>
      visit(path, async (tab) => {
        assertAir(await inEverySize(tab, figuresAtRest), { path, least: AIR_AT_REST_PX });
      }));

    test(`Zeigt jemand am Ende ${where} mit der Maus auf eine Tischkarte, hebt sich deren Figur und bleibt im dunklen Streifen`, () =>
      visit(path, async (tab) => {
        const figures = await inEverySize(tab, raisedFigures);
        const still = figures.filter(({ rise }) => rise < LEAST_RISE_PX).map(({ size, name, rise }) => `${size}: ${name} ${rounded(rise)} px`);
        assert.equal(still.length, 0, `${path}: Diese Figuren heben sich nicht um mindestens ${LEAST_RISE_PX} px:\n${still.join("\n")}`);
        assertAir(figures, { path, least: AIR_WHEN_RAISED_PX });
      }));
  }

  test("Die Figuren auf der Seite zum Widerruf sind so groß wie auf der Startseite und stehen waagrecht an derselben Stelle", async () => {
    const look = (tab) => inEverySize(tab, figuresAtRest);
    const atHome = await visit(HOME, look);
    const atWithdrawal = await visit(WITHDRAWAL, look);
    const different = atWithdrawal.flatMap((figure, index) =>
      ["left", "width", "height"]
        .filter((measure) => Math.abs(figure[measure] - atHome[index][measure]) > SAME_PLACE_PX)
        .map((measure) => `${figure.size}: ${figure.name} ${measure} ${rounded(figure[measure])} statt ${rounded(atHome[index][measure])} px`),
    );
    assert.equal(different.length, 0, `${WITHDRAWAL} weicht von der Startseite ab:\n${different.join("\n")}`);
  });

  test("Ist die Übersicht zum Minutenverbrauch nicht verfügbar, ist die Fläche direkt über dem Streifen mit den Figuren dunkel wie die Wand", () =>
    visit(
      MINUTE_USAGE,
      async (tab) => {
        await tab.until(`Auf der Seite steht „${UNAVAILABLE}“`, `document.querySelector("main").innerText.includes(${JSON.stringify(UNAVAILABLE)})`);
        await tab.settle();
        const stripTop = await tab.evaluate(`${STRIP_TOP} + scrollY`);
        const color = await meanColorOnPage(tab, { left: 0, top: stripTop - ABOVE_STRIP_PX, width: LEFT_OF_ALL_FIGURES_PX, height: ABOVE_STRIP_PX });
        const wall = channelsOf(AUBERGINE);
        const step = Math.max(...color.map((value, channel) => Math.abs(value - wall[channel])));
        assert.ok(step <= GRAIN_STEPS, `Über dem Streifen ist die Seite im Mittel rgb(${color}), die Wand ist ${AUBERGINE} mit Korn. Das sind ${step} Stufen Unterschied, erlaubt sind ${GRAIN_STEPS}`);
      },
      { ...TABLET, answer: (request) => (request.url === `${GATEWAY_URL}/api/minutenverbrauch` ? OVERVIEW_UNAVAILABLE : null) },
    ));
});
