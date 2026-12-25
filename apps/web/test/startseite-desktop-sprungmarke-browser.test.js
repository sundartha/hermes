import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const HOME = "/neu/";
const HOME_AT_PLANS = "/neu/#preise";
const OTHER_PAGE = "/neu/404/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const NARROWEST_DESKTOP = Object.freeze({ width: 560, height: 800 });
const WIDEST_PHONE = Object.freeze({ width: 559, height: 800 });
const DESKTOP_MODULE = /\/desktop\.[^/]*\.js$/;
const DESKTOP_MODULE_RAN = `document.querySelector('[data-fassung="desktop"]').hasAttribute("data-geladen")`;
const GROWTH_PX = 600;
const SMALL_DISTANCE_PX = 40;
const HALF = 2;

const INPUTS = Object.freeze({
  "das Mausrad gedreht": (tab) => tab.turnWheel(SMALL_DISTANCE_PX),
  "auf dem Tablet gewischt": (tab) => tab.swipe(SMALL_DISTANCE_PX),
  "eine Taste gedrückt": (tab) => tab.press("Tab"),
});

function headingInWindow(wording) {
  const heading = [...document.querySelectorAll("h2")].find((candidate) => isShown(candidate) && shownText(candidate) === wording);
  if (!heading) return false;
  const box = heading.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / HALF, box.top + box.height / HALF);
  return box.top >= 0 && box.bottom <= innerHeight && heading.contains(hit);
}

function growAbove(pixels) {
  document.documentElement.style.overflowAnchor = "none";
  const late = document.createElement("div");
  late.style.height = `${pixels}px`;
  document.querySelector('[data-fassung="desktop"]').prepend(late);
}

const PLANS_HEADING_PARTS = STRINGS.en["tarif.titel"];
const PLANS_HEADING = PLANS_HEADING_PARTS.map((part) => part.text ?? part).join("");
const PLANS_HEADING_SEEN = `(() => {
  const HALF = ${HALF};
  ${isShown}
  ${shownText}
  return (${headingInWindow})(${JSON.stringify(PLANS_HEADING)});
})()`;

async function openPage(tab, path) {
  assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
}

function waitForPlans(tab, when) {
  return tab.until(`${when}: Die Überschrift der Tarife ist im Fenster zu sehen`, PLANS_HEADING_SEEN);
}

async function growStory(tab) {
  await tab.evaluate(`(${growAbove})(${GROWTH_PX})`);
  await tab.settle();
}

async function scrollIntoStory(tab) {
  const position = await tab.evaluate(`(() => {
    const story = document.querySelector('[data-geschichte="desktop"]').getBoundingClientRect();
    scrollTo({ top: Math.round(scrollY + story.top + story.height / ${HALF}), behavior: "instant" });
    return scrollY;
  })()`);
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
    test(`Hat man nach dem Öffnen von /neu/#preise ${what}, holt die Seite einen nicht zurück, auch wenn danach noch etwas lädt oder wächst`, () =>
      inTab(LAPTOP, async (tab) => {
        const held = tab.hold(DESKTOP_MODULE);
        await openPage(tab, HOME_AT_PLANS);
        await waitForPlans(tab, "Nach dem Öffnen von /neu/#preise");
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
      await waitForPlans(tab, "Nach dem Öffnen von /neu/#preise");
      await tab.until("Das Desktop-Modul ist geladen", DESKTOP_MODULE_RAN);
      await tab.turnWheel(SMALL_DISTANCE_PX);
      const position = await scrollIntoStory(tab);
      await growStory(tab);
      await assertStaysAt(tab, position, "Nach der Eingabe");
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

describe("Ein Link auf die Tarife der Startseite /neu/ landet am Desktop dort", { skip: SKIP }, () => {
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

  test("/neu/#preise zeigt die Überschrift der Tarife, auch wenn die Seite darüber vor oder nach dem Laden des Desktop-Moduls noch wächst", () =>
    inTab(LAPTOP, async (tab) => {
      const held = tab.hold(DESKTOP_MODULE);
      await openPage(tab, HOME_AT_PLANS);
      await waitForPlans(tab, "Nach dem Öffnen von /neu/#preise");
      await growStory(tab);
      await waitForPlans(tab, "Nachdem die Seite darüber gewachsen ist");
      await letDesktopModuleRun(tab, held);
      await waitForPlans(tab, "Nach dem Laden des Desktop-Moduls");
      await growStory(tab);
      await waitForPlans(tab, "Nachdem die Seite darüber noch einmal gewachsen ist");
      assert.deepEqual(tab.scriptErrors, [], "Mit #preise bricht ein Skript ab");
    }));

  inputTests(inTab);

  test("Nach Neuladen und nach „Zurück“ steht die Seite dort, wo man zuletzt war, nicht wieder auf den Tarifen", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await waitForPlans(tab, "Nach dem Öffnen von /neu/#preise");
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
