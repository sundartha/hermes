import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, headingInWindow, isShown, serveSite, shownText, startBrowser, UNKNOWN_ADDRESS, statusExpectedAt } from "./neue-seite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const HOME = "/";
const HOME_AT_PLANS = "/#preise";
const OTHER_PAGE = UNKNOWN_ADDRESS;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const NARROWEST_DESKTOP = Object.freeze({ width: 560, height: 800 });
const WIDEST_PHONE = Object.freeze({ width: 559, height: 800 });
const DESKTOP_MODULE = /\/desktop\.[^/]*\.js$/;
const DESKTOP_MODULE_RAN = `document.querySelector('[data-fassung="desktop"]').hasAttribute("data-geladen")`;
const GROWTH_PX = 600;
const SMALL_DISTANCE_PX = 40;
const HALF = 2;
const MANY_GROWTHS = 12;
const SMALL_GROWTH_PX = 200;
const READING_MS = 1000;
const READ_FOR_A_MOMENT = `performance.getEntriesByType("navigation")[0].loadEventEnd > 0
  && performance.now() - performance.getEntriesByType("navigation")[0].loadEventEnd > ${READING_MS}`;

const INPUTS = Object.freeze({
  "das Mausrad gedreht": (tab) => tab.turnWheel(SMALL_DISTANCE_PX),
  "auf dem Tablet gewischt": (tab) => tab.swipe(SMALL_DISTANCE_PX),
  "eine Taste gedrückt": (tab) => tab.press("Tab"),
});

function jumpIntoStory() {
  const story = [...document.querySelectorAll("[data-geschichte]")].find((candidate) => candidate.checkVisibility()).getBoundingClientRect();
  scrollTo({ top: Math.round(scrollY + story.top + story.height / HALF), behavior: "instant" });
  return scrollY;
}

function growAbove(pixels) {
  document.documentElement.style.overflowAnchor = "none";
  const late = document.createElement("div");
  late.style.height = `${pixels}px`;
  [...document.querySelectorAll("[data-fassung]")].find((candidate) => candidate.checkVisibility()).prepend(late);
}

const JUMP_INTO_STORY = `(() => {
  const HALF = ${HALF};
  return (${jumpIntoStory})();
})()`;
const BROWSER_JUMPS_LATE = `addEventListener("load", () => { window.lateJump = ${JUMP_INTO_STORY}; });`;

const wordingOf = (parts) => parts.map((part) => part.text ?? part).join("");
const headingSeen = (key) => `(() => {
  const HALF = ${HALF};
  ${isShown}
  ${shownText}
  return (${headingInWindow})(${JSON.stringify(wordingOf(STRINGS.en[key]))});
})()`;
const PLANS_HEADING_SEEN = headingSeen("tarif.titel");
const PLANS = Object.freeze({ name: "der Tarife", seen: PLANS_HEADING_SEEN });
const GET_STARTED = Object.freeze({ name: "von „Wie dein Assistent zum Hörer greift“", seen: headingSeen("ablauf.titel") });
const QUESTIONS = Object.freeze({ name: "der Fragen", seen: headingSeen("fragen.titel") });
const SECTIONS = Object.freeze({ "#preise": PLANS, "#loslegen": GET_STARTED, "#fragen": QUESTIONS });
const SECTIONS_OF_FORMER_HOME = Object.freeze({
  "#pricing": PLANS,
  "#so-funktionierts": GET_STARTED,
  "#idea": GET_STARTED,
  "#uses": GET_STARTED,
  "#setup": GET_STARTED,
  "#chatgpt": GET_STARTED,
});

const FORMER_PAGES = Object.freeze({ "/preise": PLANS, "/registrieren": PLANS, "/so-funktionierts": GET_STARTED });

async function openPage(tab, path) {
  assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
}

function waitForPlans(tab, when) {
  return tab.until(`${when}: Die Überschrift der Tarife ist im Fenster zu sehen`, PLANS_HEADING_SEEN);
}

async function openAtPlansAndRead(tab) {
  await openPage(tab, HOME_AT_PLANS);
  await waitForPlans(tab, "Nach dem Öffnen von /#preise");
  await tab.until("Die Seite ist seit einem Moment fertig geladen", READ_FOR_A_MOMENT);
}

async function growStory(tab, pixels = GROWTH_PX) {
  await tab.evaluate(`(${growAbove})(${pixels})`);
  await tab.settle();
}

async function scrollIntoStory(tab) {
  const position = await tab.evaluate(JUMP_INTO_STORY);
  assert.ok(position > LAPTOP.height, `Über den Tarifen ist kein Platz zum Scrollen (${position} px)`);
  await tab.settle();
  return position;
}

async function assertStaysAt(tab, position, when) {
  await tab.settle();
  assert.equal(await tab.evaluate("Math.round(scrollY)"), position, `${when} steht die Seite nicht mehr dort, wo man war`);
}

async function letDesktopModuleRun(tab, held) {
  assert.ok(held.count() > 0, "Das Desktop-Modul wurde nicht zurückgehalten, der Test misst nichts");
  assert.equal(await tab.evaluate(DESKTOP_MODULE_RAN), false, "Das Desktop-Modul lief schon, der Test misst nichts");
  held.release();
  await tab.until("Das Desktop-Modul ist geladen", DESKTOP_MODULE_RAN);
  await tab.settle();
}

function inputTests(inTab) {
  for (const [what, act] of Object.entries(INPUTS)) {
    test(`Hat man nach dem Öffnen von /#preise ${what}, holt die Seite einen nicht zurück, auch wenn danach noch etwas lädt oder wächst`, () =>
      inTab(LAPTOP, async (tab) => {
        const held = tab.hold(DESKTOP_MODULE);
        await openPage(tab, HOME_AT_PLANS);
        await waitForPlans(tab, "Nach dem Öffnen von /#preise");
        await act(tab);
        const position = await scrollIntoStory(tab);
        await growStory(tab);
        await assertStaysAt(tab, position, "Nach der Eingabe");
        await letDesktopModuleRun(tab, held);
        await growStory(tab);
        await assertStaysAt(tab, position, "Nach dem Laden des Desktop-Moduls");
      }));
  }

  test("Dasselbe gilt, wenn man erst nach dem Laden des Desktop-Moduls das Mausrad dreht", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await waitForPlans(tab, "Nach dem Öffnen von /#preise");
      await tab.until("Das Desktop-Modul ist geladen", DESKTOP_MODULE_RAN);
      await tab.turnWheel(SMALL_DISTANCE_PX);
      const position = await scrollIntoStory(tab);
      await growStory(tab);
      await assertStaysAt(tab, position, "Nach der Eingabe");
    }));
}

function noInputTests(inTab) {
  for (const size of [LAPTOP, PHONE]) {
    test(`Bei ${size.width} px /#preise gelesen und ohne Finger, Rad oder Taste weggescrollt (etwa per Vorleseprogramm oder Suche): Die Seite holt einen nicht zurück, auch wenn sie danach wächst`, () =>
      inTab(size, async (tab) => {
        await openAtPlansAndRead(tab);
        const position = await scrollIntoStory(tab);
        await assertStaysAt(tab, position, "Nach dem Wegscrollen");
        await growStory(tab);
        await assertStaysAt(tab, position, "Nachdem die Seite darüber gewachsen ist");
      }));
  }

  for (const [from, to] of [[PHONE, PHONE_SIDEWAYS], [PHONE_SIDEWAYS, PHONE]]) {
    test(`Dreht man das Handy nach dem Öffnen von /#preise (${from.width}×${from.height} auf ${to.width}×${to.height}), stehen die Tarife weiter im Fenster, auch wenn die Seite danach wächst`, () =>
      inTab(from, async (tab) => {
        await openAtPlansAndRead(tab);
        await tab.resize(to);
        await waitForPlans(tab, "Nach dem Drehen");
        await growStory(tab);
        await waitForPlans(tab, "Nachdem die Seite nach dem Drehen gewachsen ist");
      }));
  }

  test(`Wächst die Seite über den Tarifen ${MANY_GROWTHS}-mal nacheinander, bleibt ihre Überschrift nach /#preise im Fenster`, () =>
    inTab(LAPTOP, async (tab) => {
      await openAtPlansAndRead(tab);
      for (let count = 1; count <= MANY_GROWTHS; count += 1) {
        await growStory(tab, SMALL_GROWTH_PX);
        await waitForPlans(tab, `Nach dem ${count}. Wachsen`);
      }
    }));

  test("Springt der Browser am Ende des Ladens von /#preise noch an eine falsche Stelle (wie Safari in einem neuen Tab), steht die Seite danach auf den Tarifen", () =>
    inTab({ ...PHONE, beforeScripts: [BROWSER_JUMPS_LATE] }, async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      assert.ok((await tab.evaluate("window.lateJump")) > PHONE.height, "Der falsche Sprung blieb aus, der Test misst nichts");
      await waitForPlans(tab, "Nach dem falschen Sprung");
      await tab.until("Die Seite ist seit einem Moment fertig geladen", READ_FOR_A_MOMENT);
      await waitForPlans(tab, "Einen Moment nach dem falschen Sprung");
    }));
}

function anchorOwnerTests(inTab) {
  for (const first of [LAPTOP, PHONE]) {
    test(`Bei ${first.width} px geöffnet und das Fenster gezogen: #preise gehört immer genau dem sichtbaren Tarif-Abschnitt, ein Verweis darauf springt dorthin`, () =>
      inTab(first, async (tab) => {
        await openPage(tab, HOME);
        for (const size of [first, PHONE, LAPTOP, WIDEST_PHONE, NARROWEST_DESKTOP, PHONE, LAPTOP]) {
          await tab.resize(size);
          const owners = await tab.evaluate(`[...document.querySelectorAll('[id="preise"]')].map((element) => ({
            fassung: element.closest("[data-fassung]")?.dataset.fassung,
            sichtbar: element.checkVisibility(),
          }))`);
          const fassung = size.width >= NARROWEST_DESKTOP.width ? "desktop" : "handy";
          assert.deepEqual(owners, [{ fassung, sichtbar: true }], `Bei ${size.width} px gehört das Sprungziel #preise der falschen Fassung`);
        }
        await tab.evaluate(`void (location.hash = "#preise")`);
        await waitForPlans(tab, "Nach dem Sprung innerhalb der Seite");
      }));
  }
}

describe("Ein Link auf einen Abschnitt der Startseite landet am Desktop dort", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-sprungmarke-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab(size, visit) {
    const tab = await browser.openTab(size);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  for (const [anchor, { name, seen }] of Object.entries({ ...SECTIONS, ...SECTIONS_OF_FORMER_HOME })) {
    test(`${HOME}${anchor} zeigt die Überschrift ${name}, auch wenn die Seite darüber vor oder nach dem Laden des Desktop-Moduls noch wächst`, () =>
      inTab(LAPTOP, async (tab) => {
        const waitForHeading = (when) => tab.until(`${when}: Die Überschrift ${name} ist im Fenster zu sehen`, seen);
        const held = tab.hold(DESKTOP_MODULE);
        await openPage(tab, `${HOME}${anchor}`);
        await waitForHeading(`Nach dem Öffnen von ${HOME}${anchor}`);
        await growStory(tab);
        await waitForHeading("Nachdem die Seite darüber gewachsen ist");
        await letDesktopModuleRun(tab, held);
        await waitForHeading("Nach dem Laden des Desktop-Moduls");
        await growStory(tab);
        await waitForHeading("Nachdem die Seite darüber noch einmal gewachsen ist");
        assert.deepEqual(tab.scriptErrors, [], `Mit ${anchor} bricht ein Skript ab`);
      }));
  }

  for (const [path, { name, seen }] of Object.entries(FORMER_PAGES)) {
    test(`${path} führt auf die Startseite und zeigt die Überschrift ${name}`, () =>
      inTab(LAPTOP, async (tab) => {
        await openPage(tab, path);
        await tab.until(`${path} führt auf die Startseite`, `location.pathname === "${HOME}"`);
        await tab.until("Das Desktop-Modul ist geladen", DESKTOP_MODULE_RAN);
        await tab.settle();
        await tab.until(`Von ${path} aus ist die Überschrift ${name} im Fenster zu sehen`, seen);
      }));
  }

  inputTests(inTab);
  noInputTests(inTab);

  test("Nach Neuladen und nach „Zurück“ steht die Seite dort, wo man zuletzt war, nicht wieder auf den Tarifen", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await waitForPlans(tab, "Nach dem Öffnen von /#preise");
      await tab.turnWheel(SMALL_DISTANCE_PX);
      const position = await scrollIntoStory(tab);
      await tab.reload();
      await assertStaysAt(tab, position, "Nach dem Neuladen");
      await openPage(tab, OTHER_PAGE);
      await tab.back(HOME_AT_PLANS);
      await assertStaysAt(tab, position, "Nach „Zurück“");
    }));

  for (const anchor of ["", "#gibt-es-nicht", "#%"]) {
    test(`${HOME}${anchor} bleibt oben, holt niemanden zurück, und kein Skript bricht ab`, () =>
      inTab(LAPTOP, async (tab) => {
        await openPage(tab, `${HOME}${anchor}`);
        await assertStaysAt(tab, 0, "Nach dem Öffnen");
        const position = await scrollIntoStory(tab);
        await growStory(tab);
        await assertStaysAt(tab, position, "Nach dem Scrollen");
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      }));
  }

  anchorOwnerTests(inTab);
});
