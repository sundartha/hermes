import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { fixedWingsInSight, isOnLogo, lettersUnderWing, logoWing, sitsBesideName, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import {
  assertOnlyFixedWings, assertWingEntersStoryInSight, assertWingEvadesHeading, assertWingFollowsDownAndUp, assertWingFollowsNewHeading, assertWingKeepsPlaceBetweenPlansQuestionsAndWishes, assertWingSitsBesideWishHeading, assertWingLeavesOnceAtMostAfterStory, assertWingPassesNoFaceAfterStory, assertWingSitsAboveTitle, assertWingStaysWhenPageMovesOnePx,
  assertWingTravelsInSight,
} from "./fluegelweg-im-browser.js";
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
const HALF_LAPTOP_SCREEN = Object.freeze({ width: 900, height: 1043 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const LARGE_PHONE = Object.freeze({ width: 430, height: 932 });
const NARROW_PHONE = Object.freeze({ width: 360, height: 740 });
const NO_ROOM_IN_HALF_WINDOW = ["schutz"];
const WIDER_THAN_SCROLLBAR_PX = 16;
const WELL_VISIBLE_PX = 30;
const WELL_VISIBLE_ON_PHONE_PX = 10;
const LONGER_THAN_TAKEOFF_MS = 4000;
const HOME_LINK = "Hermes by Sundartha, to the homepage";

const LOGO = "Logo";
const NAME = "Name des Assistenten";
const SHIELD = `${DESKTOP_VERSION} .schutz`;
const STORY = `${DESKTOP_VERSION} [data-geschichte]`;
const STOPS_IN_STORY = 16;
const FRAMES_PER_STOP = 10;
const FRAMES_AFTER_JUMP = 30;

function seatOf(wing) {
  return wing && sitsBesideName(wing) ? NAME : null;
}

function noteWing(wing) {
  const { route, onLetters } = window.flight;
  onLetters.push(...lettersUnderWing());
  const seat = isOnLogo(wing) ? LOGO : seatOf(wing);
  if (route.at(-1) !== seat) route.push(seat);
}

function watchWing() {
  window.flight = { logoPlace: null, route: [], onLetters: [] };
  const look = () => {
    requestAnimationFrame(look);
    if (document.readyState === "loading") return;
    if (!window.flight.logoPlace && isShown(logoWing())) window.flight.logoPlace = logoWing().getBoundingClientRect().toJSON();
    const wing = flyingWing();
    if (wing) noteWing(wing);
  };
  look();
}

async function wingsOnTheWay(places, framesPerStop) {
  const seen = [];
  for (const place of places) {
    scrollTo({ top: place, behavior: "instant" });
    for (let frame = 0; frame < framesPerStop; frame += 1) {
      await new Promise((done) => requestAnimationFrame(done));
      await new Promise((done) => setTimeout(done));
      seen.push({ place: Math.round(place), fixed: fixedWingsInSight() });
    }
    const inside = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    Object.assign(seen.at(-1), { rests: true, flying: Boolean(flyingWing({ inside })) });
  }
  return seen;
}

const CONSTANTS = `const ASSISTANT_OF_LOGO = ${JSON.stringify(ASSISTANT_OF_LOGO)}; const LOGO = ${JSON.stringify(LOGO)}; const NAME = ${JSON.stringify(NAME)};`;
const FUNCTIONS = [CONSTANTS, ...WING_FUNCTIONS, wrongAboutWingInCorner, seatOf, noteWing, watchWing, wingsOnTheWay];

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
  test("Während der Reihe nach alle vier Assistenten anrufen, liegt der Flügel nie auf einem Buchstaben ihres Namens, auch nicht beim Weiterfliegen", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await tab.evaluate("window.flight.onLetters.length = 0");
      const waiting = new Set(Object.values(ASSISTANT_OF_LOGO));
      while (waiting.size > 0) {
        const names = JSON.stringify([...waiting]);
        await tab.until(`Der Flügel sitzt neben einem dieser Namen: ${names}`, condition(`${names}.includes(assistantName().textContent.trim()) && Boolean(flyingWing()) && sitsBesideName(flyingWing())`));
        waiting.delete(await ask(tab, "assistantName().textContent.trim()"));
      }
      assert.deepEqual([...new Set(await tab.evaluate("window.flight.onLetters"))], [], "Der Flügel verdeckt Buchstaben");
    }));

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

function storyTests(inTab) {
  test("Scrollt man langsam oder in Sprüngen durch die Geschichte, hinunter und hinauf, ist immer genau ein Flügel zu sehen: der fliegende", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      const { top, way } = await tab.evaluate(`(() => {
        const { top, height } = document.querySelector('${STORY}').getBoundingClientRect();
        return { top: top + scrollY, way: height - innerHeight };
      })()`);
      assert.ok(way > 0, "Die Geschichte ist nicht länger als das Fenster, der Test misst nichts");
      const down = [...Array(STOPS_IN_STORY + 1).keys()].map((stop) => top + (way * stop) / STOPS_IN_STORY);
      const walks = [
        ["Hinunter", down, FRAMES_PER_STOP],
        ["Hinauf", down.toReversed(), FRAMES_PER_STOP],
        ["In Sprüngen", [top, top + way, top, top + way / HALF, top + way], FRAMES_AFTER_JUMP],
        ["Ohne Halt", [...down.toReversed(), ...down], 1],
      ];
      for (const [walk, places, frames] of walks) {
        const seen = await ask(tab, `wingsOnTheWay(${JSON.stringify(places)}, ${frames})`);
        assert.deepEqual(seen.filter(({ fixed }) => fixed.length > 0), [], `${walk}: Neben dem fliegenden Flügel ist noch ein fester zu sehen`);
        assert.deepEqual(seen.filter(({ rests, flying }) => rests && !flying), [], `${walk}: Der fliegende Flügel ist nicht zu sehen`);
      }
    }));
}

function wayTests(inTab) {
  test("360×740: Zwischen dem Ende der Geschichte und dem Ablauf gleitet der Flügel hin und zurück höchstens einmal aus dem Bild", () =>
    inTab({}, async (tab) => {
      await tab.resize(NARROW_PHONE);
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertWingLeavesOnceAtMostAfterStory(tab);
    }));

  for (const { size, wingless } of [{ size: LAPTOP, wingless: [] }, { size: HALF_WINDOW, wingless: NO_ROOM_IN_HALF_WINDOW }, { size: PHONE, wingless: [] }]) {
    test(`${size.width}×${size.height}: Vom Ablauf bis zum Schluss und zurück sitzt genau ein Flügel an seinem Platz, über den Tarifen, über den Fragen, über den Wünschen und groß im Schluss, und verdeckt keinen Text, nur beim Schutz im halben Fenster ist keiner`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingFollowsDownAndUp(tab, { wingless });
      }));
  }

  for (const size of [LAPTOP, HALF_WINDOW, PHONE, NARROW_PHONE, LARGE_PHONE]) {
    test(`${size.width}×${size.height}: Vom Ende der Geschichte zum Ablauf und zurück fliegt der Flügel vor keinem Gesicht vorbei`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingPassesNoFaceAfterStory(tab);
      }));
  }

  for (const { size, wingless } of [{ size: LAPTOP, wingless: [] }, { size: HALF_WINDOW, wingless: ["geschichte", ...NO_ROOM_IN_HALF_WINDOW] }]) {
    test(`${size.width}×${size.height}: Drückt man sich mit der Leertaste vom Ende der Geschichte bis zum Schluss, fliegt der Flügel ganz im Bild mit, außer wo im halben Fenster neben Gesichtern oder beim Schutz kein Platz ist, und liegt unterwegs auf keinem Text`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingTravelsInSight(tab, { narrowestPx: WIDER_THAN_SCROLLBAR_PX, wingless });
      }));
  }

  for (const size of [LAPTOP, HALF_WINDOW, HALF_LAPTOP_SCREEN]) {
    test(`${size.width}×${size.height}: Rollt die Überschrift der Wünsche nach oben hinaus, weicht der Flügel ihr aus, bleibt zu sehen und liegt bei keinem Halt auf einem Text, in beiden Sprachen`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingEvadesHeading(tab, { section: "wuensche", langs: ["de", "en"] });
      }));
  }

  for (const { size, narrowestPx } of [{ size: LAPTOP, narrowestPx: WELL_VISIBLE_PX }, { size: HALF_WINDOW, narrowestPx: WELL_VISIBLE_PX }, { size: PHONE, narrowestPx: WELL_VISIBLE_ON_PHONE_PX }]) {
    test(`${size.width}×${size.height}: Führt die Leertaste vom Startbildschirm in die Geschichte, kommt der Flügel ganz im Bild mit, auch neben einer Bildlaufleiste`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingEntersStoryInSight(tab, { narrowestPx });
      }));
  }

  for (const size of [LAPTOP, HALF_WINDOW, PHONE]) {
    test(`${size.width}×${size.height}: Auf dem Titelbild „Julius Caesar“ sitzt der Flügel groß in der Mitte über der Schrift und berührt sie nicht, in beiden Sprachen`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingSitsAboveTitle(tab, ["de", "en"]);
      }));
  }

  test("Im halb breiten Fenster sitzt der Flügel nach „DE“ und „EN“ weiter oben rechts über den Fragen und verdeckt die neue Überschrift nicht", () =>
    inTab({}, async (tab) => {
      await tab.resize(HALF_WINDOW);
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertWingFollowsNewHeading(tab);
    }));

  for (const { size, stops } of [{ size: LAPTOP, stops: ["schutz", "preise", "fragen", "wuensche", "schluss"] }, { size: HALF_WINDOW, stops: ["preise", "fragen", "wuensche", "schluss"] }]) {
    test(`${size.width}×${size.height}: Rollt man an einem Halt einen Pixel zurück, bleibt der Flügel an seinem Platz, statt zu springen`, () =>
      inTab({}, async (tab) => {
        await tab.resize(size);
        await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
        await assertWingStaysWhenPageMovesOnePx(tab, stops);
      }));
  }

  test("Im halb breiten Fenster steht der Flügel bei den Tarifen, den Fragen und den Wünschen gleich groß an derselben Stelle", () =>
    inTab({}, async (tab) => {
      await tab.resize(HALF_WINDOW);
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertWingKeepsPlaceBetweenPlansQuestionsAndWishes(tab);
    }));

  test("Im halb breiten Fenster sitzt der Flügel bei den Wünschen oben rechts neben der Überschrift und berührt sie nicht, in beiden Sprachen", () =>
    inTab({}, async (tab) => {
      await tab.resize(HALF_WINDOW);
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertWingSitsBesideWishHeading(tab, ["de", "en"]);
    }));
}

function fixedWingTests(inTab) {
  test("Zieht man das Fenster von 1280 auf 390 px und zurück, fliegt der Flügel weiter: oben sitzt er neben dem Namen, beim Schutz sitzt genau einer oben rechts", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Bei 1280 px");
      for (const size of [PHONE, LAPTOP]) {
        await tab.resize(size);
        await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
        await untilWingSitsOn(tab, NAME, `Auf ${size.width} px gezogen`);
        await tab.evaluate(`document.querySelector('${SHIELD}').scrollIntoView({ behavior: "instant", block: "start" })`);
        await tab.until(`Bei ${size.width} px ist beim Schutz genau ein Flügel an seinem Platz`, inPage(`wrongAboutWingInCorner().length === 0 && fixedWingsInSight().length + (flyingWing() ? 1 : 0) === 1`, { scope: SHIELD, functions: FUNCTIONS }));
      }
    }));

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
  storyTests(inTab);
  wayTests(inTab);
  fixedWingTests(inTab);
});
