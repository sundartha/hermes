import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { assertNothingForbidden, assertOnlyLanguage, assertReadable, inPage, inScope, isCovered } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const HALF = 2;
const ROUNDING_PX = 1;
const SCAN_STEP_PX = 8;
const QUESTION_COUNT = 5;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LARGE_PHONE = Object.freeze({ width: 430, height: 740 });
const PHONE = Object.freeze({ width: 390, height: 664 });
const SMALL_PHONE = Object.freeze({ width: 375, height: 553 });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });

const PHONE_VERSION = '[data-fassung="handy"]';
const CLOSING = `${PHONE_VERSION} > :last-child`;
const QUESTIONS = "#fragen";
const FOOTER = "footer";
const WALL = "rgb(75, 30, 41)";
const MAIL = "mailto:kontakt@sundartha.com";
const NOT_TRANSLATED = ["Starter", "Pro"];

const WORDS = Object.freeze({
  en: {
    questions: "Five questions, five answers.",
    more: "Something else?",
    closing: "Your assistant is waiting for its number.",
    price: "from €4.99 a month",
    footer: ["Pricing", "Questions", "Contact", "Imprint", "Privacy", "Terms", "Cancel contracts here", "Withdraw from contract", "DE", "EN"],
  },
  de: {
    questions: "Fünf Fragen, fünf Antworten.",
    more: "Etwas anderes?",
    closing: "Dein Assistent wartet auf seine Nummer.",
    price: "ab 4,99 € im Monat",
    footer: ["Preise", "Fragen", "Kontakt", "Impressum", "Datenschutz", "AGB", "Verträge hier kündigen", "Vertrag widerrufen", "DE", "EN"],
  },
});

function answerTo(summary) {
  const parts = [...summary.parentElement.children];
  const shown = parts.filter((part) => part !== summary && isShown(part));
  return shown.map(shownText).join(" ");
}

function questionList() {
  const summaries = [...document.querySelectorAll("#fragen summary")].filter(isShown);
  return summaries.map((summary) => ({ question: shownText(summary), answer: answerTo(summary) }));
}

function centerOfQuestion(index) {
  const summary = document.querySelectorAll("#fragen summary")[index];
  summary.scrollIntoView({ block: "center", behavior: "instant" });
  const box = summary.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

function mailLinks() {
  return inScope("a").map((link) => ({ href: link.href, sentence: shownText(link.parentElement) }));
}

function closingSection(wording) {
  return [...document.querySelectorAll("h2")].find((heading) => isShown(heading) && shownText(heading) === wording)?.closest("section");
}

function foreignPoints(parts, step) {
  const points = [];
  for (let top = 0; top < innerHeight; top += step) points.push(top);
  points.push(innerHeight - 1);
  return points
    .flatMap((top) => [1, innerWidth / HALF, innerWidth - HALF].map((left) => ({ left, top, hit: document.elementFromPoint(left, top) })))
    .filter(({ hit }) => !parts.some((part) => part?.contains(hit)))
    .map(({ left, top, hit }) => `${left}/${top}: ${hit?.cloneNode().outerHTML}`);
}

function textsAtOnce(parts) {
  return parts.flatMap((part) => [...part.querySelectorAll("*")]).filter(isShown).flatMap((element) =>
    [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()).map((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
      const inWindow = boxes.every((box) => box.top >= -ROUNDING_PX && box.bottom <= innerHeight + ROUNDING_PX);
      return { text: shownText(element), seen: inWindow && boxes.every((box) => !isCovered(element, box)) };
    }),
  );
}

function pageEnd(wording, step) {
  const parts = [closingSection(wording), document.querySelector("footer")];
  if (!parts[0]) return null;
  return { foreign: foreignPoints(parts, step), texts: textsAtOnce(parts), closing: shownText(parts[0]) };
}

function grounds() {
  const colorOf = (element) => getComputedStyle(element).backgroundColor;
  return { page: colorOf(document.body), footer: colorOf(document.querySelector("footer")) };
}

const FUNCTIONS = [answerTo, questionList, centerOfQuestion, mailLinks, closingSection, foreignPoints, textsAtOnce, pageEnd, grounds, headingInWindow];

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

async function scrollToEnd(tab) {
  await tab.evaluate(`scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })`);
  await tab.settle();
  await tab.until("Die Seite steht ganz unten", `(() => {
    const end = document.documentElement.scrollHeight - innerHeight;
    if (Math.abs(scrollY - end) <= 1) return true;
    scrollTo({ top: end, behavior: "instant" });
    return false;
  })()`);
  await tab.settle();
}

async function scrollToSection(tab, id) {
  assert.ok(await tab.evaluate(`Boolean(document.getElementById(${JSON.stringify(id)})?.checkVisibility())`), `Auf dem Handy hat ${HOME} keinen sichtbaren Abschnitt mit dem Sprungziel #${id}`);
  await tab.evaluate(`document.getElementById(${JSON.stringify(id)}).scrollIntoView({ behavior: "instant", block: "start" })`);
  await tab.settle();
}

async function assertOnlyOpen(tab, index, how) {
  const list = await ask(tab, "questionList()");
  const open = list.filter(({ answer }) => answer).map(({ question }) => question);
  assert.deepEqual(open, [list[index].question], `${how}: Offen ist nicht genau die Antwort auf „${list[index].question}“`);
  return list[index].answer;
}

async function assertFiveClosedQuestions(tab) {
  const list = await ask(tab, "questionList()");
  assert.equal(list.length, QUESTION_COUNT, `Es stehen nicht genau fünf Fragen da: ${list.map(({ question }) => question).join(" | ")}`);
  assert.deepEqual(list.filter(({ answer }) => answer), [], "Schon vor dem Antippen steht eine Antwort da");
}

async function tapQuestion(tab, index) {
  const spot = await ask(tab, `centerOfQuestion(${index})`);
  await tab.clickAt(spot.left, spot.top);
}

async function tapThroughQuestions(tab) {
  await assertFiveClosedQuestions(tab);
  const answers = [];
  for (let index = 0; index < QUESTION_COUNT; index += 1) {
    await tapQuestion(tab, index);
    answers.push(await assertOnlyOpen(tab, index, "Antippen"));
  }
  assert.equal(new Set(answers).size, QUESTION_COUNT, "Zwei Fragen haben dieselbe Antwort");
}

async function assertMailLink(tab, lang) {
  const links = (await ask(tab, "mailLinks()", QUESTIONS)).filter(({ sentence }) => sentence.startsWith(WORDS[lang].more));
  assert.deepEqual(links.map(({ href }) => href), [MAIL], `„${WORDS[lang].more}“ führt nicht auf ${MAIL}`);
}

async function assertSectionFillsWindow(tab) {
  await scrollToSection(tab, "fragen");
  const foreign = await ask(tab, `foreignPoints([document.querySelector(${JSON.stringify(QUESTIONS)})], innerHeight)`);
  assert.deepEqual(foreign, [], "Oben oder unten am Fensterrand ist etwas anderes als die Fragen zu sehen");
}

async function lookAtEnd(tab, lang) {
  await scrollToEnd(tab);
  const end = await ask(tab, `pageEnd(${JSON.stringify(WORDS[lang].closing)}, ${SCAN_STEP_PX})`);
  assert.ok(end, `Auf dem Handy fehlt am Seitenende der Schluss mit der Überschrift „${WORDS[lang].closing}“`);
  return end;
}

function assertEndFillsWindow(end, where) {
  assert.deepEqual(end.foreign, [], `${where}: Am Seitenende ist neben Schluss und Fuß noch etwas anderes zu sehen`);
}

function assertAllSeenAtOnce(end, lang, where) {
  assert.ok(end.closing.includes(WORDS[lang].price), `${where}: Der Schluss nennt nicht „${WORDS[lang].price}“: ${end.closing}`);
  const shown = end.texts.map(({ text }) => text);
  assert.deepEqual(WORDS[lang].footer.filter((label) => !shown.includes(label)), [], `${where}: Diese Verweise und Knöpfe fehlen im Fuß`);
  assert.deepEqual(end.texts.filter(({ seen }) => !seen).map(({ text }) => text), [], `${where}: Diese Texte von Schluss und Fuß sind am Seitenende nicht zu sehen`);
}

function questionTests(onPhone) {
  test("Antippen einer der fünf Fragen zeigt ihre Antwort und schließt die vorher offene", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "fragen");
      await tapThroughQuestions(tab);
    }));

  test("Ohne JavaScript gehen die Fragen genauso auf und zu, der Mail-Verweis hat sein Ziel, und der Schluss steht auf Englisch da", () =>
    onPhone({ scripts: false }, async (tab) => {
      assert.equal(await tab.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].some((button) => button.checkVisibility())`), false, "Die Cookie-Karte ist offen, also liefen die Skripte der Seite doch");
      await scrollToSection(tab, "fragen");
      await tapThroughQuestions(tab);
      await assertMailLink(tab, "en");
      const end = await lookAtEnd(tab, "en");
      assert.ok(end.closing.includes(WORDS.en.price), `Der Schluss nennt nicht „${WORDS.en.price}“: ${end.closing}`);
    }));

  test("Nur mit der Tastatur und mit „weniger Bewegung“: Eingabe öffnet jede Frage, Tab führt weiter bis zum Mail-Verweis, der Fokus ist zu sehen, nichts bewegt sich", () =>
    onPhone({ reducedMotion: true }, async (tab) => {
      await scrollToSection(tab, "fragen");
      await assertFiveClosedQuestions(tab);
      const atRest = await ask(tab, "controls()", QUESTIONS);
      await tab.evaluate(`document.querySelector("${QUESTIONS} summary").focus()`);
      for (let index = 0; index < QUESTION_COUNT; index += 1) {
        const focus = await ask(tab, "focused()", QUESTIONS);
        assert.equal(focus?.name, atRest[index].name, "Tab führt nicht zur nächsten Frage");
        await tab.press("Enter");
        await assertOnlyOpen(tab, index, "Eingabe");
        assert.notEqual((await ask(tab, "focused()", QUESTIONS)).look, atRest[index].look, `Bei „${focus.name}“ ist der Fokus nicht zu sehen`);
        await tab.press("Tab");
      }
      assert.equal(await tab.evaluate("document.activeElement.href"), MAIL, "Nach der letzten Frage führt Tab nicht zum Mail-Verweis");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
    }));

  test("„Something else?“ führt zu einer Mail an kontakt@sundartha.com, auf Deutsch ebenso", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "fragen");
      await assertMailLink(tab, "en");
      await chooseLanguage(tab, "de");
      await assertMailLink(tab, "de");
    }));

  test("Ein Link auf /neu/#fragen landet bei der Überschrift der Fragen", () =>
    onPhone({ path: `${HOME}${QUESTIONS}` }, async (tab) => {
      const seen = condition(`headingInWindow(${JSON.stringify(WORDS.en.questions)})`);
      await tab.until(`Die Überschrift „${WORDS.en.questions}“ steht im Fenster`, seen);
      await tab.settle();
      assert.ok(await tab.evaluate(seen), "Die Seite ist von den Fragen wieder weggesprungen");
    }));

  for (const size of [LARGE_PHONE, PHONE, SMALL_PHONE]) {
    test(`${size.width}×${size.height}: Die Fragen füllen das Fenster von Rand zu Rand, in beiden Sprachen`, () =>
      onPhone(size, async (tab) => {
        await assertSectionFillsWindow(tab);
        await chooseLanguage(tab, "de");
        await assertSectionFillsWindow(tab);
      }));
  }
}

function endTests(onPhone) {
  test("Am Seitenende füllen Schluss und Fuß das Fenster, und alles davon ist zugleich zu sehen, auch nach Sprachwechsel und in einem anders großen Fenster", () =>
    onPhone(PHONE, async (tab) => {
      const check = async (lang, where) => {
        const end = await lookAtEnd(tab, lang);
        assertEndFillsWindow(end, where);
        assertAllSeenAtOnce(end, lang, where);
      };
      await check("en", "390×664, englisch");
      await chooseLanguage(tab, "de");
      await check("de", "390×664, nach „DE“");
      await tab.resize(LARGE_PHONE);
      await check("de", "vergrößert auf 430×740");
      await tab.resize(PHONE);
      await check("de", "wieder 390×664");
      await chooseLanguage(tab, "en");
      await check("en", "390×664, nach „EN“");
    }));

  for (const size of [SMALL_PHONE, NARROW_PHONE]) {
    test(`${size.width}×${size.height}: Schluss und Fuß füllen das Seitenende, und kein Text der Fragen, des Schlusses oder des Fußes ist abgeschnitten oder verdeckt`, () =>
      onPhone(size, async (tab) => {
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          assertEndFillsWindow(await lookAtEnd(tab, lang), `${size.width}×${size.height}, ${lang}`);
          await assertAllReadable(tab, lang);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  test("Der Seitengrund hat am Seitenende die Farbe des Fußes und sonst die der Wand", () =>
    onPhone({}, async (tab) => {
      const isWall = condition(`grounds().page === ${JSON.stringify(WALL)}`);
      await tab.until("Oben hat der Seitengrund die Farbe der Wand", isWall);
      await scrollToEnd(tab);
      await tab.until("Am Seitenende hat der Seitengrund die Farbe des Fußes", condition("grounds().page === grounds().footer"));
      await scrollToSection(tab, "preise");
      await tab.until("Zurück bei den Tarifen hat der Seitengrund wieder die Farbe der Wand", isWall);
    }));
}

async function assertAllReadable(tab, lang) {
  for (let index = 0; index < QUESTION_COUNT; index += 1) {
    await tapQuestion(tab, index);
    assertReadable(await ask(tab, "whatIsShown()", QUESTIONS), `Fragen, ${lang}, Antwort ${index + 1} offen`);
  }
  await tapQuestion(tab, QUESTION_COUNT - 1);
  assertReadable(await ask(tab, "whatIsShown()", CLOSING), `Schluss, ${lang}`);
  assertReadable(await ask(tab, "whatIsShown()", FOOTER), `Fuß, ${lang}`);
}

function wordingTests(onPhone) {
  test("„DE“ und „EN“ stellen Fragen, Antworten und Schluss ohne Neuladen ganz um, und nirgends stehen Gesprächsminuten, Bewertungen oder Sterne", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "fragen");
      for (const lang of ["de", "en"]) {
        await chooseLanguage(tab, lang);
        await lookAtEnd(tab, lang);
        for (let index = 0; index < QUESTION_COUNT; index += 1) {
          await tapQuestion(tab, index);
          await assertOnlyOpen(tab, index, `Antippen, ${lang}`);
          const seen = await ask(tab, "whatIsShown()", PHONE_VERSION);
          assertOnlyLanguage(seen, lang, NOT_TRANSLATED);
          assertNothingForbidden(seen, lang);
        }
        await tapQuestion(tab, QUESTION_COUNT - 1);
      }
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Ein Vorleseprogramm liest die Überschriften von Fragen und Schluss und jede Frage genau einmal, geschlossene Antworten nicht", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "fragen");
      const spoken = await tab.readAloud("document.body");
      const count = (matches) => spoken.filter(matches).length;
      for (const heading of [WORDS.en.questions, WORDS.en.closing]) {
        assert.equal(count(({ role, name }) => role === "heading" && name === heading), 1, `„${heading}“ wird nicht genau einmal vorgelesen`);
      }
      await assertFiveClosedQuestions(tab);
      const questions = (await ask(tab, "questionList()")).map(({ question }) => question);
      for (const question of questions) {
        assert.equal(count(({ role, name }) => role === "StaticText" && name === question), 1, `„${question}“ wird nicht genau einmal vorgelesen`);
      }
      await tapQuestion(tab, 0);
      const answer = await assertOnlyOpen(tab, 0, "Antippen");
      assert.ok(!spoken.some(({ name }) => name === answer), "Eine geschlossene Antwort wurde vorgelesen");
      assert.equal((await tab.readAloud("document.body")).filter(({ role, name }) => role === "StaticText" && name === answer).length, 1, "Die offene Antwort wird nicht genau einmal vorgelesen");
    }));
}

describe("Startseite /neu/ auf dem Handy: Fragen und Schluss", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-schluss-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone({ path = HOME, scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...PHONE, ...options });
    try {
      assert.equal(await tab.open(path, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      if (scripts) {
        assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
        await tab.settle();
      }
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  questionTests(onPhone);
  endTests(onPhone);
  wordingTests(onPhone);
});
