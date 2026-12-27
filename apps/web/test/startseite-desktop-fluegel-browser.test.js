import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assistantName, fixedWingsInSight, isOnLogo, isOver, logoWing, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import {
  assertNothingBelowFooterAfterResizing, assertOnlyFixedWings, assertWingFollowsDownAndUp, assertWingFollowsNewHeading, placesFromShieldToEnd,
} from "./fluegelweg-im-browser.js";
import { assertClean, clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO } from "./startbildschirm-im-browser.js";
import { DESKTOP_VERSION, HALF, inPage, wingOnAnkle } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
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
const STORY = `${DESKTOP_VERSION} [data-geschichte]`;
const STOPS_IN_STORY = 16;
const STOPS_TO_END = 24;
const FRAMES_PER_STOP = 10;
const FRAMES_AFTER_JUMP = 30;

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
const FUNCTIONS = [CONSTANTS, ...WING_FUNCTIONS, wingOnAnkle, seatOf, noteWing, watchWing, wingsOnTheWay];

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

function wayToClosingTests(inTab) {
  test("Vom Schutz bis zum Schluss und zurück sitzt der Flügel in jedem Abschnitt an seinem Platz und verdeckt keinen Text", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertWingFollowsDownAndUp(tab);
    }));

  test("Hält man irgendwo zwischen Schutz und Seitenende an, hinunter oder hinauf, ist genau ein Flügel zu sehen", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      const places = await placesFromShieldToEnd(tab, STOPS_TO_END);
      const seen = await ask(tab, `wingsOnTheWay(${JSON.stringify([...places, ...places.toReversed()])}, ${FRAMES_AFTER_JUMP})`);
      assert.deepEqual(seen.filter(({ rests, flying, fixed }) => fixed.length > 0 || (rests && !flying)), [], "An diesen Stellen fehlt der fliegende Flügel, oder ein fester ist daneben zu sehen");
    }));

  test("Schaltet man bei den Fragen die Sprache um, sitzt der Flügel danach neben der neuen Überschrift", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertWingFollowsNewHeading(tab);
    }));

  test("Ändert man bei den Fragen oder am Seitenende die Größe des Fensters, bleibt unter dem Fuß nichts frei", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      await assertNothingBelowFooterAfterResizing(tab, [{ width: 1280, height: 650 }, { width: 1280, height: 1000 }, { width: 1600, height: 1000 }, { width: 1280, height: 650 }, LAPTOP]);
    }));
}

function fixedWingTests(inTab) {
  for (const [why, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false }, "Bei 1259 px Breite": WIDEST_WITHOUT_FLIGHT })) {
    test(`${why} stehen die Flügel fest im Schutz, in Abschnitt 4 und im Schluss`, () => inTab(options, assertOnlyFixedWings));
  }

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

describe("Startseite am Desktop: der Flügel", { skip: SKIP, concurrency: 3 }, () => {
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

  async function inTab({ path = HOME, scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...LAPTOP, beforeScripts: [condition("watchWing()")], ...options });
    try {
      assert.equal(await tab.open(path, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      if (scripts) assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    } finally {
      await tab.close();
    }
  }

  flightTests(inTab);
  storyTests(inTab);
  wayToClosingTests(inTab);
  fixedWingTests(inTab);
});
