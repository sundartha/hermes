import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assistantName, fixedWingsInSight, isOnLogo, isOver, logoWing, middleOf, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { assertClean, clickByText, findChrome, NO_ANSWER, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, CALLER_FUNCTIONS, phoneOnStart } from "./startbildschirm-im-browser.js";
import { HALF, inPage, inScope, scrollToSection, wingOnAnkle } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const SIZES = [{ width: 430, height: 740 }, PHONE, { width: 375, height: 553 }, { width: 320, height: 568 }];
const LONGER_THAN_TAKEOFF_MS = 5000;
const TABS_AT_ONCE = 3;
const WING_PICTURE = /reel-fluegel/;
const HOME_LINK = "Hermes by Sundartha, to the homepage";

const LOGO = "Logo";
const NAME = "Ende des Namens";
const START = '[data-fassung="handy"] [data-anker="top"]';
const SHIELD = '[data-fassung="handy"] [data-anker="schutz"]';

function isAtEndOfName(wing) {
  const name = assistantName()?.getBoundingClientRect();
  if (!name) return false;
  const isOnSecondHalf = wing.left + wing.width / HALF > name.left + name.width / HALF;
  return isOnSecondHalf && isOver(wing, name) && wing.bottom > name.top && wing.bottom < name.bottom;
}

function letteringOfSignIn() {
  const link = [...document.querySelectorAll("header a")].find((element) => ["Sign in", "Anmelden"].includes(element.textContent.trim()));
  const range = document.createRange();
  range.selectNodeContents(link);
  const line = range.getBoundingClientRect();
  const pen = document.createElement("canvas").getContext("2d");
  const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(link);
  pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  const ink = pen.measureText(link.textContent.trim());
  const baseline = line.top + (line.height * ink.fontBoundingBoxAscent) / (ink.fontBoundingBoxAscent + ink.fontBoundingBoxDescent);
  return { left: line.left, right: line.right, top: baseline - ink.actualBoundingBoxAscent, bottom: baseline + ink.actualBoundingBoxDescent };
}

function isPhoneDark() {
  const names = Object.values(ASSISTANT_OF_LOGO);
  return !inScope("*").some((element) => phoneOnStart()?.contains(element) && names.includes(element.textContent.trim()));
}

function leavesLogoTooEarly(wing) {
  const { logoPlace, route } = window.flight;
  if (route.includes(NAME) || !isPhoneDark()) return false;
  const [here, logo] = [middleOf(wing), middleOf(logoPlace)];
  return Math.hypot(here.left - logo.left, here.top - logo.top) > logoPlace.height;
}

function isOverSignIn() {
  return scrollY === 0 && Boolean(flyingWing({ inside: letteringOfSignIn() }));
}

function seatOf(wing) {
  if (isOnLogo(wing)) return LOGO;
  return isAtEndOfName(wing) ? NAME : null;
}

function wingInWindow() {
  return flyingWing({ inside: { left: 0, top: 0, right: innerWidth, bottom: innerHeight } });
}

function noteWing(wing) {
  const { route, doubled, overSignIn, beforeRinging } = window.flight;
  const seat = seatOf(wing);
  if (route.at(-1) !== seat) route.push(seat);
  const others = fixedWingsInSight();
  if (others.length > 0) doubled.push(others.join(", "));
  if (isOverSignIn()) overSignIn.push(`${document.documentElement.lang}: ${assistantName().textContent.trim()}`);
  if (leavesLogoTooEarly(wing)) beforeRinging.push(Math.round(performance.now()));
}

function watchWing() {
  window.flight = { logoPlace: null, route: [], doubled: [], overSignIn: [], beforeRinging: [] };
  const look = () => {
    requestAnimationFrame(look);
    if (document.readyState === "loading") return;
    if (window.flight.route.length === 0 && logoWing().offsetWidth > 0) window.flight.logoPlace = logoWing().getBoundingClientRect().toJSON();
    const wing = wingInWindow();
    if (wing) noteWing(wing);
  };
  look();
}

const CONSTANTS = `const LOGO = ${JSON.stringify(LOGO)}; const NAME = ${JSON.stringify(NAME)};`;
const FUNCTIONS = [
  CONSTANTS, ...CALLER_FUNCTIONS, ...WING_FUNCTIONS, wingOnAnkle, isAtEndOfName, letteringOfSignIn, isPhoneDark, leavesLogoTooEarly,
  isOverSignIn, seatOf, wingInWindow, noteWing, watchWing,
];

function condition(call, scope = START) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function untilWingSitsOnName(tab, when, assistant = null) {
  const isCalling = assistant ? `assistantName()?.textContent.trim() === ${JSON.stringify(assistant)}` : "true";
  await tab.until(
    `${when} sitzt genau ein Flügel am Ende des Namens in der Überschrift`,
    condition(`${isCalling} && Boolean(wingInWindow()) && isAtEndOfName(wingInWindow()) && fixedWingsInSight().length === 0`),
  );
}

async function assertNeverDoubledNorOverSignIn(tab) {
  const { doubled, overSignIn } = await tab.evaluate("window.flight");
  assert.deepEqual([...new Set(doubled)], [], "Neben dem fliegenden Flügel ist noch ein fester zu sehen");
  assert.deepEqual([...new Set(overSignIn)], [], "Der Flügel liegt über „Sign in“ oder „Anmelden“, während diese Assistenten anrufen");
}

function clean(tab) {
  return assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
}

function landingTests(onPhone) {
  test("Sobald das Handy klingelt, hebt der Flügel vom Logo ab und landet am Ende des Namens in der Überschrift; dabei ist nie ein zweiter zu sehen", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await tab.until("Der Weg des Flügels ist bis zum Namen aufgezeichnet", `window.flight.route.includes(${JSON.stringify(NAME)})`);
      const { route, beforeRinging } = await tab.evaluate("window.flight");
      const [first, second, third] = route;
      assert.deepEqual([first, second, third], [LOGO, null, NAME], "Der Flügel fliegt nicht vom Logo durch die Luft (null) auf den Namen");
      assert.deepEqual(beforeRinging, [], "Der Flügel verlässt das Logo, während das Handy noch dunkel ist (Millisekunden seit dem Öffnen)");
      await assertNeverDoubledNorOverSignIn(tab);
    }));

  for (const { width, height } of SIZES) {
    test(`${width}×${height}: Wechselt der Assistent oder die Sprache, sitzt der Flügel danach am Ende des neuen Namens und verdeckt „Sign in“ und „Anmelden“ nie`, () =>
      onPhone({ width, height }, async (tab) => {
        for (const assistant of Object.values(ASSISTANT_OF_LOGO)) {
          await untilWingSitsOnName(tab, `Ruft ${assistant} an,`, assistant);
          await clean(tab);
          for (const lang of ["de", "en"]) {
            assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
            await untilWingSitsOnName(tab, `Nach „${lang.toUpperCase()}“`);
          }
        }
        await assertNeverDoubledNorOverSignIn(tab);
      }));
  }

  test("Ein Klick auf den Flügel trifft, was darunter liegt, und ein Vorleseprogramm erfährt nichts von ihm", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await tab.evaluate(`addEventListener("click", (event) => { window.clicked = event.target.tagName; }, true)`);
      const wing = await ask(tab, "wingInWindow()");
      await tab.clickAt((wing.left + wing.right) / HALF, (wing.top + wing.bottom) / HALF);
      const clicked = await tab.evaluate("window.clicked ?? null");
      assert.notEqual(clicked, null, "Der Klick kam nirgends an");
      assert.notEqual(clicked, "CANVAS", "Der Flügel fängt den Klick ab");
      const spoken = await tab.readAloud("document.body");
      assert.deepEqual(spoken.filter(({ role }) => role === "Canvas"), [], "Der Flügel wird vorgelesen");
      assert.ok(spoken.some(({ role, name }) => role === "link" && name === HOME_LINK), `Das Logo heißt für ein Vorleseprogramm nicht mehr „${HOME_LINK}“`);
    }));
}

function leavingTests(onPhone) {
  test("Scrollt man weiter, liegt kein Flügel über den Tarifen, und Hermes im Schutz hat genau einen; zurück am Anfang sitzt er wieder auf dem Namen", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await scrollToSection(tab, "preise");
      await tab.until("Über den Tarifen liegt kein Flügel", condition("!wingInWindow()"));
      await scrollToSection(tab, "schutz");
      await tab.until("Im Schutz ist genau ein Flügel zu sehen, an Hermes’ Knöchel", condition("wingOnAnkle() && fixedWingsInSight().length + (wingInWindow() ? 1 : 0) === 1", SHIELD));
      await scrollToSection(tab, "top");
      await untilWingSitsOnName(tab, "Zurück am Anfang");
    }));

  test("Dreht man das Handy quer, hat das Logo seinen Flügel wieder; zurück im Hochformat und in einem breiten Fenster sitzt genau einer auf dem Namen", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Im Hochformat");
      await tab.resize(PHONE_SIDEWAYS);
      await tab.until("Im Querformat fliegt keiner, und das Logo hat seinen Flügel", condition("!wingInWindow() && isShown(logoWing())"));
      await tab.resize(PHONE);
      await untilWingSitsOnName(tab, "Zurück im Hochformat");
      await tab.resize(LAPTOP);
      await untilWingSitsOnName(tab, "Im breiten Fenster");
    }));
}

function restingTests(onPhone) {
  async function assertStaysInLogo(tab, why) {
    await tab.until("Die Zeit zum Abheben ist verstrichen", `performance.now() > ${LONGER_THAN_TAKEOFF_MS}`);
    assert.deepEqual((await tab.evaluate("window.flight")).route, [], `${why} fliegt ein Flügel`);
    assert.ok(await ask(tab, "isShown(logoWing())"), `${why} fehlt dem Logo sein Flügel`);
  }

  test("Mit „weniger Bewegung“ bleibt der Flügel im Logo", () => onPhone({ reducedMotion: true }, (tab) => assertStaysInLogo(tab, "Trotz „weniger Bewegung“")));

  test("Lädt das Bild des Flügels nicht, bleibt der Flügel im Logo", () =>
    onPhone({ answer: ({ url }) => (WING_PICTURE.test(url) ? NO_ANSWER : null) }, async (tab) => {
      await assertStaysInLogo(tab, "Ohne geladenes Bild");
      assert.ok(tab.requests.some((url) => WING_PICTURE.test(url)), "Die Seite hat das Bild des Flügels nie angefragt, der Test misst nichts");
    }));
}

describe("Startseite /neu/ auf dem Handy: Der Flügel landet auf dem Namen", { skip: SKIP, concurrency: TABS_AT_ONCE }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-fluegel-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(options, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, beforeScripts: [condition("watchWing()")], ...options });
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await clean(tab);
    } finally {
      await tab.close();
    }
  }

  landingTests(onPhone);
  leavingTests(onPhone);
  restingTests(onPhone);
});
