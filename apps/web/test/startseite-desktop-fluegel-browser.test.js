import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assertClean, clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO } from "./startbildschirm-im-browser.js";
import { chooseLanguage, DESKTOP_VERSION, HALF, inPage, wingOnAnkle } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const WIDEST_WITHOUT_FLIGHT = Object.freeze({ width: 1259, height: 800 });
const LONGER_THAN_TAKEOFF_MS = 4000;
const TOLERANCE_PX = 1;
const PHONE_TOP = 0.34;
const SCROLL_STEP_PX = 40;
const HOME_LINK = "Hermes by Sundartha, to the homepage";

const LOGO = "Logo";
const NAME = "Name des Assistenten";
const ANKLE = "Hermes’ Knöchel";
const PHONES = Object.freeze({ tagesplan: "Telefon im Schlafzimmer", "telefon-koch": "Telefon des Kochs", "telefon-kleopatra": "Telefon im Senat" });
const WAY_DOWN = Object.freeze([NAME, ...Object.values(PHONES), ANKLE]);
const SHIELD = `${DESKTOP_VERSION} .schutz`;

function logoWing() {
  return document.querySelector("header .marke img");
}

function assistantName() {
  const names = Object.values(ASSISTANT_OF_LOGO);
  return [...document.querySelectorAll(`${DESKTOP_VERSION} h1 *`)].findLast((element) => names.includes(element.textContent.trim()));
}

function isOver(wing, box) {
  const middle = wing.left + wing.width / HALF;
  return middle >= box.left && middle <= box.right + wing.width / HALF;
}

function seatOf(wing) {
  if (!wing) return null;
  const name = assistantName().getBoundingClientRect();
  if (isOver(wing, name) && wing.bottom > name.top && wing.bottom < name.bottom) return NAME;
  for (const [part, seat] of Object.entries(PHONES)) {
    const phone = document.querySelector(`${DESKTOP_VERSION} [data-teil="${part}"]`).getBoundingClientRect();
    if (isOver(wing, phone) && wing.bottom >= phone.top - TOLERANCE_PX && wing.bottom <= phone.top + phone.height * PHONE_TOP) return seat;
  }
  const scope = window.scopeUnderTest;
  window.scopeUnderTest = SHIELD;
  const onAnkle = wingOnAnkle();
  window.scopeUnderTest = scope;
  return onAnkle ? ANKLE : null;
}

function isInSight(element) {
  const box = element.getBoundingClientRect();
  return isShown(element) && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
}

function fixedWingsInSight() {
  const PLACES_WITH_HERMES_ICON = '.telefon, [data-teil="tagesplan"], [data-teil^="telefon-"], [data-teil="hermes-fenster"], [data-teil="blase"]';
  const wings = [logoWing(), ...document.querySelectorAll(`${DESKTOP_VERSION} img[src*="reel-fluegel"]`)];
  return wings.filter((wing) => !wing.closest(PLACES_WITH_HERMES_ICON) && isInSight(wing)).map((wing) => (wing === logoWing() ? LOGO : wing.className || wing.dataset.teil));
}

function middleOf(box) {
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

function isOnLogo(wing) {
  const { logoPlace, route } = window.flight;
  if (!logoPlace || route.length > 0) return false;
  const [here, logo] = [middleOf(wing), middleOf(logoPlace)];
  return Math.hypot(here.left - logo.left, here.top - logo.top) < logoPlace.height;
}

function noteWing(wing) {
  const { route, doubled, blocking } = window.flight;
  const seat = isOnLogo(wing) ? LOGO : seatOf(wing);
  if (route.at(-1) !== seat) route.push(seat);
  const others = fixedWingsInSight();
  if (others.length > 0) doubled.push(`scrollY ${Math.round(scrollY)}: ${others.join(", ")}`);
  const { left, top } = middleOf(wing);
  if (document.elementFromPoint(left, top)?.matches("canvas")) blocking.push(Math.round(scrollY));
}

function watchWing() {
  window.flight = { logoPlace: null, route: [], doubled: [], blocking: [], missingInStory: [] };
  const look = () => {
    requestAnimationFrame(look);
    if (document.readyState === "loading") return;
    if (!window.flight.logoPlace && isShown(logoWing())) window.flight.logoPlace = logoWing().getBoundingClientRect().toJSON();
    const wing = flyingWing();
    if (wing) noteWing(wing);
    else if (isInSight(document.querySelector(`${DESKTOP_VERSION} [data-geschichte]`))) window.flight.missingInStory.push(Math.round(scrollY));
  };
  look();
}

async function scrollSlowlyTo(target) {
  const threeFrames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
  const direction = Math.sign(target - scrollY);
  while (scrollY !== target) {
    const before = scrollY;
    const next = scrollY + direction * SCROLL_STEP_PX;
    scrollTo({ top: direction > 0 ? Math.min(next, target) : Math.max(next, target), behavior: "instant" });
    if (scrollY === before) return;
    await threeFrames();
  }
}

const CONSTANTS = `const TOLERANCE_PX = ${TOLERANCE_PX}; const PHONE_TOP = ${PHONE_TOP}; const SCROLL_STEP_PX = ${SCROLL_STEP_PX};
const DESKTOP_VERSION = ${JSON.stringify(DESKTOP_VERSION)}; const SHIELD = ${JSON.stringify(SHIELD)};
const ASSISTANT_OF_LOGO = ${JSON.stringify(ASSISTANT_OF_LOGO)}; const PHONES = ${JSON.stringify(PHONES)};
const LOGO = ${JSON.stringify(LOGO)}; const NAME = ${JSON.stringify(NAME)}; const ANKLE = ${JSON.stringify(ANKLE)};`;
const FUNCTIONS = [CONSTANTS, logoWing, assistantName, isOver, wingOnAnkle, seatOf, isInSight, fixedWingsInSight, middleOf, isOnLogo, noteWing, watchWing, scrollSlowlyTo];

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
  test("Beim Öffnen hebt der Flügel vom Logo ab und landet auf dem Namen des Assistenten; dabei ist nie ein zweiter zu sehen, und wechseln Assistent oder Sprache, sitzt er auch auf dem neuen Namen", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      const { route, doubled } = await tab.evaluate("window.flight");
      const [first, second, third] = route;
      assert.deepEqual([first, second, third], [LOGO, null, NAME], "Der Flügel fliegt nicht vom Logo durch die Luft (null) auf den Namen");
      assert.deepEqual(doubled, [], "Neben dem fliegenden Flügel ist noch ein fester zu sehen");
      await tab.until("ChatGPT ruft an", condition(`assistantName().textContent.trim() === "ChatGPT"`));
      await untilWingSitsOn(tab, NAME, "Nach dem Wechsel zu ChatGPT");
      await chooseLanguage(tab, "de");
      await untilWingSitsOn(tab, NAME, "Nach „DE“");
    }));

  test("Scrollt man vom Start durch die Geschichte zum Schutz, trägt derselbe Flügel die Anrufe und landet an Hermes’ Knöchel; zurück nimmt er denselben Weg rückwärts, und nie ist ein zweiter zu sehen", () =>
    inTab({}, async (tab) => {
      await untilWingSitsOn(tab, NAME, "Nach dem Abheben");
      const target = await tab.evaluate(`Math.round(document.querySelector('${SHIELD}').getBoundingClientRect().top + scrollY)`);
      const seatsOnTheWay = async (to, last) => {
        await tab.evaluate(`window.flight.route = []`);
        await ask(tab, `scrollSlowlyTo(${to})`);
        await untilWingSitsOn(tab, last, "Am Ende des Wegs");
        const { route } = await tab.evaluate("window.flight");
        assert.ok(route.includes(null), "Zwischen den Plätzen fliegt der Flügel nie");
        const seats = route.filter(Boolean);
        return seats.filter((seat, index) => seat !== seats[index - 1]);
      };
      assert.deepEqual(await seatsOnTheWay(target, ANKLE), WAY_DOWN, "Hinunter sitzt der Flügel nicht nacheinander auf diesen Plätzen");
      assert.deepEqual(await seatsOnTheWay(0, NAME), WAY_DOWN.toReversed(), "Zurück nimmt der Flügel nicht denselben Weg rückwärts");
      const { doubled, blocking, missingInStory } = await tab.evaluate("window.flight");
      assert.deepEqual([...new Set(missingInStory)], [], "An diesen Stellen (scrollY) fehlt der Flügel, obwohl die Geschichte zu sehen ist");
      assert.deepEqual([...new Set(doubled)], [], "Neben dem fliegenden Flügel ist noch ein fester zu sehen");
      assert.deepEqual([...new Set(blocking)], [], "An diesen Stellen (scrollY) fängt der Flügel Klicks ab");
    }));

  test("Ein Link auf /neu/#schutz zeigt den Flügel an Hermes’ Knöchel, und er liegt sichtbar vor dem Bild", () =>
    inTab({ path: `${HOME}#schutz` }, async (tab) => {
      await untilWingSitsOn(tab, ANKLE, "Nach dem Sprung");
      const { left, top, width, height } = await ask(tab, "({ ...flyingWing(), top: flyingWing().top + scrollY })");
      const clip = { "x": left, "y": top, width, height, scale: 1 };
      const photo = async () => (await tab.cdp("Page.captureScreenshot", { clip })).data;
      const withWing = await photo();
      await tab.evaluate(`(() => {
        const withoutWing = new CSSStyleSheet();
        withoutWing.replaceSync("canvas { visibility: hidden !important; }");
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, withoutWing];
      })()`);
      assert.notEqual(withWing, await photo(), "Der Flügel ist gezeichnet, aber etwas verdeckt ihn");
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
