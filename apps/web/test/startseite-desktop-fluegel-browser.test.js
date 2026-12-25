import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assistantName, isOnLogo, isOver, logoWing, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { assertClean, clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO } from "./startbildschirm-im-browser.js";
import { DESKTOP_VERSION, HALF, inPage, wingOnAnkle } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const WIDEST_WITHOUT_FLIGHT = Object.freeze({ width: 1259, height: 800 });
const LONGER_THAN_TAKEOFF_MS = 4000;
const HOME_LINK = "Hermes by Sundartha, to the homepage";

const LOGO = "Logo";
const NAME = "Name des Assistenten";
const SHIELD = `${DESKTOP_VERSION} .schutz`;

function seatOf(wing) {
  if (!wing) return null;
  const name = assistantName().getBoundingClientRect();
  if (isOver(wing, name) && wing.bottom > name.top && wing.bottom < name.bottom) return NAME;
  return null;
}

function noteWing(wing) {
  const { route } = window.flight;
  const seat = isOnLogo(wing) ? LOGO : seatOf(wing);
  if (route.at(-1) !== seat) route.push(seat);
}

function watchWing() {
  window.flight = { logoPlace: null, route: [] };
  const look = () => {
    requestAnimationFrame(look);
    if (document.readyState === "loading") return;
    if (!window.flight.logoPlace && isShown(logoWing())) window.flight.logoPlace = logoWing().getBoundingClientRect().toJSON();
    const wing = flyingWing();
    if (wing) noteWing(wing);
  };
  look();
}

const CONSTANTS = `const ASSISTANT_OF_LOGO = ${JSON.stringify(ASSISTANT_OF_LOGO)}; const LOGO = ${JSON.stringify(LOGO)}; const NAME = ${JSON.stringify(NAME)};`;
const FUNCTIONS = [CONSTANTS, ...WING_FUNCTIONS, wingOnAnkle, seatOf, noteWing, watchWing];

function condition(call) {
  return inPage(call, { functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function untilWingSitsOn(tab, seat, when) {
  await tab.until(`${when} sitzt der fliegende Flügel hier: ${seat}`, condition(`Boolean(flyingWing()) && window.flight.route.at(-1) === ${JSON.stringify(seat)}`));
}

async function untilFixedWingOnAnkle(tab, when) {
  await tab.evaluate(`document.querySelector('${SHIELD}').scrollIntoView({ behavior: "instant", block: "start" })`);
  await tab.until(`${when} sitzt der feste Flügel an Hermes’ Knöchel`, inPage("!flyingWing() && wingOnAnkle()", { scope: SHIELD, functions: FUNCTIONS }));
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

function fixedWingTests(inTab) {
  test("Zieht man das Fenster von 1280 auf 1259 px, stehen nur noch die festen Flügel an Logo und Knöchel; zurück auf 1280 px sitzt wieder genau einer am Knöchel", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Bei 1280 px");
      await tab.resize(WIDEST_WITHOUT_FLIGHT);
      await tab.until("Bei 1259 px fliegt keiner mehr, und das Logo hat seinen Flügel wieder", condition("!flyingWing() && isShown(logoWing())"));
      await untilFixedWingOnAnkle(tab, "Bei 1259 px");
      await tab.resize(LAPTOP);
      await tab.evaluate(`document.querySelector('${SHIELD}').scrollIntoView({ behavior: "instant", block: "start" })`);
      await tab.until("Zurück auf 1280 px sitzt genau ein Flügel am Knöchel", inPage("wingOnAnkle() && fixedWingsInSight().length + (flyingWing() ? 1 : 0) === 1", { scope: SHIELD, functions: FUNCTIONS }));
    }));

  test("Mit „weniger Bewegung“ fliegt kein Flügel: Logo und Knöchel behalten ihre festen", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Ohne die Einstellung");
      await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await tab.reload();
      await tab.until("Die Zeit zum Abheben ist verstrichen", `performance.now() > ${LONGER_THAN_TAKEOFF_MS}`);
      assert.deepEqual((await tab.evaluate("window.flight")).route, [], "Trotz „weniger Bewegung“ fliegt der Flügel");
      assert.ok(await ask(tab, "isShown(logoWing())"), "Dem Logo fehlt sein Flügel");
      await untilFixedWingOnAnkle(tab, "Mit „weniger Bewegung“");
    }));
}

describe("Startseite /neu/ am Desktop: der Flügel", { skip: SKIP, concurrency: 3 }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-fluegel-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab({ path = HOME }, check) {
    const tab = await browser.openTab({ ...LAPTOP, beforeScripts: [condition("watchWing()")] });
    try {
      assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    } finally {
      await tab.close();
    }
  }

  flightTests(inTab);
  fixedWingTests(inTab);
});
