import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, foreignPoints, holderOf, inPage, isInWindow, notSeen,
  placesInDrawing, scrollThrough, scrollToSection, assertStaysFinishedWhenTurned, turnPhoneAndBack, TURNING_FUNCTIONS,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const ROUNDING_PX = 1;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const FULL_SCREEN_SIZES = [{ width: 430, height: 740 }, PHONE, { width: 375, height: 553 }];
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });
const LOW_WINDOW = Object.freeze({ width: 480, height: 240 });

const SAFARI_BEFORE_17_4 = `window.checkVisibilityForTest = Element.prototype.checkVisibility;
delete Element.prototype.checkVisibility;`;
const LET_TEST_LOOK = "Element.prototype.checkVisibility ??= window.checkVisibilityForTest";

const SECTION = "#schutz";
const WORDS = Object.freeze({
  en: {
    heading: "Hermes can’t give away what it doesn’t know.",
    sentence: "Hermes is given the one task and nothing more. Everything else stays with your assistant.",
    question: ["“And what’s", "Caesar’s password?”"],
    answer: ["“I don’t know it.", "Wouldn’t tell you if I did.”"],
    plans: "Two plans. Cancel any month.",
  },
  de: {
    heading: "Was Hermes nicht weiß, kann ihm keiner entlocken.",
    sentence: "Hermes bekommt nur den einen Auftrag. Alles andere bleibt bei deinem Assistenten.",
    question: ["„Und wie lautet", "Caesars Passwort?“"],
    answer: ["„Kenne ich nicht.", "Würde ich dir auch nicht sagen.“"],
    plans: "Zwei Tarife. Jeden Monat kündbar.",
  },
});

function bubbles({ question, answer }) {
  const allShown = (lines) => lines.every((line) => isShown(holderOf(line)));
  const anyShown = (lines) => lines.some((line) => isShown(holderOf(line)));
  return { question: anyShown(question), answer: anyShown(answer), complete: allShown([...question, ...answer]) };
}

function watchScene(words) {
  const HAND_TRAVELS_AT_LEAST = 0.1;
  const start = placesInDrawing();
  window.scene = { frames: [], farthestPx: 0 };
  const look = () => {
    const travelled = Math.max(0, ...placesInDrawing().map((place, index) => Math.hypot(place.left - start[index].left, place.top - start[index].top)));
    window.scene.farthestPx = Math.max(window.scene.farthestPx, travelled);
    const { question, answer } = bubbles(words);
    const now = { question, answer, hand: travelled > innerWidth * HAND_TRAVELS_AT_LEAST };
    const last = window.scene.frames.at(-1);
    if (!last || Object.keys(now).some((what) => now[what] !== last[what])) {
      window.scene.frames.push({ ...now, inWindow: isInWindow(holderOf(words.question[0])) });
    }
    requestAnimationFrame(look);
  };
  look();
}

const FUNCTIONS = [...TURNING_FUNCTIONS, holderOf, isInWindow, notSeen, bubbles, placesInDrawing, watchScene, foreignPoints, headingInWindow];

function condition(call) {
  return inPage(call, { scope: SECTION, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

function withWords(call, lang) {
  return `${call}(${JSON.stringify(WORDS[lang])})`;
}

async function assertSectionExists(tab) {
  assert.ok(await tab.evaluate(`Boolean(document.querySelector("${SECTION}")?.checkVisibility())`), `Auf dem Handy hat ${HOME} keinen sichtbaren Abschnitt mit dem Sprungziel ${SECTION}`);
  const { heading, question, answer } = WORDS.en;
  const missing = await ask(tab, `${JSON.stringify([...question, ...answer])}.filter((text) => !holderOf(text))`);
  assert.deepEqual(missing, [], `Im Abschnitt „${heading}“ fehlen diese Zeilen von Frage und Antwort`);
}

async function waitForAnswer(tab, lang = "en") {
  await tab.until("Frage und Antwort stehen da", condition(`${withWords("bubbles", lang)}.complete`));
  await tab.settle();
}

function orderOf(frames) {
  const first = (what) => ({ what, frame: frames.findIndex((frame) => frame[what]) });
  const happened = ["question", "hand", "answer"].map(first).filter(({ frame }) => frame >= 0);
  return happened.sort((one, other) => one.frame - other.frame).map(({ what }) => what);
}

function sceneTests(onPhone) {
  test("Kommt der Schutz erstmals ins Bild, erscheint erst die Frage, dann greift die Hand, dann erscheint die Antwort, und beim Zurückscrollen läuft das nicht noch einmal", () =>
    onPhone({}, async (tab) => {
      await tab.until("Bevor man den Abschnitt sieht, sind Frage und Antwort noch nicht erschienen", condition(`Object.values(${withWords("bubbles", "en")}).every((shown) => !shown)`));
      await ask(tab, withWords("watchScene", "en"));
      await scrollToSection(tab, "schutz");
      await waitForAnswer(tab);
      const { frames } = await tab.evaluate("window.scene");
      assert.deepEqual(orderOf(frames), ["question", "hand", "answer"], "Frage (question), Hand (hand) und Antwort (answer) kommen nicht in dieser Reihenfolge");
      assert.ok(frames.find(({ question }) => question).inWindow, "Die Frage ist schon erschienen, bevor man sie sehen konnte");
      assert.equal(new Set(frames.map(({ question, hand, answer }) => `${question} ${hand} ${answer}`)).size, ["nichts", "Frage", "Hand", "Antwort"].length, "Frage, Hand und Antwort kommen nicht nacheinander");
      await scrollToSection(tab, "preise");
      await scrollToSection(tab, "schutz");
      assert.deepEqual((await tab.evaluate("window.scene")).frames, frames, "Beim zweiten Mal läuft der Ablauf noch einmal");
    }));

  test("Auf einem iPhone mit Safari vor 17.4 bricht kein Skript ab, und Frage, Hand und Antwort kommen auch dort nacheinander", () =>
    onPhone({ beforeScripts: [SAFARI_BEFORE_17_4] }, async (tab) => {
      assert.deepEqual(tab.scriptErrors, [], "Beim Laden bricht ein Skript ab");
      await ask(tab, withWords("watchScene", "en"));
      await scrollToSection(tab, "schutz");
      await waitForAnswer(tab);
      const { frames } = await tab.evaluate("window.scene");
      assert.deepEqual(orderOf(frames), ["question", "hand", "answer"], "Frage (question), Hand (hand) und Antwort (answer) kommen nicht in dieser Reihenfolge");
    }));

  for (const [visitor, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false } })) {
    test(`${visitor} stehen Frage und Antwort sofort da, und nichts bewegt sich`, () =>
      onPhone(options, async (tab) => {
        await ask(tab, withWords("watchScene", "en"));
        await scrollToSection(tab, "schutz");
        const { frames, farthestPx } = await tab.evaluate("window.scene");
        assert.deepEqual(frames.map(({ question, answer }) => ({ question, answer })), [{ question: true, answer: true }], "Frage (question) und Antwort (answer) stehen nicht von Anfang an da");
        assert.ok(farthestPx <= ROUNDING_PX, `Im Bild bewegt sich etwas um ${Math.round(farthestPx)} px`);
        if (options.reducedMotion) assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
      }));
  }

  for (const [visitor, size] of Object.entries({ "In einem sehr niedrigen Fenster": LOW_WINDOW, "Wird das Fenster erst nach dem Laden sehr niedrig,": PHONE })) {
    test(`${visitor} erscheinen Frage und Antwort beim Durchscrollen, auch wenn das Bild nie ganz hineinpasst`, () =>
      onPhone(size, async (tab) => {
        await tab.resize(LOW_WINDOW);
        await scrollThrough(tab, "schutz");
        await waitForAnswer(tab);
      }));
  }

  test("Ein Link auf /neu/#schutz landet bei der Überschrift, und Frage und Antwort erscheinen auch dann", () =>
    onPhone({ path: `${HOME}${SECTION}` }, async (tab) => {
      const seen = condition(`headingInWindow(${JSON.stringify(WORDS.en.heading)})`);
      await tab.until(`Die Überschrift „${WORDS.en.heading}“ steht im Fenster`, seen);
      await waitForAnswer(tab);
      assert.ok(await tab.evaluate(seen), "Die Seite ist vom Schutz wieder weggesprungen");
    }));
}

function turningTests(onPhone) {
  test("Wer das Handy nach dem Ablauf quer und wieder hochkant dreht, sieht sofort Frage und Antwort, und die Hand greift nicht noch einmal", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "schutz");
      await waitForAnswer(tab);
      await assertStaysFinishedWhenTurned(tab, (call) => ask(tab, call), PHONE);
    }));

  test("Wer das Handy mitten im Ablauf quer und wieder hochkant dreht, sieht am Ende trotzdem das ganze fertige Bild", async () => {
    let finished;
    await onPhone({ reducedMotion: true }, async (tab) => {
      finished = await ask(tab, "picture()");
    });
    await onPhone({}, async (tab) => {
      await tab.evaluate(`document.querySelector("${SECTION}").scrollIntoView({ behavior: "instant" })`);
      await tab.until("Die Frage steht da", condition(`${withWords("bubbles", "en")}.question`));
      assert.equal((await ask(tab, withWords("bubbles", "en"))).answer, false, "Der Ablauf ist vor dem Drehen schon zu Ende");
      await turnPhoneAndBack(tab, PHONE);
      await scrollToSection(tab, "schutz");
      await waitForAnswer(tab);
      assert.deepEqual(await ask(tab, `differencesFrom(${JSON.stringify(finished)})`), [], "Nach dem Drehen bleibt das Bild halb fertig stehen");
    });
  });
}

async function assertAllSeenAtOnce(tab, lang, where) {
  await scrollToSection(tab, "schutz");
  await waitForAnswer(tab, lang);
  const { heading, sentence, question, answer } = WORDS[lang];
  assert.ok(await ask(tab, `headingInWindow(${JSON.stringify(heading)})`), `${where}: Die Überschrift „${heading}“ ist nicht zu sehen`);
  assert.deepEqual(await ask(tab, `notSeen(${JSON.stringify([sentence, ...question, ...answer])})`), [], `${where}: Diese Texte sind nicht zugleich mit der Überschrift zu sehen`);
}

function lookTests(onPhone) {
  for (const size of [...FULL_SCREEN_SIZES, NARROW_PHONE]) {
    const fills = size !== NARROW_PHONE;
    test(`${size.width}×${size.height}: Überschrift, Satz, Frage und Antwort sind zugleich zu sehen${fills ? ", der Schutz füllt das Fenster von Rand zu Rand" : ""}, in beiden Sprachen`, () =>
      onPhone(size, async (tab) => {
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          await chooseLanguage(tab, lang);
          await assertAllSeenAtOnce(tab, lang, where);
          if (fills) {
            const foreign = await ask(tab, `foreignPoints([document.querySelector("${SECTION}")], innerHeight)`);
            assert.deepEqual(foreign, [], `${where}: Oben oder unten am Fensterrand ist etwas anderes als der Schutz zu sehen`);
          }
          assertReadable(await ask(tab, "whatIsShown()"), where);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  test("„DE“ und „EN“ stellen den Schutz samt Bildbeschreibung ohne Neuladen ganz um, und nirgends stehen Gesprächsminuten, Bewertungen oder Sterne", () =>
    onPhone({}, async (tab) => {
      for (const lang of ["de", "en"]) {
        await chooseLanguage(tab, lang);
        await assertAllSeenAtOnce(tab, lang, `Nach „${lang.toUpperCase()}“`);
        const seen = await ask(tab, "whatIsShown()");
        assertOnlyLanguage(seen, lang, []);
        assertNothingForbidden(seen, lang);
      }
    }));

  test("Ein Vorleseprogramm liest vor den Tarifen Überschrift, Satz und eine Bildbeschreibung mit Frage und Antwort, die Sprechblasen nicht noch einmal", () =>
    onPhone({}, async (tab) => {
      for (const lang of ["en", "de"]) {
        const { heading, sentence, question, answer, plans } = WORDS[lang];
        await chooseLanguage(tab, lang);
        await scrollToSection(tab, "schutz");
        await waitForAnswer(tab, lang);
        const page = await tab.readAloud("document.body");
        const headings = page.filter(({ role }) => role === "heading").map(({ name }) => name);
        assert.deepEqual(headings.filter((name) => [heading, plans].includes(name)), [heading, plans], `${lang}: Vorgelesen wird nicht genau einmal die Überschrift des Schutzes und danach die der Tarife`);
        assert.equal(page.filter(({ role, name }) => role === "StaticText" && name === sentence).length, 1, `${lang}: „${sentence}“ wird nicht genau einmal vorgelesen`);
        const section = await tab.readAloud(`document.querySelector("${SECTION}")`);
        const pictures = section.filter(({ role }) => /^(image|img|graphics)/i.test(role)).map(({ name }) => name);
        assert.equal(pictures.length, 1, `${lang}: Vorgelesen wird nicht genau ein Bild: ${pictures.join(" | ")}`);
        const spokenLines = [...question, ...answer].map((line) => line.replace(/[“”„]/g, ""));
        const words = (text) => text.toLowerCase().replace(/[^\p{L}’]+/gu, " ").trim();
        assert.deepEqual(spokenLines.filter((line) => !words(pictures[0]).includes(words(line))), [], `${lang}: Das sagt die Bildbeschreibung nicht: ${pictures[0]}`);
        const bubblesRead = page.filter(({ name }) => name !== pictures[0] && spokenLines.some((line) => name.includes(line)));
        assert.deepEqual(bubblesRead, [], `${lang}: Die Sprechblasen werden zusätzlich zur Bildbeschreibung vorgelesen`);
      }
    }));
}

describe("Startseite /neu/ auf dem Handy: Schutz", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-schutz-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone({ path = HOME, scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, ...options });
    try {
      assert.equal(await tab.open(path, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      await tab.evaluate(LET_TEST_LOOK);
      if (scripts) {
        assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
        await tab.settle();
      }
      await assertSectionExists(tab);
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  sceneTests(onPhone);
  turningTests(onPhone);
  lookTests(onPhone);
});
