import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assistantName, fixedWingsInSight, isOnLogo, isOver, logoWing, middleOf, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { assertClean, clickByText, findChrome, NO_ANSWER, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, CALLER_FUNCTIONS, phoneOnStart } from "./startbildschirm-im-browser.js";
import { HALF, inPage, inScope, isCovered, scrollToSection, wingOnAnkle } from "./startseite-im-browser.js";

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
const STORY = '[data-fassung="handy"] [data-geschichte]';

const STOPS_ON_THE_WAY = 24;
const FRAMES_TO_CATCH_UP = 40;
const FRAMES_WATCHED = 90;
const HALF_WAY_BACK_PX = 400;
const HOVER_PX = 25;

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

function storyFillsWindow() {
  const { top, bottom } = document.querySelector(STORY).getBoundingClientRect();
  return top <= 0 && bottom >= innerHeight;
}

function isFlyingAlone() {
  const wing = wingInWindow();
  if (!wing || fixedWingsInSight().length > 0) return false;
  return [...document.querySelectorAll("canvas")].some((canvas) => !isCovered(canvas, wing));
}

async function framesPass(count) {
  for (let frame = 0; frame < count; frame += 1) await new Promise((done) => requestAnimationFrame(done));
}

async function wingsAtStop(place) {
  scrollTo({ top: place, behavior: "instant" });
  await framesPass(FRAMES_TO_CATCH_UP);
  return { place: Math.round(scrollY), inStory: storyFillsWindow(), flying: Boolean(wingInWindow()), fixed: fixedWingsInSight() };
}

async function placesWhileStanding() {
  await framesPass(FRAMES_TO_CATCH_UP);
  const places = [];
  for (let frame = 0; frame < FRAMES_WATCHED; frame += 1) {
    await framesPass(1);
    const wing = wingInWindow();
    places.push(wing && middleOf(wing));
  }
  return places;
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
  const frameDone = new MessageChannel();
  const lookAfterPageHasMovedWing = () => frameDone.port2.postMessage(null);
  const look = () => {
    lookAfterPageHasMovedWing();
    if (document.readyState === "loading") return;
    if (window.flight.route.length === 0 && logoWing().offsetWidth > 0) window.flight.logoPlace = logoWing().getBoundingClientRect().toJSON();
    const wing = wingInWindow();
    if (wing) noteWing(wing);
  };
  frameDone.port1.onmessage = () => requestAnimationFrame(look);
  look();
}

const CONSTANTS = `const LOGO = ${JSON.stringify(LOGO)}; const NAME = ${JSON.stringify(NAME)}; const STORY = ${JSON.stringify(STORY)};
const FRAMES_TO_CATCH_UP = ${FRAMES_TO_CATCH_UP}; const FRAMES_WATCHED = ${FRAMES_WATCHED};`;
const FUNCTIONS = [
  CONSTANTS, ...CALLER_FUNCTIONS, ...WING_FUNCTIONS, wingOnAnkle, isAtEndOfName, letteringOfSignIn, isPhoneDark, leavesLogoTooEarly,
  isOverSignIn, seatOf, wingInWindow, storyFillsWindow, isFlyingAlone, framesPass, wingsAtStop, placesWhileStanding, noteWing, watchWing,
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

async function untilWingSitsOnAnkle(tab, when) {
  await tab.until(`${when} sitzt der fliegende Flügel sichtbar an Hermes’ Knöchel, und der feste der Zeichnung ist weg`, condition("isFlyingAlone() && wingOnAnkle()", SHIELD));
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
  test("Scrollt man weiter, liegt kein Flügel über den Tarifen, und im Schutz sitzt der fliegende an Hermes’ Knöchel statt des festen; zurück am Anfang sitzt er wieder auf dem Namen", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await scrollToSection(tab, "preise");
      await tab.until("Über den Tarifen liegt kein Flügel", condition("!wingInWindow()"));
      await scrollToSection(tab, "schutz");
      await untilWingSitsOnAnkle(tab, "Im Schutz");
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

function assertOneWingAtMost(stops, direction) {
  const inStory = stops.filter((stop) => stop.inStory);
  assert.ok(inStory.length > 1, "An keiner Haltestelle füllt die Geschichte das Fenster, der Test misst nichts");
  assert.deepEqual(inStory.filter((stop) => stop.flying), [], `${direction}: Der Flügel der Seite ist zu sehen, während die Geschichte das Fenster füllt`);
  assert.deepEqual(stops.filter(({ flying, fixed }) => fixed.length + Number(flying) > 1), [], `${direction}: Es sind zwei Flügel zugleich zu sehen`);
}

function flyingAlongTests(onPhone) {
  test("Scrollt man durch die Geschichte zum Schutz und zurück, zeigt sie nur ihren eigenen Flügel, und nirgends sind zwei zugleich zu sehen; am Ende sitzt der fliegende am Knöchel, zurück am Anfang auf dem Namen", () =>
    onPhone({ touch: false }, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      const shield = await tab.evaluate(`document.querySelector('${SHIELD}').getBoundingClientRect().top + scrollY`);
      const places = [...Array(STOPS_ON_THE_WAY + 1).keys()].map((stop) => (shield * stop) / STOPS_ON_THE_WAY);
      const walk = async (stops) => {
        const seen = [];
        for (const place of stops) seen.push(await ask(tab, `wingsAtStop(${place})`));
        return seen;
      };
      assertOneWingAtMost(await walk(places), "Hinunter");
      await untilWingSitsOnAnkle(tab, "Unten angekommen");
      assertOneWingAtMost(await walk(places.toReversed()), "Hinauf");
      await untilWingSitsOnName(tab, "Wieder oben");
    }));

  test("Hält man den Finger auf halbem Weg zwischen Geschichte und Schutz still, schwebt der Flügel dort fast auf der Stelle", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await scrollToSection(tab, "schutz");
      await untilWingSitsOnAnkle(tab, "Im Schutz");
      await tab.swipe(HALF_WAY_BACK_PX, {
        beforeLettingGo: async () => {
          await tab.until("Auf halbem Weg ist genau ein Flügel zu sehen, und er sitzt nicht am Knöchel", condition("isFlyingAlone() && !wingOnAnkle()", SHIELD));
          const places = await ask(tab, "placesWhileStanding()");
          assert.ok(places.every(Boolean), "Der Flügel verschwindet, während man stehen bleibt");
          const [first] = places;
          const farthest = Math.max(...places.map(({ left, top }) => Math.hypot(left - first.left, top - first.top)));
          assert.ok(farthest > 0, "Der Flügel steht starr in der Luft");
          assert.ok(farthest <= HOVER_PX, `Der Flügel fliegt ${Math.round(farthest)} px weiter, obwohl niemand scrollt`);
        },
      });
      await scrollToSection(tab, "schutz");
      await untilWingSitsOnAnkle(tab, "Zurück im Schutz");
    }));

  test("Ein Link auf /neu/#preise zeigt nie einen Flügel über den Tarifen; scrollt man von dort zum Schutz, sitzt er an Hermes’ Knöchel", () =>
    onPhone({ path: `${HOME}#preise` }, async (tab) => {
      await tab.until("Die Zeit zum Abheben ist verstrichen", `performance.now() > ${LONGER_THAN_TAKEOFF_MS}`);
      assert.ok(await tab.evaluate(`document.getElementById("preise").contains(document.elementFromPoint(innerWidth / ${HALF}, innerHeight / ${HALF}))`), "Der Link führt nicht zu den Tarifen");
      assert.deepEqual((await tab.evaluate("window.flight")).route, [], "Über den Tarifen war ein Flügel zu sehen");
      await scrollToSection(tab, "schutz");
      await untilWingSitsOnAnkle(tab, "Von den Tarifen zurückgescrollt,");
    }));

  test("Ein Link auf /neu/#schutz zeigt den fliegenden Flügel an Hermes’ Knöchel", () =>
    onPhone({ path: `${HOME}#schutz` }, (tab) => untilWingSitsOnAnkle(tab, "Nach dem Sprung")));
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

describe("Startseite /neu/ auf dem Handy: Der Flügel landet auf dem Namen und fliegt beim Scrollen mit", { skip: SKIP, concurrency: TABS_AT_ONCE }, () => {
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

  async function onPhone({ path = HOME, ...options }, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, beforeScripts: [condition("watchWing()")], ...options });
    try {
      assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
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
  flyingAlongTests(onPhone);
  restingTests(onPhone);
});
