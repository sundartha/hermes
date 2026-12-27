import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import {
  CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED, assertClean, clickByText, findChrome, serveSite, startBrowser,
} from "./neue-seite-im-browser.js";
import {
  SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS, assertReadable, assertTabReachesEverything, chooseLanguage, inPage, named,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const MCP_ADDRESS = "https://app.sundartha.com/mcp";
const CLAUDE_WITH_HERMES_FILLED_IN =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";
const CHATGPT_PLUGINS = "https://chatgpt.com/plugins#no_universal_links";
const HOME = "/";
const HTTP_OK = 200;
const HALF = 2;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const CARD = "dialog[open]";
const DEVICES = Object.freeze({
  Desktop: { size: { width: 1280, height: 800 }, opener: "header" },
  Handy: { size: { width: 390, height: 664, touch: true }, opener: '[data-fassung="desktop"]' },
});
const SMALLEST_PHONE = Object.freeze({ width: 320, height: 568 });
const WORDS = Object.freeze({
  en: {
    connect: "Connect your assistant", choice: "Which assistant do you use?", close: "Close", openChatgpt: "Open ChatGPT",
    toFindInChatgpt: ["Add custom MCP server", "Hermes", "Server URL"], saysCopied: /(?<!\bnot )\bcopied\b/i, oneClick: /\bclick\b/i,
  },
  de: {
    connect: "Assistenten verbinden", choice: "Welchen Assistenten nutzt du?", close: "Schließen", openChatgpt: "ChatGPT öffnen",
    toFindInChatgpt: ["Hinzufügen", "Benutzerdefinierten MCP-Server hinzufügen", "Hermes", "Server-URL"], saysCopied: /(?<!\bnicht )\bkopiert\b/i, oneClick: /\bklick\b/i,
  },
});
const LANGUAGES = Object.keys(WORDS);
const SAME_IN_BOTH_LANGUAGES = ["×", "→", "Hermes", MCP_ADDRESS];

const RECORD_TABS_INSTEAD_OF_OPENING = `window.openedTabs = [];
window.open = (url, target) => { window.openedTabs.push({ url: String(url), newTab: target !== "_self" }); return null; };
window.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (!link || event.defaultPrevented) return;
  event.preventDefault();
  window.openedTabs.push({ url: link.href, newTab: link.target === "_blank" });
});`;

const ask = (tab, call, scope = CARD) => tab.evaluate(inPage(call, { scope, functions: [named] }));
const control = (label, scope = CARD) => inPage(`named(${JSON.stringify(label)})`, { scope, functions: [named] });
const isThere = (label) => `Boolean(${control(label)})`;
const CARD_IS_CLOSED = `!document.querySelector("${CARD}")`;
const openedTabs = (tab) => tab.evaluate("window.openedTabs");
const copiedTexts = (tab) => tab.evaluate("window.__kopiert");
const focusedText = (tab) => tab.evaluate("document.activeElement.innerText.trim()");
const cardText = (tab) => tab.evaluate(`document.querySelector("${CARD}").innerText.replace(/\\s+/g, " ")`);
const saysCopied = (lang) => `${WORDS[lang].saysCopied}.test(document.querySelector("${CARD}")?.innerText)`;
const replaceClipboard = (tab, script) => tab.evaluate(`{ ${script} } undefined`);

async function tapOn(tab, label, scope = CARD) {
  assert.ok(await tab.evaluate(`Boolean(${control(label, scope)})`), `Kein sichtbarer Knopf oder Verweis „${label}“`);
  await tab.clickOn(`„${label}“`, control(label, scope));
}

async function enterOn(tab, label, scope = CARD) {
  assert.ok(await tab.evaluate(`Boolean(${control(label, scope)})`), `Kein sichtbarer Knopf oder Verweis „${label}“`);
  await tab.evaluate(`${control(label, scope)}.focus()`);
  await tab.press("Enter");
}

async function openCard(tab, { opener, lang, act = tapOn }) {
  await act(tab, WORDS[lang].connect, opener);
  await tab.until(`Die Karte ist offen und zeigt „${WORDS[lang].choice}“`, inPage(`visibleTexts().some(({ text }) => text === ${JSON.stringify(WORDS[lang].choice)})`, { scope: CARD }));
  await tab.settle();
}

async function openSteps(tab, { opener, lang, act = tapOn }) {
  await openCard(tab, { opener, lang, act });
  await act(tab, "ChatGPT");
  await tab.until(`Nach der Wahl von „ChatGPT“ zeigt die Karte die Schritte mit dem Knopf „${WORDS[lang].openChatgpt}“`, isThere(WORDS[lang].openChatgpt));
  await tab.settle();
}

async function assertStepsShown(tab, lang) {
  const text = await cardText(tab);
  const missing = WORDS[lang].toFindInChatgpt.filter((wording) => !text.includes(wording));
  assert.deepEqual(missing, [], `Diese Angaben für ChatGPT fehlen in den Schritten: ${text}`);
  assert.ok(await ask(tab, `inScope("*").some((element) => shownText(element) === ${JSON.stringify(MCP_ADDRESS)})`), `Die Adresse ${MCP_ADDRESS} steht nicht für sich in den Schritten`);
}

async function assertChoiceShown(tab, lang) {
  assert.ok(await tab.evaluate(isThere("Claude")), "In der Karte fehlt „Claude“");
  assert.ok(await tab.evaluate(isThere("ChatGPT")), "In der Karte fehlt „ChatGPT“");
  assert.equal(await tab.evaluate(isThere(WORDS[lang].openChatgpt)), false, "In der Auswahl stehen noch die Schritte für ChatGPT");
}

async function assertCardClosed(tab, afterWhat) {
  await tab.until(`${afterWhat}: Die Karte ist zu`, CARD_IS_CLOSED);
  await tab.settle();
}

async function clickBeside(tab) {
  const { left, top, middle } = await tab.evaluate(`(() => {
    const box = document.querySelector("${CARD}").getBoundingClientRect();
    return { left: box.left, top: box.top, middle: innerWidth / ${HALF} };
  })()`);
  assert.ok(top > 1, "Über der Karte ist kein Platz, um daneben zu klicken");
  await tab.clickAt(left > 1 ? left / HALF : middle, top / HALF);
}

const CLOSINGS = Object.freeze({
  Escape: (tab) => tab.press("Escape"),
  "das Kreuz": (tab, lang) => tapOn(tab, WORDS[lang].close),
  "ein Klick daneben": clickBeside,
});

function claudeTests(onHome, { opener }) {
  for (const lang of LANGUAGES) {
    test(`„Claude“ öffnet Claude mit eingetragenem Hermes in einem neuen Tab, und die Startseite bleibt, wo sie war (${lang})`, () =>
      onHome({ lang }, async (tab) => {
        await openCard(tab, { opener, lang });
        const placeBefore = await tab.evaluate("({ address: location.href, scrolled: scrollY })");
        await tapOn(tab, "Claude");
        assert.deepEqual(await openedTabs(tab), [{ url: CLAUDE_WITH_HERMES_FILLED_IN, newTab: true }]);
        await assertCardClosed(tab, "„Claude“");
        assert.deepEqual(await tab.evaluate("({ address: location.href, scrolled: scrollY })"), placeBefore, "Die Startseite ist weggesprungen");
      }));
  }
}

function chatgptTests(onHome, { opener }) {
  for (const lang of LANGUAGES) {
    for (const [browser, clipboard] of [["", CLIPBOARD_ALLOWED], [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING]]) {
      test(`„ChatGPT“ kopiert die Adresse von Hermes und zeigt die Schritte, erst „${WORDS[lang].openChatgpt}“ öffnet ChatGPT in einem neuen Tab (${lang}${browser})`, () =>
        onHome({ lang, beforeScripts: [clipboard] }, async (tab) => {
          await openSteps(tab, { opener, lang });
          await assertStepsShown(tab, lang);
          await tab.until("Die Karte sagt, dass die Adresse kopiert ist", saysCopied(lang));
          assert.deepEqual(await copiedTexts(tab), [MCP_ADDRESS], "In der Zwischenablage liegt nicht genau die Adresse");
          assert.deepEqual(await openedTabs(tab), [], "Schon die Wahl von „ChatGPT“ öffnet etwas, bevor man die Schritte lesen kann");
          await tapOn(tab, WORDS[lang].openChatgpt);
          assert.deepEqual(await openedTabs(tab), [{ url: CHATGPT_PLUGINS, newTab: true }]);
        }));
    }

    test(`Verweigert der Browser das Kopieren, ist die Adresse zu lesen und markiert, und nirgends steht, sie sei kopiert (${lang})`, () =>
      onHome({ lang, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
        await openSteps(tab, { opener, lang });
        await assertStepsShown(tab, lang);
        await tab.until("Genau die Adresse ist markiert", `String(getSelection()).trim() === ${JSON.stringify(MCP_ADDRESS)}`);
        assert.doesNotMatch(await cardText(tab), WORDS[lang].saysCopied, "Die Karte sagt „kopiert“, obwohl nichts kopiert wurde");
      }));

    test(`Einen einzigen Klick verspricht die Karte nur bei Claude, bei ChatGPT nicht (${lang})`, () =>
      onHome({ lang }, async (tab) => {
        await openCard(tab, { opener, lang });
        const entry = (name) => tab.evaluate(`${control(name)}.innerText`);
        assert.match(await entry("Claude"), WORDS[lang].oneClick);
        assert.doesNotMatch(await entry("ChatGPT"), WORDS[lang].oneClick);
      }));
  }

  test("Klappt das Kopieren erst und beim nächsten Mal nicht, behauptet die Karte nicht mehr, die Adresse sei kopiert", () =>
    onHome({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await openSteps(tab, { opener, lang: "en" });
      await tab.until("Die Karte sagt, dass die Adresse kopiert ist", saysCopied("en"));
      await tab.press("Escape");
      await assertCardClosed(tab, "Escape");
      await replaceClipboard(tab, CLIPBOARD_REFUSED);
      await openSteps(tab, { opener, lang: "en" });
      await tab.until("Genau die Adresse ist markiert", `String(getSelection()).trim() === ${JSON.stringify(MCP_ADDRESS)}`);
      assert.doesNotMatch(await cardText(tab), WORDS.en.saysCopied);
    }));
}

function handlingTests(onHome, { opener }) {
  for (const [closing, close] of Object.entries(CLOSINGS)) {
    test(`Aus den Schritten für ChatGPT schließt ${closing} die Karte, der Fokus steht wieder auf dem Knopf, und beim nächsten Öffnen steht die Auswahl da`, () =>
      onHome({ beforeScripts: [CLIPBOARD_ALLOWED, SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS] }, async (tab) => {
        await openSteps(tab, { opener, lang: "en" });
        await close(tab, "en");
        await assertCardClosed(tab, closing);
        assert.ok(await tab.evaluate(`document.activeElement === ${control(WORDS.en.connect, opener)}`), `Der Fokus steht nicht auf „${WORDS.en.connect}“`);
        await openCard(tab, { opener, lang: "en" });
        await assertChoiceShown(tab, "en");
      }));
  }

  test("Nur mit der Tastatur: Nach der Wahl von „ChatGPT“ steht der Fokus auf der Überschrift der Schritte, die auch die Karte benennt, und Tab erreicht alles darin", () =>
    onHome({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await openSteps(tab, { opener, lang: "en", act: enterOn });
      const heading = await focusedText(tab);
      assert.ok(await tab.evaluate(`document.activeElement.matches("${CARD} :is(h1, h2, h3)")`), `Der Fokus steht nicht auf einer Überschrift in der Karte, sondern auf: ${heading}`);
      assert.notEqual(heading, WORDS.en.choice, "Über den Schritten steht noch die Überschrift der Auswahl");
      const spoken = await tab.readAloud(`document.querySelector("${CARD}")`);
      assert.equal(spoken.find(({ role }) => role === "dialog")?.name, heading, "Ein Vorleseprogramm nennt die Karte anders als ihre Überschrift");
      await assertTabReachesEverything(tab, (call) => ask(tab, call));
      await enterOn(tab, WORDS.en.openChatgpt);
      assert.deepEqual(await openedTabs(tab), [{ url: CHATGPT_PLUGINS, newTab: true }]);
    }));

  test("„DE“ und „EN“ stellen auch die Schritte für ChatGPT ganz um, auch nachdem sie schon einmal offen waren", () =>
    onHome({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      const seen = {};
      for (const lang of ["en", "de", "en"]) {
        await chooseLanguage(tab, lang);
        await openSteps(tab, { opener, lang });
        await tab.until(`Die Karte sagt auf „${lang}“, dass die Adresse kopiert ist`, saysCopied(lang));
        await assertStepsShown(tab, lang);
        const { texts, spoken } = await ask(tab, "whatIsShown()");
        seen[lang] = [...texts.map(({ text }) => text), ...spoken];
        await tab.press("Escape");
        await assertCardClosed(tab, "Escape");
        const untranslated = seen[lang].filter((text) => seen[lang === "en" ? "de" : "en"]?.includes(text) && !SAME_IN_BOTH_LANGUAGES.includes(text));
        assert.deepEqual(untranslated, [], "Diese Texte stehen in beiden Sprachen gleich da");
      }
    }));
}

function readableTests(onHome, { size, opener }) {
  for (const place of size.touch ? [size, { ...size, ...SMALLEST_PHONE }] : [size]) {
    test(`${place.width}×${place.height}: Die Schritte sind auf Englisch und Deutsch vollständig lesbar, ob kopiert oder nicht`, () =>
      onHome({ ...place, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
        for (const [clipboard, result] of [[CLIPBOARD_ALLOWED, "kopiert"], [CLIPBOARD_REFUSED, "nicht kopiert"]]) {
          await replaceClipboard(tab, clipboard);
          for (const lang of LANGUAGES) {
            await chooseLanguage(tab, lang);
            await openSteps(tab, { opener, lang });
            assertReadable(await ask(tab, "whatIsShown()"), `Schritte, ${lang}, ${result}`);
            await tab.press("Escape");
            await assertCardClosed(tab, "Escape");
          }
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }
}

describe("Startseite: Claude oder ChatGPT in der Karte „Assistenten verbinden“ wählen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-assistent-waehlen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  for (const [name, device] of Object.entries(DEVICES)) {
    const onHome = async ({ lang = "en", beforeScripts = [], ...options }, check) => {
      const tab = await browser.openTab({ ...device.size, ...options, beforeScripts: [RECORD_TABS_INSTEAD_OF_OPENING, ...beforeScripts] });
      try {
        assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
        assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
        await chooseLanguage(tab, lang);
        await check(tab);
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      } finally {
        await tab.close();
      }
    };

    describe(name, () => {
      claudeTests(onHome, device);
      chatgptTests(onHome, device);
      handlingTests(onHome, device);
      readableTests(onHome, device);
    });
  }
});
