import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { atEndOfEachFrame, isOnLogo, logoWing, sitsBesideName, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { assertOnlyFixedWings, assertWingFollowsDownAndUp } from "./fluegelweg-im-browser.js";
import { assertClean, clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { ASSISTANT_OF_LOGO } from "./startbildschirm-im-browser.js";
import { DESKTOP_VERSION, HALF, inPage, wrongAboutWingInCorner } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 990 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const NO_ROOM_IN_HALF_WINDOW = ["schutz"];
const LONGER_THAN_TAKEOFF_MS = 4000;
const HOME_LINK = "Hermes by Sundartha, to the homepage";

const LOGO = "Logo";
const NAME = "Name des Assistenten";
const SHIELD = `${DESKTOP_VERSION} .schutz`;

function seatOf(wing) {
  return wing && sitsBesideName(wing) ? NAME : null;
}

function noteWing(wing) {
  const { route } = window.flight;
  const seat = isOnLogo(wing) ? LOGO : seatOf(wing);
  if (route.at(-1) !== seat) route.push(seat);
}

function watchWing() {
  window.flight = { logoPlace: null, route: [] };
  atEndOfEachFrame(() => {
    if (!window.flight.logoPlace && isShown(logoWing())) window.flight.logoPlace = logoWing().getBoundingClientRect().toJSON();
    const wing = flyingWing();
    if (wing) noteWing(wing);
  });
}

const CONSTANTS = `const ASSISTANT_OF_LOGO = ${JSON.stringify(ASSISTANT_OF_LOGO)}; const LOGO = ${JSON.stringify(LOGO)}; const NAME = ${JSON.stringify(NAME)};`;
const FUNCTIONS = [CONSTANTS, ...WING_FUNCTIONS, wrongAboutWingInCorner, seatOf, noteWing, watchWing];

function condition(call) {
  return inPage(call, { functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function untilWingSitsOn(tab, seat, when) {
  await tab.until(`${when} sitzt der fliegende Flügel hier: ${seat}`, condition(`Boolean(flyingWing()) && window.flight.route.at(-1) === ${JSON.stringify(seat)}`));
}

async function untilFixedWingInCorner(tab, when) {
  await tab.evaluate(`document.querySelector('${SHIELD}').scrollIntoView({ behavior: "instant", block: "start" })`);
  await tab.until(`${when} sitzt der feste Flügel beim Schutz frei oben rechts`, inPage("!flyingWing() && wrongAboutWingInCorner().length === 0", { scope: SHIELD, functions: FUNCTIONS }));
}

function flightTests(inTab) {
  test("Ein Klick auf den Flügel trifft, was darunter liegt, und ein Vorleseprogramm erfährt nichts von ihm", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await tab.evaluate(`addEventListener("click", (event) => { window.clicked = event.target.tagName; }, true)`);
      const wing = await ask(tab, "flyingWing()");
      await tab.clickAt((wing.left + wing.right) / HALF, (wing.top + wing.bottom) / HALF);
      assert.notEqual(await tab.evaluate("window.clicked ?? null"), null, "Der Klick kam nirgends an");
      assert.notEqual(await tab.evaluate("window.clicked"), "CANVAS", "Der Flügel fängt den Klick ab");
      const spoken = await tab.readAloud("document.body");
      assert.deepEqual(spoken.filter(({ role }) => role === "Canvas"), [], "Der Flügel wird vorgelesen");
      assert.ok(spoken.some(({ role, name }) => role === "link" && name === HOME_LINK), `Das Logo heißt für ein Vorleseprogramm nicht mehr „${HOME_LINK}“`);
    }));
}

function wayTests(inTab) {
  for (const { size, wingless } of [{ size: LAPTOP, wingless: [] }, { size: HALF_WINDOW, wingless: NO_ROOM_IN_HALF_WINDOW }, { size: PHONE, wingless: [] }]) {
    test(`${size.width}×${size.height}: Vom Ablauf bis zum Schluss und zurück sitzt genau ein Flügel an seinem Platz, über den Tarifen, über den Fragen, über den Wünschen und groß im Schluss, und verdeckt keinen Text, nur beim Schutz im halben Fenster ist keiner`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingFollowsDownAndUp(tab, { wingless });
      }));
  }
}

function fixedWingTests(inTab) {
  test("Mit „weniger Bewegung“ hebt der Flügel nicht ab und bleibt im Logo", { timeout: ZEITGRENZE_MS }, () =>
    inTab({ testuhr: true }, async (tab) => {
      await uhrVorstellen(tab, LONGER_THAN_TAKEOFF_MS);
      assert.equal((await tab.evaluate("window.flight")).route.at(-1), NAME, "Ohne die Einstellung ist der Flügel nach derselben Zeit nicht beim Namen");
      await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await tab.reload();
      await uhrVorstellen(tab, LONGER_THAN_TAKEOFF_MS);
      assert.deepEqual((await tab.evaluate("window.flight")).route, [], "Trotz „weniger Bewegung“ fliegt der Flügel");
      assert.ok(await ask(tab, "isShown(logoWing())"), "Dem Logo fehlt sein Flügel");
    }));

  test("Mit „weniger Bewegung“ sitzen im Ablauf, beim Schutz und im Schluss die festen Flügel an ihrem Platz", () =>
    inTab({ reducedMotion: true }, async (tab) => {
      await untilFixedWingInCorner(tab, "Mit „weniger Bewegung“");
      await assertOnlyFixedWings(tab);
    }));
}

describe("Startseite am Desktop: der Flügel", { skip: SKIP, concurrency: 3 }, () => {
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

  async function inTab({ path = HOME, testuhr = false, reducedMotion = false }, check) {
    const tab = await browser.openTab({ ...LAPTOP, reducedMotion, beforeScripts: [condition("watchWing()")] });
    try {
      if (testuhr) await uhrAnhalten(tab);
      assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    } finally {
      await tab.close();
    }
  }

  flightTests(inTab);
  wayTests(inTab);
  fixedWingTests(inTab);
});
