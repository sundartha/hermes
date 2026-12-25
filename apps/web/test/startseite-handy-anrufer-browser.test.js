import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, CALLER_FUNCTIONS } from "./startbildschirm-im-browser.js";
import { inPage, scrollToSection } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });

const LONGER_THAN_TWO_CHANGES_MS = 10_000;
const CALLS_AFTER_TURNING = 3;
const TOLERANCE_PX = 1;

const START = '[data-fassung="handy"] [data-anker="top"]';
const IN_ORDER = Object.values(ASSISTANT_OF_LOGO);
const HEADLINE = Object.freeze({
  en: (assistant) => `Your ${assistant} is calling.`,
  de: (assistant) => `Dein ${assistant} ruft an.`,
});

function visibleHeadlines() {
  return [...document.querySelectorAll("h1")].filter(isShown).map(shownText);
}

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
const FUNCTIONS = [CONSTANTS, ...CALLER_FUNCTIONS, visibleHeadlines, headlineFits, runningAnimations, showTab];

function onStart(call) {
  return inPage(call, { scope: START, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(onStart(call));
}

async function waitForCall(tab, assistant) {
  const name = JSON.stringify(assistant);
  await tab.until(
    `Überschrift, Logo und Name auf dem Handy zeigen alle ${assistant}`,
    onStart(`assistantInHeadline() === ${name} && assistantOnPhone() === ${name} && namesOnPhone().includes(${name})`),
  );
}

async function letTimePass(tab, ms) {
  const from = await tab.evaluate("performance.now()");
  await tab.until(`${ms} ms sind vergangen`, `performance.now() > ${from + ms}`);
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
  test("Wer wartet, sieht nacheinander Claude, ChatGPT, Gemini, Muse und wieder Claude anrufen; Überschrift, Logo und Name auf dem Handy nennen immer denselben, auch nach „DE“", () =>
    onPhone(PHONE, async (tab) => {
      await ask(tab, "watchAssistants()");
      let lang = "en";
      for (const assistant of [...IN_ORDER, IN_ORDER[0]]) {
        await waitForCall(tab, assistant);
        assert.deepEqual(await ask(tab, "visibleHeadlines()"), [HEADLINE[lang](assistant)]);
        if (assistant !== "ChatGPT") continue;
        assert.ok(await tab.evaluate(clickByText("footer button", "DE")), "Im Fuß fehlt der Knopf „DE“");
        lang = "de";
        await tab.until("Nach „DE“ steht die Überschrift auf Deutsch da", onStart(`visibleHeadlines()[0].startsWith("Dein ")`));
        assert.deepEqual(await ask(tab, "visibleHeadlines()"), [HEADLINE.de("ChatGPT")], "„DE“ setzt den Assistenten zurück oder übersetzt die Überschrift nur halb");
      }
      assert.deepEqual(await callsSeen(tab), [...IN_ORDER, IN_ORDER[0]], "Die Assistenten riefen in falscher Reihenfolge an");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Auf dem schmalsten Handy (320×568) passt die deutsche Überschrift mit jedem Namen ins Fenster, und nichts läuft seitlich über", () =>
    onPhone(NARROW_PHONE, async (tab) => {
      assert.ok(await tab.evaluate(clickByText("footer button", "DE")), "Im Fuß fehlt der Knopf „DE“");
      for (const assistant of IN_ORDER) {
        await waitForCall(tab, assistant);
        assert.ok(await ask(tab, "headlineFits()"), `„${HEADLINE.de(assistant)}“ ragt aus dem Fenster`);
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }
    }));

  test("Dreht man das Handy ins Querformat und zurück, rufen die Assistenten weiter der Reihe nach an", () =>
    onPhone(PHONE, async (tab) => {
      await waitForCall(tab, "ChatGPT");
      await tab.resize(PHONE_SIDEWAYS);
      await letTimePass(tab, LONGER_THAN_TWO_CHANGES_MS);
      await tab.resize(PHONE);
      await ask(tab, "watchAssistants()");
      for (let calls = 1; calls <= CALLS_AFTER_TURNING; calls += 1) {
        await tab.until("Nach dem Zurückdrehen ruft der nächste Assistent an", `window.callsSeen.length > ${calls}`);
      }
      assertSuccessive(await callsSeen(tab));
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
    test(`${absence}, wechselt der Anrufer nicht; danach geht es mit dem nächsten weiter`, () =>
      onPhone(PHONE, async (tab) => {
        await waitForCall(tab, "ChatGPT");
        await ask(tab, "watchAssistants()");
        await leave(tab);
        await letTimePass(tab, LONGER_THAN_TWO_CHANGES_MS);
        assert.deepEqual(await callsSeen(tab), ["ChatGPT"], `${absence}, wechselt der Anrufer trotzdem`);
        await comeBack(tab);
        await waitForCall(tab, "Gemini");
        assert.deepEqual(await callsSeen(tab), ["ChatGPT", "Gemini"], "Nach der Rückkehr ruft nicht der nächste Assistent an");
      }));
  }

  test("Mit „weniger Bewegung“ bleibt es bei Claude, und nichts bewegt sich", () =>
    onPhone({ ...PHONE, reducedMotion: true }, async (tab) => {
      await waitForCall(tab, "Claude");
      await ask(tab, "watchAssistants()");
      await letTimePass(tab, LONGER_THAN_TWO_CHANGES_MS);
      assert.deepEqual(await callsSeen(tab), ["Claude"], "Trotz „weniger Bewegung“ wechselt der Assistent");
      assert.equal(await ask(tab, "runningAnimations()"), 0, "Trotz „weniger Bewegung“ läuft eine Animation");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ liefen Animationen");
    }));
}

describe("Startseite /neu/ auf dem Handy: Das Handy klingelt, die Assistenten wechseln", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-anrufer-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(options, check) {
    const tab = await browser.openTab({ touch: true, ...options });
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  changingTests(onPhone);
  pausingTests(onPhone);
});
