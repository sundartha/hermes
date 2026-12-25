import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import {
  CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED, assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, shownText, startBrowser,
} from "./neue-seite-im-browser.js";
import {
  SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS, assertCardWalk, assertNothingForbidden, assertOnlyLanguage, assertReadable, inPage, isCovered, named,
  withPromptAllowedToBeShortened,
} from "./startseite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const MCP_ADDRESS = `${APP}/mcp`;
const HOME = "/neu/";
const HTTP_OK = 200;
const HALF = 2;
const ROUNDING_PX = 1;
const ROOM_FOR_A_FINGER_PX = 20;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const SIZES = [{ width: 430, height: 740 }, PHONE, { width: 375, height: 553 }, { width: 320, height: 568 }];

const PHONE_VERSION = '[data-fassung="handy"]';
const SHEET = "dialog[open]";
const WORDS = Object.freeze({
  en: { connect: "Connect your assistant", title: "Which assistant do you use?", close: "Close", copy: "Copy prompt", copied: "Copied", marked: "Selected: copy now", plans: "Two plans. Cancel any month." },
  de: { connect: "Assistenten verbinden", title: "Welchen Assistenten nutzt du?", close: "Schließen", copy: "Auftrag kopieren", copied: "Kopiert" },
});
const NOT_TRANSLATED = ["Claude", "ChatGPT", "→", "×"];

function spotOf(label) {
  const element = named(label);
  if (!element) return null;
  element.scrollIntoView({ block: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF, covered: isCovered(element, box) };
}

function sheetPlace() {
  const { left, right, top, bottom } = document.querySelector("dialog[open]").getBoundingClientRect();
  return { top, besideLeft: left, besideRight: innerWidth - right, below: innerHeight - bottom };
}

function sheetIsOpen() {
  return isShown(document.querySelector("dialog[open]"));
}

function noteButtonTexts() {
  const sheet = document.querySelector("dialog[open]");
  window.buttonTexts = [];
  new MutationObserver(() => {
    window.buttonTexts.push(...[...sheet.querySelectorAll("button")].map(shownText));
  }).observe(sheet, { childList: true, characterData: true, subtree: true });
}

const FUNCTIONS = [named, spotOf, sheetPlace, sheetIsOpen, noteButtonTexts, headingInWindow];

function condition(call, scope = PHONE_VERSION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope) {
  return tab.evaluate(condition(call, scope));
}

async function chooseLanguage(tab, lang) {
  assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
  await tab.settle();
}

async function tapOn(tab, label, scope) {
  const spot = await ask(tab, `spotOf(${JSON.stringify(label)})`, scope);
  assert.ok(spot, `Auf dem Handy ist kein Knopf oder Verweis „${label}“ zu sehen`);
  assert.equal(spot.covered, false, `„${label}“ ist verdeckt`);
  await tab.clickAt(spot.left, spot.top);
}

async function enterOn(tab, label, scope) {
  const found = await ask(tab, `(named(${JSON.stringify(label)})?.focus(), Boolean(named(${JSON.stringify(label)})))`, scope);
  assert.ok(found, `Auf dem Handy ist kein Knopf oder Verweis „${label}“ zu sehen`);
  await tab.press("Enter");
}

async function openSheet(tab, { act = tapOn, lang = "en" } = {}) {
  await act(tab, WORDS[lang].connect, PHONE_VERSION);
  await tab.until("Das Blatt „Assistenten verbinden“ ist offen", condition("sheetIsOpen()"));
  await tab.settle();
}

async function assertSheetAtBottom(tab, where) {
  const { top, besideLeft, besideRight, below } = await ask(tab, "sheetPlace()");
  for (const [edge, gap] of Object.entries({ links: besideLeft, rechts: besideRight, unten: below })) {
    assert.ok(Math.abs(gap) <= ROUNDING_PX, `${where}: Das Blatt liegt ${edge} nicht am Fensterrand an (${gap} px Abstand)`);
  }
  assert.ok(top >= ROOM_FOR_A_FINGER_PX, `${where}: Über dem Blatt bleibt kein Platz, um daneben zu tippen (${top} px)`);
}

async function assertSheetClosed(tab, after) {
  await tab.until(`${after}: Das Blatt ist zu`, condition("!sheetIsOpen()"));
  await tab.settle();
}

async function assertFocusBackOnButton(tab, after) {
  assert.ok(await ask(tab, `document.activeElement === named(${JSON.stringify(WORDS.en.connect)})`), `${after}: Der Fokus steht nicht wieder auf dem Knopf „${WORDS.en.connect}“`);
}

const CLOSINGS = Object.freeze({
  Escape: (tab) => tab.press("Escape"),
  "„×“": (tab) => tapOn(tab, WORDS.en.close, SHEET),
  "Tippen auf die Fläche über dem Blatt": async (tab) => {
    const { top } = await ask(tab, "sheetPlace()");
    await tab.clickAt(PHONE.width / HALF, top / HALF);
  },
});

function openTests(onPhone) {
  for (const [way, act] of Object.entries({ Antippen: tapOn, Eingabe: enterOn })) {
    test(`„Connect your assistant“ öffnet per ${way} unten ein Blatt mit Claude, ChatGPT und dem Auftrag für andere, der Fokus steht auf der Überschrift`, () =>
      onPhone({}, async (tab) => {
        await openSheet(tab, { act });
        await assertSheetAtBottom(tab, way);
        assert.equal(await tab.evaluate("document.activeElement.innerText.trim()"), WORDS.en.title, "Der Fokus steht nicht auf der Überschrift des Blatts");
        const texts = (await ask(tab, "whatIsShown()", SHEET)).texts.map(({ text }) => text);
        const offered = ["Claude", "ChatGPT", STRINGS.en["vb.auftrag"], WORDS.en.copy];
        assert.deepEqual(offered.filter((text) => !texts.includes(text)), [], "Das fehlt im Blatt");
      }));
  }

  test("Nur mit der Tastatur und mit „weniger Bewegung“: Tab erreicht alles im Blatt und nichts dahinter, der Fokus ist zu sehen, nichts bewegt sich", () =>
    onPhone({ reducedMotion: true }, async (tab) => {
      await openSheet(tab, { act: enterOn });
      await assertCardWalk(tab, async (call) => {
        const reachedBehind = await tab.evaluate(`document.activeElement !== document.body && !document.activeElement.closest("${SHEET}")`);
        assert.equal(reachedBehind, false, "Tab führt aus dem Blatt auf die Seite dahinter");
        return ask(tab, call, SHEET);
      });
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
    }));

  test("Ein Vorleseprogramm liest den Knopf genau einmal, und bei offenem Blatt nur noch das Blatt", () =>
    onPhone({}, async (tab) => {
      const buttons = (await tab.readAloud("document.body")).filter(({ role, name }) => role === "button" && name === WORDS.en.connect);
      assert.equal(buttons.length, 1, `„${WORDS.en.connect}“ wird nicht genau einmal vorgelesen`);
      await openSheet(tab);
      const sheet = await tab.readAloud(`document.querySelector("${SHEET}")`);
      assert.deepEqual(sheet.filter(({ role }) => role === "dialog").map(({ name }) => name), [WORDS.en.title], "Das Blatt wird nicht mit seiner Überschrift angesagt");
      const behind = (await tab.readAloud("document.body")).filter(({ role, name }) => role === "heading" && name !== WORDS.en.title);
      assert.deepEqual(behind, [], "Neben dem Blatt wird auch die Seite dahinter vorgelesen");
    }));
}

function closeTests(onPhone) {
  for (const [closing, close] of Object.entries(CLOSINGS)) {
    test(`${closing} schließt das Blatt, und der Fokus steht wieder auf dem Knopf, auch wenn der Browser angetippten Knöpfen keinen Fokus gibt (wie Safari)`, () =>
      onPhone({ beforeScripts: [SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS] }, async (tab) => {
        await openSheet(tab);
        await close(tab);
        await assertSheetClosed(tab, closing);
        await assertFocusBackOnButton(tab, closing);
      }));
  }

  for (const [assistant, act] of Object.entries({ Claude: tapOn, ChatGPT: enterOn })) {
    test(`Wählt man „${assistant}“, geht das Blatt zu, und die Tarife stehen im Fenster`, () =>
      onPhone({}, async (tab) => {
        await openSheet(tab);
        await act(tab, assistant, SHEET);
        await assertSheetClosed(tab, `„${assistant}“`);
        const plansSeen = condition(`headingInWindow(${JSON.stringify(WORDS.en.plans)})`);
        await tab.until("Die Überschrift der Tarife ist im Fenster zu sehen", plansSeen);
        await tab.settle();
        assert.ok(await tab.evaluate(plansSeen), "Die Seite ist von den Tarifen wieder weggesprungen");
      }));
  }
}

function copyTests(onPhone) {
  test("„Copy prompt“ legt den ganzen Auftrag in der gewählten Sprache in die Zwischenablage, und der Knopf sagt nur kurz „Copied“", () =>
    onPhone({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      for (const lang of ["en", "de"]) {
        const { copy, copied } = WORDS[lang];
        await chooseLanguage(tab, lang);
        await openSheet(tab, { lang });
        await tab.evaluate("void (window.__kopiert.length = 0)");
        await ask(tab, "noteButtonTexts()");
        await tapOn(tab, copy, SHEET);
        await tab.until(`Der Knopf sagt „${copied}“`, `window.buttonTexts.includes(${JSON.stringify(copied)})`);
        const clipboard = await tab.evaluate("window.__kopiert");
        assert.deepEqual(clipboard, [STRINGS[lang]["vb.auftrag"]], `Auf „${lang}“ liegt etwas anderes als der Auftrag in der Zwischenablage`);
        assert.ok(clipboard[0].includes(MCP_ADDRESS), `Der Auftrag nennt die Adresse ${MCP_ADDRESS} nicht: ${clipboard[0]}`);
        await tab.until(`Der Knopf sagt im offenen Blatt wieder „${copy}“`, condition(`sheetIsOpen() && Boolean(named(${JSON.stringify(copy)}))`, SHEET));
        await tab.press("Escape");
        await assertSheetClosed(tab, "Escape");
      }
    }));

  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Verweigert der Browser das Kopieren, ist der ganze Auftrag zu lesen und markiert, und der Knopf sagt „Selected: copy now“`, () =>
      onPhone({ ...size, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
        await openSheet(tab);
        await tapOn(tab, WORDS.en.copy, SHEET);
        await tab.until(`Der Knopf sagt „${WORDS.en.marked}“`, condition(`Boolean(named(${JSON.stringify(WORDS.en.marked)}))`, SHEET));
        const marked = await tab.evaluate(`String(getSelection()).replace(/\\s+/g, " ").trim()`);
        assert.equal(marked, STRINGS.en["vb.auftrag"], "Markiert ist nicht genau der Auftrag");
        assertReadable(await ask(tab, "whatIsShown()", SHEET), "Blatt mit markiertem Auftrag");
        await assertSheetAtBottom(tab, "Blatt mit markiertem Auftrag");
      }));
  }
}

function lookTests(onPhone) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Das Blatt liegt unten an und ist auf Englisch und Deutsch vollständig lesbar, ohne Gesprächsminuten oder Sterne`, () =>
      onPhone(size, async (tab) => {
        for (const lang of ["de", "en"]) {
          await chooseLanguage(tab, lang);
          await openSheet(tab, { lang });
          await assertSheetAtBottom(tab, lang);
          const seen = await ask(tab, "whatIsShown()", SHEET);
          assertReadable(withPromptAllowedToBeShortened(seen, lang), `Blatt, ${lang}`);
          assertOnlyLanguage(seen, lang, NOT_TRANSLATED);
          assertNothingForbidden(seen, lang);
          await tapOn(tab, WORDS[lang].close, SHEET);
          await assertSheetClosed(tab, `„${WORDS[lang].close}“`);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }
}

describe("Startseite /neu/ auf dem Handy: Blatt „Assistenten verbinden“", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-verbinden-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(options, check) {
    const tab = await browser.openTab({ ...PHONE, ...options });
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
      await tab.settle();
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  openTests(onPhone);
  closeTests(onPhone);
  copyTests(onPhone);
  lookTests(onPhone);
});
