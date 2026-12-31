import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { clickByText, FAST_ANIMATIONS, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, inPage, named } from "./startseite-im-browser.js";

const CLAUDE_WITH_HERMES_FILLED_IN =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const CARD = "dialog[open]";
const DEVICES = Object.freeze({
  Desktop: { size: { width: 1280, height: 800 }, opener: "header" },
  Handy: { size: { width: 390, height: 664, touch: true }, opener: '[data-fassung="desktop"]' },
});
const WORDS = Object.freeze({
  en: {
    connect: "Connect your assistant", choice: "Which assistant do you use?", close: "Close", copy: "Copy prompt",
    otherAi: "A different AI? ChatGPT, Gemini, Muse, Copilot or something else entirely: give it this prompt.",
  },
  de: {
    connect: "Assistenten verbinden", choice: "Welchen Assistenten nutzt du?", close: "Schließen", copy: "Auftrag kopieren",
    otherAi: "Eine andere KI? ChatGPT, Gemini, Muse, Copilot oder eine ganz andere: Gib ihr diesen Auftrag.",
  },
});
const LANGUAGES = Object.keys(WORDS);

const RECORD_TABS_INSTEAD_OF_OPENING = `window.openedTabs = [];
window.open = (url, target) => { window.openedTabs.push({ url: String(url), newTab: target !== "_self" }); return null; };
window.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (!link || event.defaultPrevented) return;
  event.preventDefault();
  window.openedTabs.push({ url: link.href, newTab: link.target === "_blank" });
});`;

const control = (label, scope = CARD) => inPage(`named(${JSON.stringify(label)})`, { scope, functions: [named] });
const CARD_IS_CLOSED = `!document.querySelector("${CARD}")`;
const openedTabs = (tab) => tab.evaluate("window.openedTabs");
const cardText = (tab) => tab.evaluate(`document.querySelector("${CARD}").innerText.replace(/\\s+/g, " ")`);
const cardControls = (tab) => tab.evaluate(inPage("controls().map(({ name }) => name)", { scope: CARD }));

async function tapOn(tab, label, scope = CARD) {
  assert.ok(await tab.evaluate(`Boolean(${control(label, scope)})`), `Kein sichtbarer Knopf oder Verweis „${label}“`);
  await tab.clickOn(`„${label}“`, control(label, scope));
}

async function openCard(tab, { opener, lang }) {
  await tapOn(tab, WORDS[lang].connect, opener);
  await tab.until(`Die Karte ist offen und zeigt „${WORDS[lang].choice}“`, inPage(`visibleTexts().some(({ text }) => text === ${JSON.stringify(WORDS[lang].choice)})`, { scope: CARD }));
  await tab.settle();
}

async function assertCardClosed(tab, afterWhat) {
  await tab.until(`${afterWhat}: Die Karte ist zu`, CARD_IS_CLOSED);
  await tab.settle();
}

function assertNoScriptErrors(tab) {
  assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
}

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

function otherAiTests(onShared) {
  for (const lang of LANGUAGES) {
    onShared(`Einen eigenen Knopf hat in der Karte nur „Claude“, ChatGPT hat keinen (${lang})`, { lang }, async (tab) => {
      const { close, copy } = WORDS[lang];
      const assistants = (await cardControls(tab)).filter((name) => ![close, copy].includes(name));
      assert.deepEqual(assistants.map((name) => name.split(" ")[0]), ["Claude"], "In der Karte stehen andere Assistenten zum Drücken als nur Claude");
    });

    onShared(`Wer ChatGPT oder eine andere KI nutzt, liest in der Karte, dass er ihr den Auftrag geben soll (${lang})`, { lang }, async (tab) => {
      const text = await cardText(tab);
      assert.ok(text.includes(WORDS[lang].otherAi), `In der Karte fehlt „${WORDS[lang].otherAi}“ (gesehen: ${text})`);
    });
  }
}

describe("Startseite: Claude oder eine andere KI in der Karte „Assistenten verbinden“", { skip: SKIP }, () => {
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

  for (const [name, device] of Object.entries(DEVICES)) {
    const openHome = async ({ lang }) => {
      const tab = await browser.openTab({ ...device.size, ...FAST_ANIMATIONS, beforeScripts: [RECORD_TABS_INSTEAD_OF_OPENING] });
      assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await chooseLanguage(tab, lang);
      return tab;
    };

    const onHome = async (options, check) => {
      const tab = await openHome(options);
      try {
        await check(tab);
        assertNoScriptErrors(tab);
      } finally {
        await tab.close();
      }
    };

    const openCardOnHome = async ({ lang }) => {
      const tab = await openHome({ lang });
      await openCard(tab, { opener: device.opener, lang });
      return tab;
    };

    describe(name, () => {
      const { onShared, describePages } = sharedPages(openCardOnHome);
      claudeTests(onHome, device);
      otherAiTests(onShared);
      describePages({ "Kein Skript bricht ab": assertNoScriptErrors });
    });
  }
});
