import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const HOME = "/neu/";
const HOME_AT_PLANS = "/neu/#preise";
const OTHER_PAGE = "/neu/404/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const PHONE_MODULE = /\/handy\.[^/]*\.js$/;
const PHONE_MODULE_RAN = `document.querySelector('[data-fassung="handy"]').hasAttribute("data-geladen")`;
const BROWSER_IGNORES_ANCHOR = Object.freeze({ "Document-Policy": "force-load-at-top" });
const SMALL_DISTANCE_PX = 40;

const PLANS_FILL_WINDOW = `[0, innerHeight - 1].every((y) => document.getElementById("preise").contains(document.elementFromPoint(innerWidth / 2, y)))`;

const INPUTS = Object.freeze({
  "auf den Bildschirm getippt und gewischt": (tab) => tab.swipe(SMALL_DISTANCE_PX),
  "das Mausrad gedreht": (tab) => tab.turnWheel(SMALL_DISTANCE_PX),
  "eine Taste gedrückt": (tab) => tab.press("Tab"),
});

async function openPage(tab, path) {
  assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
}

async function jumpIntoStory(tab) {
  const position = await tab.evaluate(`(() => {
    const plansTop = scrollY + document.getElementById("preise").getBoundingClientRect().top;
    scrollTo({ top: Math.round(plansTop / 2), behavior: "instant" });
    return scrollY;
  })()`);
  assert.ok(position > PHONE.height, `Über den Tarifen ist kein Platz für einen falschen Sprung (${position} px)`);
  await tab.settle();
  return position;
}

function waitForPlans(tab, what) {
  return tab.until(`${what}: Die Tarife (#preise) füllen das Fenster`, PLANS_FILL_WINDOW);
}

async function assertHeldOnPlans(tab) {
  await waitForPlans(tab, "Nach dem Öffnen von /neu/#preise");
  await jumpIntoStory(tab);
  await waitForPlans(tab, "Nach einem falschen Sprung des Browsers");
}

async function assertStaysAt(tab, position, when) {
  await tab.settle();
  assert.equal(await tab.evaluate("Math.round(scrollY)"), position, `${when} steht die Seite nicht mehr dort, wohin man gescrollt hat`);
}

async function letPhoneModuleRun(tab, held) {
  assert.ok(held.count() > 0, "Das Handy-Modul wurde nicht zurückgehalten, der Test misst nichts");
  assert.equal(await tab.evaluate(PHONE_MODULE_RAN), false, "Das Handy-Modul lief schon, der Test misst nichts");
  held.release();
  await tab.until("Das Handy-Modul ist geladen", PHONE_MODULE_RAN);
  await tab.settle();
}

function inputTests(onPhone) {
  for (const [what, act] of Object.entries(INPUTS)) {
    test(`Hat man ${what}, scrollt man frei, auch wenn das Handy-Modul erst danach lädt`, () =>
      onPhone(async (tab) => {
        const held = tab.hold(PHONE_MODULE);
        await openPage(tab, HOME_AT_PLANS);
        await assertHeldOnPlans(tab);
        await act(tab);
        const position = await jumpIntoStory(tab);
        await assertStaysAt(tab, position, "Nach der Eingabe");
        await letPhoneModuleRun(tab, held);
        await assertStaysAt(tab, position, "Nach dem Laden des Handy-Moduls");
      }));
  }
}

describe("Ein Link auf einen Abschnitt der Startseite /neu/ landet auf dem Handy dort, auch wenn der Browser falsch springt (Safari)", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-sprungmarke-browser-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(check, from = browser) {
    const tab = await from.openTab(PHONE);
    try {
      await check(tab);
    } finally {
      await tab.close();
    }
  }

  test("Springt der Browser nach dem Öffnen von /neu/#preise weg, auch mehrmals, steht die Seite am Ende auf den Tarifen", () =>
    onPhone(async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await assertHeldOnPlans(tab);
      await assertHeldOnPlans(tab);
    }));

  test("Springt der Browser weg, bevor das Handy-Modul geladen ist, steht die Seite am Ende auf den Tarifen", () =>
    onPhone(async (tab) => {
      const held = tab.hold(PHONE_MODULE);
      await openPage(tab, HOME_AT_PLANS);
      await jumpIntoStory(tab);
      await letPhoneModuleRun(tab, held);
      await waitForPlans(tab, "Nach dem Laden des Handy-Moduls");
    }));

  test("Hat der Browser das Ziel schon beim Laden verfehlt und springt nicht mehr, geht die Seite selbst zu den Tarifen", async () => {
    const missing = await serveSite(site.distDir, { extraHeaders: BROWSER_IGNORES_ANCHOR });
    const missingBrowser = await startBrowser(CHROME, missing.origin);
    try {
      await onPhone(async (tab) => {
        await openPage(tab, HOME_AT_PLANS);
        await waitForPlans(tab, "Nach dem Öffnen von /neu/#preise");
      }, missingBrowser);
    } finally {
      await missingBrowser.stop();
      await missing.close();
    }
  });

  inputTests(onPhone);

  test("Nach Neuladen und nach „Zurück“ steht die Seite dort, wo man zuletzt war, nicht wieder auf den Tarifen", () =>
    onPhone(async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await assertHeldOnPlans(tab);
      await tab.swipe(SMALL_DISTANCE_PX);
      const position = await jumpIntoStory(tab);
      await tab.reload();
      await assertStaysAt(tab, position, "Nach dem Neuladen");
      await openPage(tab, OTHER_PAGE);
      await tab.back(HOME_AT_PLANS);
      await assertStaysAt(tab, position, "Nach „Zurück“");
    }));

  test("Ohne oder mit unbekannter Sprungmarke bleibt die Seite oben, niemand wird zurückgeholt, kein Skript bricht ab", async () => {
    await onPhone(async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await assertHeldOnPlans(tab);
      assert.deepEqual(tab.scriptErrors, [], "Mit #preise bricht ein Skript ab");
    });
    for (const anchor of ["", "#", "#gibt-es-nicht", "#1.2", "#%"]) {
      await onPhone(async (tab) => {
        await openPage(tab, `${HOME}${anchor}`);
        await assertStaysAt(tab, 0, `Mit der Adresse ${HOME}${anchor}`);
        await assertStaysAt(tab, await jumpIntoStory(tab), `Mit der Adresse ${HOME}${anchor}`);
        assert.deepEqual(tab.scriptErrors, [], `Mit der Adresse ${HOME}${anchor} bricht ein Skript ab`);
      });
    }
  });
});
