import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, headingInWindow, isShown, serveSite, shownText, startBrowser, whenScrollingRests, TOUCH_DEVICE_EVEN_WHILE_LEAVING, UNKNOWN_ADDRESS, statusExpectedAt } from "./neue-seite-im-browser.js";
import { inPage, sceneStops } from "./startseite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const HOME = "/";
const HOME_AT_PLANS = "/#preise";
const IN_TWO_PARTS = "in-zwei-teilen";
const PAUSE_BETWEEN_PARTS_MS = 400;
const SECOND_PART_STARTS_AT = '<section class="fahrt" data-geschichte="desktop"';
const OTHER_PAGE = UNKNOWN_ADDRESS;
const DELIVERIES = Object.freeze({
  "": HOME_AT_PLANS,
  ", auch wenn der Startbildschirm vor dem Rest der Seite ankommt": `${HOME}?${IN_TWO_PARTS}#preise`,
});
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const PHONE_MODULE = /\/desktop\.[^/]*\.js$/;
const IMAGES = /\.(png|webp)$/;
const PHONE_MODULE_RAN = `document.querySelector('[data-fassung="desktop"]').hasAttribute("data-geladen")`;
const BROWSER_IGNORES_ANCHOR = Object.freeze({ "Document-Policy": "force-load-at-top", "Content-Type": "text/html; charset=utf-8" });
const SMALL_DISTANCE_PX = 40;
const TAB_KEY = Object.freeze({ key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
const NEXT_FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))";

const PLANS_FILL_WINDOW = `[0, innerHeight - 1].every((y) => document.getElementById("preise").contains(document.elementFromPoint(innerWidth / 2, y)))`;

const PLANS = Object.freeze({ name: "bei den Tarifen", heading: "tarif.titel" });
const GET_STARTED = Object.freeze({ name: "bei „Loslegen“", heading: "ablauf.titel" });
const SECTIONS_OF_FORMER_HOME = Object.freeze({
  "#pricing": PLANS,
  "#so-funktionierts": GET_STARTED,
  "#idea": GET_STARTED,
  "#uses": GET_STARTED,
  "#setup": GET_STARTED,
  "#chatgpt": GET_STARTED,
});

const FORMER_PAGES = Object.freeze({ "/preise": PLANS, "/registrieren": PLANS, "/so-funktionierts": GET_STARTED });

const INPUTS = Object.freeze({
  "auf den Bildschirm getippt und gewischt": (tab) => tab.swipe(SMALL_DISTANCE_PX),
  "das Mausrad gedreht": (tab) => tab.turnWheel(SMALL_DISTANCE_PX),
  "eine Taste gedrückt": async (tab) => {
    await tab.cdp("Input.dispatchKeyEvent", { ...TAB_KEY, type: "keyDown" });
    await tab.cdp("Input.dispatchKeyEvent", { ...TAB_KEY, type: "keyUp" });
  },
});

const wordingOf = (parts) => parts.map((part) => part.text ?? part).join("");
const headingSeen = (key) => `(() => {
  const HALF = 2;
  ${isShown}
  ${shownText}
  return (${headingInWindow})(${JSON.stringify(wordingOf(STRINGS.en[key]))});
})()`;

async function* startScreenFirst(html) {
  const cut = html.indexOf(SECOND_PART_STARTS_AT);
  assert.ok(cut > 0, "Die Stelle nach dem Startbildschirm fehlt im HTML, der Test misst nichts");
  yield html.slice(0, cut);
  await pause(PAUSE_BETWEEN_PARTS_MS);
  yield html.slice(cut);
}

async function openPage(tab, path) {
  assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
}

function waitForRest(tab) {
  return tab.evaluate(inPage("whenScrollingRests()", { functions: [whenScrollingRests] }));
}

async function jumpIntoStory(tab) {
  const position = await tab.evaluate(`(() => {
    const [, , thirdScene] = (${sceneStops})();
    scrollTo({ top: thirdScene, behavior: "instant" });
    return Math.round(scrollY);
  })()`);
  assert.ok(position > PHONE.height, `Über den Tarifen ist kein Platz für einen falschen Sprung (${position} px)`);
  await tab.evaluate(NEXT_FRAMES);
  return position;
}

function waitForPlans(tab, what) {
  return tab.until(`${what}: Die Tarife (#preise) füllen das Fenster`, PLANS_FILL_WINDOW);
}

async function openWhileLoading(tab, url) {
  const images = tab.hold(IMAGES);
  const phoneModule = tab.hold(PHONE_MODULE);
  await tab.cdp("Page.navigate", { url });
  await waitForPlans(tab, "Während /#preise noch lädt");
  await tab.until("Das Modul der Startseite und die Bilder werden zurückgehalten", `document.readyState === "interactive"`);
  return { images, phoneModule };
}

async function finishLoading(tab, { images }) {
  assert.ok(images.count() > 0, "Kein Bild wurde zurückgehalten, der Test misst nichts");
  assert.equal(await tab.evaluate("document.readyState"), "interactive", "Die Seite war schon fertig geladen, der Test misst nichts");
  images.release();
  await tab.settle();
}

async function assertStaysAt(tab, position, when) {
  await tab.evaluate(NEXT_FRAMES);
  assert.equal(await tab.evaluate("Math.round(scrollY)"), position, `${when} steht die Seite nicht mehr dort, wohin man gescrollt hat`);
}

async function letPhoneModuleRun(tab, held) {
  assert.ok(held.count() > 0, "Das Modul der Startseite wurde nicht zurückgehalten, der Test misst nichts");
  assert.equal(await tab.evaluate(PHONE_MODULE_RAN), false, "Das Modul der Startseite lief schon, der Test misst nichts");
  held.release();
  await tab.until("Das Modul der Startseite ist geladen", PHONE_MODULE_RAN);
  await tab.settle();
}

function inputTests(onPhoneMissingAnchor) {
  for (const [what, act] of Object.entries(INPUTS)) {
    test(`Hat man ${what}, während die Seite noch lädt, scrollt man frei, auch wenn der Rest erst danach lädt`, () =>
      onPhoneMissingAnchor(async (tab, homeAtPlans) => {
        const held = await openWhileLoading(tab, homeAtPlans);
        await act(tab);
        await waitForRest(tab);
        const position = await jumpIntoStory(tab);
        await assertStaysAt(tab, position, "Nach der Eingabe");
        await finishLoading(tab, held);
        await assertStaysAt(tab, position, "Nach dem Ende des Ladens");
        await letPhoneModuleRun(tab, held.phoneModule);
        await assertStaysAt(tab, position, "Nach dem Laden des Moduls der Startseite");
      }));
  }
}

function formerPageTests(onPhone) {
  for (const [path, { name, heading }] of Object.entries(FORMER_PAGES)) {
    test(`${path} führt auf die Startseite und landet ${name}`, () =>
      onPhone(async (tab) => {
        await openPage(tab, path);
        await tab.until(`${path} führt auf die Startseite`, `location.pathname === "${HOME}"`);
        await tab.until("Das Modul der Startseite ist geladen", PHONE_MODULE_RAN);
        await tab.settle();
        await tab.until(`Von ${path} aus ist die Überschrift ${name} im Fenster zu sehen`, headingSeen(heading));
      }));
  }
}

describe("Ein Link auf einen Abschnitt der Startseite landet auf dem Handy dort, auch wenn der Browser falsch springt (Safari)", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-sprungmarke-browser-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    const html = readFileSync(join(site.distDir, HOME, "index.html"), "utf8");
    const respond = ({ path, query }) => (path === HOME && query.has(IN_TWO_PARTS) ? { status: HTTP_OK, type: "text/html; charset=utf-8", parts: startScreenFirst(html) } : null);
    server = await serveSite(site.distDir, { respond });
    browser = await startBrowser(CHROME, server.origin, TOUCH_DEVICE_EVEN_WHILE_LEAVING);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(check, options = {}) {
    const tab = await browser.openTab({ ...PHONE, ...options });
    try {
      assert.ok(await tab.evaluate(`matchMedia("(pointer: coarse)").matches`), "Testaufbau: Der Browser ist ein Touch-Gerät");
      await check(tab, `${server.origin}${HOME_AT_PLANS}`);
    } finally {
      await tab.close();
    }
  }

  function onPhoneMissingAnchor(check) {
    const home = { headers: BROWSER_IGNORES_ANCHOR, body: readFileSync(join(site.distDir, HOME, "index.html")) };
    return onPhone(check, { answer: ({ url }) => (new URL(url).pathname === HOME ? home : null) });
  }

  test("Springt der Browser beim Laden von /#preise weg, auch mehrmals und bevor das Modul der Startseite da ist, steht die Seite am Ende auf den Tarifen", () =>
    onPhone(async (tab, homeAtPlans) => {
      const held = await openWhileLoading(tab, homeAtPlans);
      for (const which of ["ersten", "zweiten", "dritten"]) {
        await jumpIntoStory(tab);
        await waitForPlans(tab, `Nach dem ${which} falschen Sprung des Browsers`);
      }
      await finishLoading(tab, held);
      await waitForPlans(tab, "Nach dem Ende des Ladens");
      await letPhoneModuleRun(tab, held.phoneModule);
      await waitForPlans(tab, "Nach dem Laden des Moduls der Startseite");
    }));

  test("Hat der Browser das Ziel schon beim Laden verfehlt und springt nicht mehr, geht die Seite selbst zu den Tarifen", async () => {
    await onPhoneMissingAnchor(async (tab) => {
      await tab.open(HOME_AT_PLANS, { scripts: false });
      assert.equal(await tab.evaluate("scrollY"), 0, "Der Browser springt trotzdem selbst zum Ziel, der Test misst nichts");
    });
    await onPhoneMissingAnchor(async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await waitForPlans(tab, "Nach dem Öffnen von /#preise");
    });
  });

  for (const [anchor, { name, heading }] of Object.entries(SECTIONS_OF_FORMER_HOME)) {
    test(`Ein alter Link auf ${anchor} der früheren Startseite landet ${name}`, () =>
      onPhone(async (tab) => {
        await openPage(tab, `${HOME}${anchor}`);
        await tab.until(`Nach dem Öffnen von ${HOME}${anchor} ist die Überschrift ${name} im Fenster zu sehen`, headingSeen(heading));
        await tab.until("Das Modul der Startseite ist geladen", PHONE_MODULE_RAN);
        await tab.settle();
        await tab.until(`Auch fertig geladen ist die Überschrift ${name} im Fenster zu sehen`, headingSeen(heading));
        assert.deepEqual(tab.scriptErrors, [], `Mit ${anchor} bricht ein Skript ab`);
      }));
  }

  formerPageTests(onPhone);
  inputTests(onPhoneMissingAnchor);

  for (const [delivery, address] of Object.entries(DELIVERIES)) {
    test(`Nach Neuladen und nach „Zurück“ steht die Seite dort, wo man zuletzt war, nicht wieder auf den Tarifen${delivery}`, () =>
      onPhone(async (tab) => {
        await openPage(tab, address);
        await waitForPlans(tab, "Nach dem Öffnen von /#preise");
        await tab.swipe(SMALL_DISTANCE_PX);
        await waitForRest(tab);
        const position = await jumpIntoStory(tab);
        await tab.reload();
        await assertStaysAt(tab, position, "Nach dem Neuladen");
        await openPage(tab, OTHER_PAGE);
        await tab.back(HOME_AT_PLANS);
        await assertStaysAt(tab, position, "Nach „Zurück“");
      }));
  }

  test("Ohne oder mit unbekannter Sprungmarke bleibt die Seite oben, niemand wird zurückgeholt, kein Skript bricht ab", async () => {
    await onPhone(async (tab) => {
      await openPage(tab, HOME_AT_PLANS);
      await waitForPlans(tab, "Nach dem Öffnen von /#preise");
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
