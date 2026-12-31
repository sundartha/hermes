import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assistantName, fixedWingsInSight, isOnLogo, letteringOf, lettersUnderWing, logoWing, middleOf, sitsBesideName, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { assertWingSitsAt, assertWingStaysWholeOnTheWayBack } from "./fluegelweg-im-browser.js";
import { assertClean, clickByText, findChrome, NO_ANSWER, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { ASSISTANT_OF_LOGO, CALLER_FUNCTIONS } from "./startbildschirm-im-browser.js";
import { HALF, inPage, isCovered, scrollToSection, wrongAboutWingInCorner } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const SIZES = [{ width: 430, height: 740 }, PHONE, { width: 375, height: 553 }, { width: 320, height: 568 }];
const LONGER_THAN_TAKEOFF_MS = 5000;
const TABS_AT_ONCE = 3;
const WING_PICTURE = /reel-fluegel/;
const HOME_LINK = "Hermes by Sundartha, to the homepage";

const LOGO = "Logo";
const NAME = "Name";
const START = '[data-fassung="desktop"] [data-anker="top"]';
const SHIELD = '[data-fassung="desktop"] [data-anker="schutz"]';
const STORY = '[data-fassung="desktop"] [data-geschichte]';

const STOPS_ON_THE_WAY = 24;
const FRAMES_TO_CATCH_UP = 40;
const FRAMES_WATCHED = 90;
const SHORT_WAY_BACK_PX = 24;
const HOVER_PX = 25;
const WELL_VISIBLE_PX = 10;
const SWIPE_BACK_PX = 180;
const PERCENT = 100;
const CALM_SHARE_OF_WINDOW = 0.25;

function letteringOfSignIn() {
  const link = [...document.querySelectorAll("header a")].find((element) => ["Sign in", "Anmelden"].includes(element.textContent.trim()));
  return letteringOf([link, ...link.querySelectorAll("*")].findLast((element) => element.textContent.trim() && element.childElementCount === 0));
}

function isOverSignIn() {
  return scrollY === 0 && letteringOfSignIn().some((letter) => flyingWing({ inside: letter }));
}

function seatOf(wing) {
  if (isOnLogo(wing)) return LOGO;
  return sitsBesideName(wing) ? NAME : null;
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

async function shareAcrossWindowAt(place) {
  scrollTo({ top: place, behavior: "instant" });
  await framesPass(FRAMES_TO_CATCH_UP);
  return middleOf(wingInWindow()).left / innerWidth;
}

function noteWing(wing) {
  const { route, doubled, overSignIn, onLetters } = window.flight;
  if (route.includes(NAME)) onLetters.push(...lettersUnderWing());
  const seat = seatOf(wing);
  if (route.at(-1) !== seat) route.push(seat);
  const others = fixedWingsInSight();
  if (others.length > 0) doubled.push(others.join(", "));
  if (isOverSignIn()) overSignIn.push(`${document.documentElement.lang}: ${assistantName().textContent.trim()}`);
}

function watchWing() {
  window.flight = { logoPlace: null, route: [], doubled: [], overSignIn: [], onLetters: [] };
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
  CONSTANTS, ...CALLER_FUNCTIONS, ...WING_FUNCTIONS, wrongAboutWingInCorner, letteringOfSignIn,
  isOverSignIn, seatOf, wingInWindow, storyFillsWindow, isFlyingAlone, framesPass, shareAcrossWindowAt, wingsAtStop, placesWhileStanding, noteWing, watchWing,
];

function condition(call, scope = START) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function untilWingSitsOnName(tab, when, assistants = Object.values(ASSISTANT_OF_LOGO)) {
  const isCalling = `${JSON.stringify(assistants)}.includes(assistantName()?.textContent.trim())`;
  await tab.until(
    `${when} sitzt genau ein Flügel neben dem Namen in der Überschrift`,
    condition(`${isCalling} && Boolean(wingInWindow()) && sitsBesideName(wingInWindow()) && fixedWingsInSight().length === 0`),
  );
}

async function untilWingSitsInCorner(tab, when) {
  await tab.until(`${when} sitzt der fliegende Flügel beim Schutz sichtbar und frei oben rechts, und der feste ist weg`, condition("isFlyingAlone() && wrongAboutWingInCorner().length === 0", SHIELD));
}

async function assertNeverDoubledNorOnText(tab) {
  const { doubled, overSignIn, onLetters } = await tab.evaluate("window.flight");
  assert.deepEqual([...new Set(doubled)], [], "Neben dem fliegenden Flügel ist noch ein fester zu sehen");
  assert.deepEqual([...new Set(overSignIn)], [], "Der Flügel liegt über „Sign in“ oder „Anmelden“, während diese Assistenten anrufen");
  assert.deepEqual([...new Set(onLetters)], [], "Der Flügel verdeckt Buchstaben des Namens");
}

function clean(tab) {
  return assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
}

function landingTests(onPhone) {
  for (const { width, height } of SIZES) {
    test(`${width}×${height}: Wechselt der Assistent oder die Sprache, sitzt der Flügel danach neben dem neuen Namen und verdeckt nie einen Buchstaben, auch nicht „Sign in“ oder „Anmelden“`, () =>
      onPhone({ width, height }, async (tab) => {
        const waiting = new Set(Object.values(ASSISTANT_OF_LOGO));
        while (waiting.size > 0) {
          await untilWingSitsOnName(tab, `Ruft ${[...waiting].join(" oder ")} an,`, [...waiting]);
          waiting.delete(await ask(tab, "assistantName().textContent.trim()"));
          await clean(tab);
          for (const lang of ["de", "en"]) {
            assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
            await untilWingSitsOnName(tab, `Nach „${lang.toUpperCase()}“`);
          }
        }
        await assertNeverDoubledNorOnText(tab);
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

function assertOneWingAtMost(stops, direction) {
  const inStory = stops.filter((stop) => stop.inStory);
  assert.ok(inStory.length > 1, "An keiner Haltestelle füllt die Geschichte das Fenster, der Test misst nichts");
  assert.deepEqual(stops.filter(({ flying, fixed }) => fixed.length + Number(flying) > 1), [], `${direction}: Es sind zwei Flügel zugleich zu sehen`);
}

function flyingAlongTests(onPhone) {
  test("Scrollt man durch die Geschichte zum Schutz und zurück, sind nirgends zwei Flügel zugleich zu sehen; am Ende sitzt der fliegende frei oben rechts, zurück am Anfang sitzt er neben dem Namen", () =>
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
      await untilWingSitsInCorner(tab, "Unten angekommen");
      assertOneWingAtMost(await walk(places.toReversed()), "Hinauf");
      await untilWingSitsOnName(tab, "Wieder oben");
    }));

  test("Auf dem Weg vom Startbildschirm zur Geschichte gleitet der Flügel an Telefon und Kopf vorbei und springt nirgends zur Seite", () =>
    onPhone({ touch: false }, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem Laden");
      const story = await tab.evaluate(`document.querySelector('${STORY}').getBoundingClientRect().top + scrollY`);
      const shares = [];
      for (let stop = 0; stop < STOPS_ON_THE_WAY; stop += 1) shares.push(await ask(tab, `shareAcrossWindowAt(${(story * stop) / STOPS_ON_THE_WAY})`));
      const leap = Math.max(...shares.slice(1).map((share, stop) => Math.abs(share - shares[stop])));
      assert.ok(leap <= CALM_SHARE_OF_WINDOW, `Der Flügel springt um ${Math.round(leap * PERCENT)} % der Fensterbreite zur Seite, erwartet sind höchstens ${CALM_SHARE_OF_WINDOW * PERCENT} %`);
    }));

  test("Hält man den Finger kurz vor dem Schutz still, bleibt der Flügel dort sichtbar und fast auf der Stelle", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await scrollToSection(tab, "schutz");
      await untilWingSitsInCorner(tab, "Im Schutz");
      await tab.swipe(SHORT_WAY_BACK_PX, {
        beforeLettingGo: async () => {
          await tab.until("Kurz vor dem Schutz ist genau ein Flügel zu sehen", condition("isFlyingAlone()", SHIELD));
          const places = await ask(tab, "placesWhileStanding()");
          assert.ok(places.every(Boolean), "Der Flügel verschwindet, während man stehen bleibt");
          const [first] = places;
          const farthest = Math.max(...places.map(({ left, top }) => Math.hypot(left - first.left, top - first.top)));
          assert.ok(farthest > 0, "Der Flügel steht starr in der Luft");
          assert.ok(farthest <= HOVER_PX, `Der Flügel fliegt ${Math.round(farthest)} px weiter, obwohl niemand scrollt`);
        },
      });
      await scrollToSection(tab, "schutz");
      await untilWingSitsInCorner(tab, "Zurück im Schutz");
    }));

  test("Ein Link auf /#preise zeigt den Flügel neben der Überschrift, ohne Text zu verdecken; scrollt man von dort zum Schutz, sitzt er dort frei oben rechts", () =>
    onPhone({ path: `${HOME}#preise` }, async (tab) => {
      await tab.until("Der Link führt zu den Tarifen", `document.getElementById("preise").contains(document.elementFromPoint(innerWidth / ${HALF}, innerHeight / ${HALF}))`);
      await tab.until("Bei den Tarifen ist der fliegende Flügel zu sehen", condition("Boolean(wingInWindow())"));
      await assertWingSitsAt(tab, ["preise"], { when: "Nach dem Sprung" });
      await scrollToSection(tab, "schutz");
      await untilWingSitsInCorner(tab, "Von den Tarifen zurückgescrollt,");
    }));

  test("Wischt man von den Wünschen Abschnitt für Abschnitt zurück, bleibt der Flügel unterwegs ganz im Bild", () =>
    onPhone({}, async (tab) => {
      await untilWingSitsOnName(tab, "Nach dem ersten Klingeln");
      await assertWingStaysWholeOnTheWayBack(tab, { narrowestPx: WELL_VISIBLE_PX, swipePx: SWIPE_BACK_PX });
    }));

  test("Ein Link auf /#schutz zeigt den fliegenden Flügel frei oben rechts", () =>
    onPhone({ path: `${HOME}#schutz` }, (tab) => untilWingSitsInCorner(tab, "Nach dem Sprung")));
}

function restingTests(onPhone) {
  async function assertStaysInLogo(tab, why) {
    await uhrVorstellen(tab, LONGER_THAN_TAKEOFF_MS);
    assert.deepEqual((await tab.evaluate("window.flight")).route, [], `${why} fliegt ein Flügel`);
    assert.ok(await ask(tab, "isShown(logoWing())"), `${why} fehlt dem Logo sein Flügel`);
  }

  test("Mit „weniger Bewegung“ bleibt der Flügel im Logo", { timeout: ZEITGRENZE_MS }, () =>
    onPhone({ testuhr: true, reducedMotion: true }, (tab) => assertStaysInLogo(tab, "Trotz „weniger Bewegung“")));

  test("Lädt das Bild des Flügels nicht, bleibt der Flügel im Logo", { timeout: ZEITGRENZE_MS }, () =>
    onPhone({ testuhr: true, answer: ({ url }) => (WING_PICTURE.test(url) ? NO_ANSWER : null) }, async (tab) => {
      await assertStaysInLogo(tab, "Ohne geladenes Bild");
      assert.ok(tab.requests.some((url) => WING_PICTURE.test(url)), "Die Seite hat das Bild des Flügels nie angefragt, der Test misst nichts");
    }));
}

describe("Startseite auf dem Handy: Der Flügel landet neben dem Namen und fliegt beim Scrollen mit", { skip: SKIP, concurrency: TABS_AT_ONCE }, () => {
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

  async function onPhone({ path = HOME, testuhr = false, ...options }, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, beforeScripts: [condition("watchWing()")], ...options });
    try {
      if (testuhr) await uhrAnhalten(tab);
      assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await clean(tab);
    } finally {
      await tab.close();
    }
  }

  landingTests(onPhone);
  flyingAlongTests(onPhone);
  restingTests(onPhone);
});
