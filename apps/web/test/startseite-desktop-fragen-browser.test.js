import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { QUESTION_COUNT, QUESTION_FUNCTIONS, questionsWith } from "./fragen-im-browser.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { assertClean, clickByText, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, DESKTOP_VERSION, inPage, inScope,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const PHONE = Object.freeze({ width: 390, height: 664 });
const SIZES = [{ width: 320, height: 568 }, PHONE, { width: 430, height: 932 }, { width: 560, height: 800 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, LAPTOP, { width: 1366, height: 650 }, { width: 1920, height: 1080 }];

const SECTION = `${DESKTOP_VERSION} [data-anker="fragen"]`;
const CLOSE_QUESTIONS = `document.querySelectorAll("details[open]").forEach((question) => { question.open = false; })`;
const MAIL = "mailto:kontakt@sundartha.com";
const SENTENCE_WITH_MAIL = Object.freeze({
  en: "Something else? Write to us: kontakt@sundartha.com",
  de: "Etwas anderes? Schreib uns: kontakt@sundartha.com",
});
const FIRST_ASKER = Object.freeze({ bust: "bueste-aphrodite.png", signs: ["APHRODITE"] });
const ASKERS = [
  FIRST_ASKER,
  { bust: "bueste-caesar.png", signs: ["JULIUS CAESAR"] },
  { bust: "bueste-napoleon.png", signs: ["NAPOLEON"] },
  { bust: "bueste-cleopatra.png", signs: ["CLEOPATRA"] },
  { bust: "bueste-alexander.png", signs: ["ALEXANDER THE GREAT"] },
  { bust: "bueste-socrates.png", signs: ["SOCRATES"] },
];
const PAGE_ORDER = [
  "makes your calls.",
  "Julius Caesar",
  "How your assistant picks up the phone.",
  "Hermes can’t give away what it doesn’t know.",
  "Three plans. Cancel any month.",
  "Six questions, six answers.",
  "Will the other person know an AI is calling?",
  "What do you wish for?",
  "Your assistant is waiting for its number.",
];

function mailLinks() {
  return inScope("a").map((link) => ({ href: link.href, sentence: shownText(link.parentElement) }));
}

function whoAsks() {
  const largest = inScope("img").toSorted((one, other) => other.clientWidth - one.clientWidth)[0];
  const signs = inScope("[aria-hidden] b").map(shownText);
  return { bust: largest.src.split("/").at(-1), signs };
}

const FUNCTIONS = [...QUESTION_FUNCTIONS, mailLinks, whoAsks];

function condition(call, scope = SECTION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope) {
  return tab.evaluate(condition(call, scope));
}

const { assertOnlyOpen, tapQuestion, tapThroughQuestions, openQuestionsWithKeyboard, assertQuestionsReadOnce } = questionsWith(ask);

const WITHOUT_SCRIPTS = Object.freeze({ ...LAPTOP, reducedMotion: true, scripts: false });

async function assertEachQuestionHasItsAsker(tab) {
  assert.deepEqual(await ask(tab, "whoAsks()"), FIRST_ASKER, "Vor dem Antippen");
  for (const [index, asker] of ASKERS.entries()) {
    await tapQuestion(tab, index);
    assert.deepEqual(await ask(tab, "whoAsks()"), asker, `Frage ${index + 1} ist offen`);
  }
  await tapQuestion(tab, ASKERS.length - 1);
  assert.deepEqual(await ask(tab, "whoAsks()"), FIRST_ASKER, "Alle Fragen sind wieder zu");
}

function questionTests(withClosedQuestions) {
  const oneAskerEach = "Jede Frage stellt ein anderer Kopf: Ist sie offen, steht nur er mit seinem Namen auf der Bühne, sonst der erste";

  for (const size of [LAPTOP, PHONE]) {
    withClosedQuestions(`${size.width}×${size.height}: ${oneAskerEach}`, { ...size, reducedMotion: true }, assertEachQuestionHasItsAsker);
  }

  withClosedQuestions("Ohne JavaScript: Ein Klick auf eine der sechs Fragen zeigt ihre Antwort und schließt die vorher offene", WITHOUT_SCRIPTS, tapThroughQuestions);
  withClosedQuestions(`Ohne JavaScript: ${oneAskerEach}`, WITHOUT_SCRIPTS, assertEachQuestionHasItsAsker);

  withClosedQuestions("Ein Vorleseprogramm liest jede Frage genau einmal, eine Antwort erst, wenn sie offen ist", { ...LAPTOP, reducedMotion: true }, assertQuestionsReadOnce);

  withClosedQuestions("Der Satz unter den Fragen führt zu einer Mail an kontakt@sundartha.com, auf Deutsch ebenso", { ...LAPTOP, reducedMotion: true }, async (tab) => {
    for (const lang of ["en", "de"]) {
      await chooseLanguage(tab, lang);
      assert.deepEqual(await ask(tab, "mailLinks()"), [{ href: MAIL, sentence: SENTENCE_WITH_MAIL[lang] }], `${lang}: Bei den Fragen fehlt der Verweis zur Mail`);
    }
  });
}

function pageTests(withClosedQuestions) {
  for (const size of SIZES) {
    withClosedQuestions(`${size.width}×${size.height}: Überschrift, Fragen und jede offene Antwort sind auf Englisch und Deutsch vollständig lesbar`, { ...size, reducedMotion: true }, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        for (let index = 0; index < QUESTION_COUNT; index += 1) {
          await tapQuestion(tab, index);
          await assertOnlyOpen(tab, index, `Antippen, ${lang}`);
          const seen = await ask(tab, "whatIsShown()");
          assertReadable(seen, `${lang}, Antwort ${index + 1} offen`);
          assertOnlyLanguage(seen, lang, []);
          assertNothingForbidden(seen, lang);
        }
        await tapQuestion(tab, QUESTION_COUNT - 1);
      }
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    });
  }

  for (const size of [LAPTOP, PHONE]) {
    withClosedQuestions(`${size.width}×${size.height}: Die Seite zeigt von oben nach unten Start, Geschichte, Ablauf, Schutz, Tarife, Fragen und Schluss`, { ...size, reducedMotion: true }, async (tab) => {
      const places = await tab.evaluate(`(() => {
        const shown = [...document.querySelectorAll('${DESKTOP_VERSION} :is(h1, h2, summary)')].filter((element) => element.checkVisibility());
        return ${JSON.stringify(PAGE_ORDER)}.map((words) => {
          const element = shown.find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent).replace(/\\s+/g, " ").includes(words));
          return { words, top: element ? element.getBoundingClientRect().top + scrollY : null };
        });
      })()`);
      assert.deepEqual(places.filter(({ top }) => top === null).map(({ words }) => words), [], "Diese Überschriften und Fragen fehlen auf der Seite");
      assert.deepEqual(places.toSorted((one, other) => one.top - other.top).map(({ words }) => words), PAGE_ORDER, "Die Abschnitte stehen in der falschen Reihenfolge");
    });
  }
}

describe("Startseite: Sechs Fragen, sechs Antworten", { skip: SKIP }, () => {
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

  async function openHome({ scripts = true, ...options }) {
    const tab = await browser.openTab(options);
    assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    if (scripts) {
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await tab.settle();
    }
    return tab;
  }

  const { onShared, describePages } = sharedPages(openHome);

  const withClosedQuestions = (name, options, check) =>
    onShared(name, options, async (tab) => {
      await tab.evaluate(CLOSE_QUESTIONS);
      if (options.scripts !== false) await chooseLanguage(tab, "en");
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    });

  test("Nur mit der Tastatur und mit „weniger Bewegung“: Enter öffnet jede Frage und schließt die vorige, Tab führt zur nächsten, der Fokus ist zu sehen, nichts bewegt sich", async () => {
    const tab = await openHome({ ...LAPTOP, reducedMotion: true });
    try {
      await openQuestionsWithKeyboard(tab);
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  });

  pageTests(withClosedQuestions);
  questionTests(withClosedQuestions);
  describePages();
});
