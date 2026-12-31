import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, FAST_ANIMATIONS, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, CALLER_FUNCTIONS, letCallsPass, untilFirstRing, untilNextCall } from "./startbildschirm-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { inPage, scrollToSection } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });

const SEVERAL_CALLS = 3;
const TOLERANCE_PX = 1;

const START = '[data-fassung="desktop"] [data-anker="top"]';
const IN_ORDER = Object.values(ASSISTANT_OF_LOGO);
const HEADLINE = Object.freeze({
  en: (assistant) => `Your ${assistant} makes your calls.`,
  de: (assistant) => `Dein ${assistant} ruft für dich an.`,
});

function headlineFits() {
  const range = document.createRange();
  range.selectNodeContents(document.querySelector(window.scopeUnderTest).querySelector("h1"));
  const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
  return boxes.every((box) => box.left >= 0 && box.right <= innerWidth + TOLERANCE_PX);
}

function runningAnimations() {
  const running = document.getAnimations().filter((animation) => animation.playState === "running");
  return running.filter(({ effect }) => effect.target.closest(window.scopeUnderTest)).length;
}

function showTab(visibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibilityState });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => visibilityState === "hidden" });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

const CONSTANTS = `const TOLERANCE_PX = ${TOLERANCE_PX};`;
const FUNCTIONS = [CONSTANTS, ...CALLER_FUNCTIONS, headlineFits, runningAnimations, showTab];

function onStart(call) {
  return inPage(call, { scope: START, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(onStart(call));
}

async function assertCalling(tab, assistant) {
  const calling = await ask(tab, "({ headline: assistantInHeadline(), phone: assistantOnPhone() })");
  assert.deepEqual(calling, { headline: assistant, phone: assistant }, "Diesen Anrufer nennen Überschrift und Handy");
}

async function callsSeen(tab) {
  const seen = await tab.evaluate("window.callsSeen");
  assert.deepEqual(seen.filter((call) => call.headline !== call.phone), [], "Überschrift und Handy nannten verschiedene Assistenten");
  return seen.map((call) => call.headline);
}

function assertSuccessive(calls) {
  const next = (assistant) => IN_ORDER[(IN_ORDER.indexOf(assistant) + 1) % IN_ORDER.length];
  const wrong = calls.slice(1).filter((assistant, index) => assistant !== next(calls[index]));
  assert.deepEqual(wrong, [], `Die Assistenten riefen in falscher Reihenfolge an: ${calls.join(", ")}`);
}

function changingTests(onPhone) {
  test("Auf dem schmalsten Handy (320×568) passt die deutsche Überschrift mit jedem Namen ins Fenster, und nichts läuft seitlich über", { timeout: ZEITGRENZE_MS }, () =>
    onPhone(NARROW_PHONE, async (tab) => {
      assert.ok(await tab.evaluate(clickByText("footer button", "DE")), "Im Fuß fehlt der Knopf „DE“");
      await tab.settle();
      for (const assistant of IN_ORDER) {
        await assertCalling(tab, assistant);
        assert.ok(await ask(tab, "headlineFits()"), `„${HEADLINE.de(assistant)}“ ragt aus dem Fenster`);
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
        await untilNextCall(tab);
      }
    }));

  test("Dreht man das Handy ins Querformat und zurück, rufen die Assistenten weiter der Reihe nach an", { timeout: ZEITGRENZE_MS }, () =>
    onPhone(PHONE, async (tab) => {
      await untilNextCall(tab);
      await assertCalling(tab, "ChatGPT");
      await tab.resize(PHONE_SIDEWAYS);
      await letCallsPass(tab, SEVERAL_CALLS);
      await tab.resize(PHONE);
      await ask(tab, "watchAssistants()");
      await letCallsPass(tab, SEVERAL_CALLS);
      const calls = await callsSeen(tab);
      assert.equal(calls.length, 1 + SEVERAL_CALLS, `Nach dem Zurückdrehen riefen an: ${calls.join(", ")}`);
      assertSuccessive(calls);
    }));
}

function pausingTests(onPhone) {
  const absences = {
    "Ist der Startbildschirm nicht im Bild": {
      leave: (tab) => scrollToSection(tab, "preise"),
      comeBack: (tab) => scrollToSection(tab, "top"),
    },
    "Ist der Tab verdeckt": {
      leave: (tab) => ask(tab, `showTab("hidden")`),
      comeBack: (tab) => ask(tab, `showTab("visible")`),
    },
  };
  for (const [absence, { leave, comeBack }] of Object.entries(absences)) {
    test(`${absence}, wechselt der Anrufer nicht; danach geht es mit dem nächsten weiter`, { timeout: ZEITGRENZE_MS }, () =>
      onPhone(PHONE, async (tab) => {
        await untilNextCall(tab);
        await assertCalling(tab, "ChatGPT");
        await ask(tab, "watchAssistants()");
        await leave(tab);
        await letCallsPass(tab, SEVERAL_CALLS);
        assert.deepEqual(await callsSeen(tab), ["ChatGPT"], `${absence}, wechselt der Anrufer trotzdem`);
        await comeBack(tab);
        await tab.settle();
        assert.deepEqual(await callsSeen(tab), ["ChatGPT"], `${absence}, hat der Anrufer gewechselt, ohne dass man es sah`);
        await untilNextCall(tab);
        assert.deepEqual(await callsSeen(tab), ["ChatGPT", "Gemini"], "Nach der Rückkehr ruft nicht der nächste Assistent an");
      }));
  }
}

describe("Startseite auf dem Handy: Das Handy klingelt, die Assistenten wechseln", { skip: SKIP }, () => {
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

  async function onPhone(options, check) {
    const tab = await browser.openTab({ touch: true, ...FAST_ANIMATIONS, ...options });
    try {
      await tab.uhr.anhalten();
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await untilFirstRing(tab);
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  changingTests(onPhone);
  pausingTests(onPhone);
});
