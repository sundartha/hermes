import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { QUESTION_COUNT, QUESTION_FUNCTIONS, questionsWith } from "./fragen-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import {
  CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED, assertClean, clickByText, findChrome, serveSite, startBrowser,
} from "./neue-seite-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, DESKTOP_VERSION, HALF, inPage, named,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const MCP_ADDRESS = `${APP}/mcp`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const NARROWEST = Object.freeze({ width: 320, height: 568 });
const SIZES = [NARROWEST, { width: 390, height: 664 }, { width: 430, height: 932 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, LAPTOP, { width: 1366, height: 650 }, { width: 1920, height: 1080 }];

const SECTION = `${DESKTOP_VERSION} :is([data-anker="loslegen"], [data-anker="fragen"])`;
const SAME_IN_BOTH_LANGUAGES = ["Hermes", "place_call", "MCP", MCP_ADDRESS];
const WORDS = Object.freeze({
  en: { setup: "Setup is one click in Claude and three steps in ChatGPT. Any other assistant gets this address:", copy: "Copy", copied: "Copied", marked: "Selected: copy now" },
  de: { setup: "Einrichten ist ein Klick in Claude und drei Schritte in ChatGPT. Jeder andere Assistent bekommt diese Adresse:", copy: "Kopieren", copied: "Kopiert", marked: "Markiert: jetzt kopieren" },
});
const PAGE_ORDER = [
  "makes your calls.",
  "Julius Caesar",
  "How your assistant picks up the phone.",
  "Hermes can’t give away what it doesn’t know.",
  "Two plans. Cancel any month.",
  "Will the other person know an AI is calling?",
  "Your assistant is waiting for its number.",
];

function centerOf(label) {
  const button = named(label);
  if (!button) return null;
  button.scrollIntoView({ block: "center", behavior: "instant" });
  const box = button.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

const FUNCTIONS = [...QUESTION_FUNCTIONS, named, centerOf];

function condition(call, scope = SECTION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope) {
  return tab.evaluate(condition(call, scope));
}

const { assertOnlyOpen, tapQuestion, tapThroughQuestions, openQuestionsWithKeyboard, assertQuestionsReadOnce } = questionsWith(ask);

async function assertAddressOffered(tab, lang) {
  const shown = await ask(tab, "shownText(document.querySelector(window.scopeUnderTest))");
  for (const words of [WORDS[lang].setup, MCP_ADDRESS]) assert.ok(shown.includes(words), `Unter dem Bild fehlt „${words}“`);
  assert.ok(await ask(tab, `Boolean(named(${JSON.stringify(WORDS[lang].copy)}))`), `Neben der Adresse fehlt der Knopf „${WORDS[lang].copy}“`);
}

async function copyAddress(tab, { lang = "en", answer }) {
  await assertAddressOffered(tab, lang);
  const spot = await ask(tab, `centerOf(${JSON.stringify(WORDS[lang].copy)})`);
  await tab.clickAt(spot.left, spot.top);
  await waitForWords(tab, answer);
}

function waitForWords(tab, words) {
  return tab.until(`Neben der Adresse steht „${words}“`, condition(`visibleTexts().some(({ text }) => text === ${JSON.stringify(words)})`));
}

function copyTests(onDesktop) {
  for (const [browser, clipboard] of [["", CLIPBOARD_ALLOWED], [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING]]) {
    test(`„Copy“ neben der Adresse legt genau ${MCP_ADDRESS} in die Zwischenablage und sagt „Copied“, danach steht wieder „Copy“ da${browser}`, () =>
      onDesktop({ beforeScripts: [clipboard] }, async (tab) => {
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await tab.evaluate("void (window.__kopiert.length = 0)");
          await copyAddress(tab, { lang, answer: WORDS[lang].copied });
          assert.deepEqual(await tab.evaluate("window.__kopiert"), [MCP_ADDRESS], `Auf „${lang}“ liegt etwas anderes als die Adresse in der Zwischenablage`);
          await waitForWords(tab, WORDS[lang].copy);
        }
      }));
  }

  for (const size of [NARROWEST, LAPTOP]) {
    test(`${size.width}×${size.height}: Verweigert der Browser das Kopieren, ist genau die Adresse markiert, und „Selected: copy now“ steht lesbar da statt „Copied“`, () =>
      onDesktop({ ...size, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
        for (const lang of ["en", "de"]) {
          await tab.reload();
          await chooseLanguage(tab, lang);
          await copyAddress(tab, { lang, answer: WORDS[lang].marked });
          assert.equal(await tab.evaluate("String(getSelection()).trim()"), MCP_ADDRESS, "Markiert ist nicht genau die Adresse");
          const seen = await ask(tab, "whatIsShown()");
          assert.ok(!seen.texts.some(({ text }) => text === WORDS[lang].copied), "Da steht „Copied“, obwohl nichts kopiert wurde");
          assertReadable(seen, `Nach dem verweigerten Kopieren, ${lang}`);
        }
      }));
  }

  test("Mit der Tastatur kopiert Enter die Adresse, und ein Vorleseprogramm erfährt am Knopf oder als Meldung, dass sie kopiert ist", () =>
    onDesktop({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await assertAddressOffered(tab, "en");
      await ask(tab, `named(${JSON.stringify(WORDS.en.copy)}).focus()`);
      const enter = await tab.holdKey("Enter");
      await waitForWords(tab, WORDS.en.copied);
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [MCP_ADDRESS]);
      const announced = await ask(tab, `[...document.querySelectorAll("[aria-live], [role=status]")].map((element) => element.textContent).join(" ")`);
      const buttons = (await tab.readAloud(`document.querySelector(${JSON.stringify(SECTION)})`)).filter(({ role }) => role === "button").map(({ name }) => name);
      assert.ok([announced, ...buttons].some((text) => text.includes(WORDS.en.copied)), `Zu sehen ist „Copied“, vorgelesen wird: ${buttons.join(" | ")}`);
      await enter.release();
    }));

  test("Schaltet man gleich nach dem Kopieren die Sprache um, wechselt alles mit, auch die Rückmeldung am Knopf", () =>
    onDesktop({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await copyAddress(tab, { answer: WORDS.en.copied });
      for (const lang of ["de", "en"]) {
        await chooseLanguage(tab, lang);
        assertOnlyLanguage(await ask(tab, "whatIsShown()"), lang, SAME_IN_BOTH_LANGUAGES);
      }
    }));
}

function questionTests(onDesktop) {
  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Ein Klick auf eine der sechs Fragen zeigt ihre Antwort und schließt die vorher offene`, () =>
      onDesktop(options, tapThroughQuestions));
  }

  test("Nur mit der Tastatur und mit „weniger Bewegung“: Enter öffnet jede Frage und schließt die vorige, Tab führt zur nächsten, der Fokus ist zu sehen, nichts bewegt sich", () =>
    onDesktop({ reducedMotion: true }, async (tab) => {
      await openQuestionsWithKeyboard(tab);
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
    }));

  test("Ein Vorleseprogramm liest jede Frage genau einmal, eine Antwort erst, wenn sie offen ist", () => onDesktop({}, assertQuestionsReadOnce));
}

function pageTests(onDesktop) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Adresse, Knöpfe, Fragen und jede offene Antwort sind auf Englisch und Deutsch vollständig lesbar`, () =>
      onDesktop({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await assertAddressOffered(tab, lang);
          for (let index = 0; index < QUESTION_COUNT; index += 1) {
            await tapQuestion(tab, index);
            await assertOnlyOpen(tab, index, `Antippen, ${lang}`);
            const seen = await ask(tab, "whatIsShown()");
            assertReadable(seen, `${lang}, Antwort ${index + 1} offen`);
            assertOnlyLanguage(seen, lang, SAME_IN_BOTH_LANGUAGES);
            assertNothingForbidden(seen, lang);
          }
          await tapQuestion(tab, QUESTION_COUNT - 1);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  for (const size of [LAPTOP, NARROWEST]) {
    test(`${size.width}×${size.height}: Die Seite zeigt von oben nach unten Start, Geschichte, Ablauf, Schutz, Tarife, Fragen und Schluss`, () =>
      onDesktop({ ...size, reducedMotion: true }, async (tab) => {
        const places = await tab.evaluate(`(() => {
          const shown = [...document.querySelectorAll('${DESKTOP_VERSION} :is(h1, h2, summary)')].filter((element) => element.checkVisibility());
          return ${JSON.stringify(PAGE_ORDER)}.map((words) => {
            const element = shown.find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent).replace(/\\s+/g, " ").includes(words));
            return { words, top: element ? element.getBoundingClientRect().top + scrollY : null };
          });
        })()`);
        assert.deepEqual(places.filter(({ top }) => top === null).map(({ words }) => words), [], "Diese Überschriften und Fragen fehlen auf der Seite");
        assert.deepEqual(places.toSorted((one, other) => one.top - other.top).map(({ words }) => words), PAGE_ORDER, "Die Abschnitte stehen in der falschen Reihenfolge");
      }));
  }
}

describe("Startseite: Einrichten und Fragen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-loslegen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onDesktop({ scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...LAPTOP, ...options });
    try {
      assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      if (scripts) {
        assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
        await tab.settle();
      }
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  copyTests(onDesktop);
  questionTests(onDesktop);
  pageTests(onDesktop);
});
