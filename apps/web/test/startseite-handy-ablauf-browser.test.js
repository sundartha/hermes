import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { undrawnWords, WORDS } from "./ablauf-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, holderOf, inPage, isInWindow, notSeen, placesInDrawing, scrollThrough, scrollToSection, TURNING_FUNCTIONS,
  wrongAboutWingInCorner,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const ROUNDING_PX = 1;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const SIZES = [{ width: 320, height: 568 }, { width: 360, height: 740 }, { width: 375, height: 553 }, PHONE, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 559, height: 900 }];
const LOW_WINDOW = Object.freeze({ width: 480, height: 240 });

const SECTION = "#loslegen";
const NAMES_IN_DRAWING = ["Hermes"];

function linesOf(lang) {
  const { task, promise, summary, captions } = WORDS[lang];
  return [task.join(" "), ...promise, ...summary, ...captions];
}

function story({ task, promise, summary }) {
  const anyShown = (lines) => lines.some((line) => isShown(holderOf(line)));
  return { task: isShown(holderOf(task.join(" "))), promise: anyShown(promise), summary: anyShown(summary) };
}

function allShown(lines) {
  return lines.every((line) => isShown(holderOf(line)));
}

function notDrawn(lines) {
  return lines.flatMap((line) => undrawnWords(holderOf(line)).map((word) => `${word} (${line})`));
}

function watchStory(words) {
  const start = placesInDrawing();
  window.story = { frames: [], farthestPx: 0 };
  const look = () => {
    const travelled = placesInDrawing().map((place, index) => Math.hypot(place.left - start[index].left, place.top - start[index].top));
    window.story.farthestPx = Math.max(window.story.farthestPx, ...travelled);
    const now = story(words);
    const last = window.story.frames.at(-1);
    if (!last || Object.keys(now).some((what) => now[what] !== last[what])) window.story.frames.push(now);
    requestAnimationFrame(look);
  };
  look();
}

const FUNCTIONS = [...TURNING_FUNCTIONS, holderOf, isInWindow, notSeen, placesInDrawing, story, allShown, undrawnWords, notDrawn, watchStory, headingInWindow, wrongAboutWingInCorner];

function condition(call) {
  return inPage(call, { scope: SECTION, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function waitForFinishedPicture(tab, lang = "en") {
  await tab.until("Auftrag, Zusage der Taverne und Zusammenfassung stehen da", condition(`allShown(${JSON.stringify(linesOf(lang))})`));
  await tab.settle();
}

async function turnPhoneAndBack(tab) {
  await tab.resize(PHONE_SIDEWAYS);
  await tab.resize(PHONE);
}

function storyTests(onPhone) {
  test("Beim Hinscrollen steht erst nur der Auftrag da, dann sagt die Taverne zu, zuletzt kommt die Zusammenfassung in den Chat", () =>
    onPhone({}, async (tab) => {
      const steps = [
        { task: true, promise: false, summary: false },
        { task: true, promise: true, summary: false },
        { task: true, promise: true, summary: true },
      ];
      await ask(tab, `watchStory(${JSON.stringify(WORDS.en)})`);
      await scrollToSection(tab, "loslegen");
      await waitForFinishedPicture(tab);
      const { frames } = await tab.evaluate("window.story");
      assert.deepEqual(frames.slice(-steps.length), steps, "Auftrag (task), Zusage (promise) und Zusammenfassung (summary) kommen nicht nacheinander");
    }));

  for (const [visitor, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false } })) {
    test(`${visitor} ist das fertige Bild sofort da, und nichts bewegt sich`, () =>
      onPhone(options, async (tab) => {
        await ask(tab, `watchStory(${JSON.stringify(WORDS.en)})`);
        await scrollToSection(tab, "loslegen");
        const { frames, farthestPx } = await tab.evaluate("window.story");
        assert.deepEqual(frames, [{ task: true, promise: true, summary: true }], "Auftrag (task), Zusage (promise) und Zusammenfassung (summary) stehen nicht von Anfang an da");
        assert.ok(farthestPx <= ROUNDING_PX, `Im Bild bewegt sich etwas um ${Math.round(farthestPx)} px`);
      }));
  }

  test("In einem sehr niedrigen Fenster (480×240) wird das Bild beim Durchscrollen fertig, auch wenn es nie ganz hineinpasst", () =>
    onPhone(LOW_WINDOW, async (tab) => {
      await scrollThrough(tab, "loslegen");
      await waitForFinishedPicture(tab);
    }));
}

function turningTests(onPhone) {
  test("Wer das Handy nach dem Ablauf quer und wieder hochkant dreht, sieht sofort das fertige Bild, und nichts läuft noch einmal", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "loslegen");
      await waitForFinishedPicture(tab);
      await ask(tab, "watchTurning()");
      await turnPhoneAndBack(tab);
      const { framesAfterwards, differences } = await tab.evaluate("window.turning");
      assert.ok(framesAfterwards > 0, "Nach dem Zurückdrehen wurde kein Bild aufgezeichnet");
      assert.deepEqual(differences, [], "Nach dem Zurückdrehen steht nicht durchgehend das fertige Bild da");
    }));
}

async function assertAllSeenAtOnce(tab, lang, where) {
  await scrollToSection(tab, "loslegen");
  await waitForFinishedPicture(tab, lang);
  const { heading } = WORDS[lang];
  const lines = JSON.stringify(linesOf(lang));
  assert.ok(await ask(tab, `headingInWindow(${JSON.stringify(heading)})`), `${where}: Die Überschrift „${heading}“ ist nicht zu sehen`);
  assert.deepEqual(await ask(tab, `notDrawn(${lines})`), [], `${where}: Diese Wörter stehen im Bild, sind aber nicht gezeichnet`);
  assert.deepEqual(await ask(tab, `notSeen(${lines})`), [], `${where}: Diese Zeilen sind nicht zugleich mit der Überschrift zu sehen`);
}

function lookTests(onPhone) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Überschrift und alle Zeilen des Bildes sind zugleich zu sehen, der Flügel sitzt frei oben rechts, in beiden Sprachen`, () =>
      onPhone({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          await chooseLanguage(tab, lang);
          await assertAllSeenAtOnce(tab, lang, where);
          await tab.until(`${where}: Der Flügel sitzt frei oben rechts`, condition("wrongAboutWingInCorner().length === 0"));
          const seen = await ask(tab, "whatIsShown()");
          assertReadable(seen, where);
          assertOnlyLanguage(seen, lang, NAMES_IN_DRAWING);
          assertNothingForbidden(seen, lang);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  test("Ein Vorleseprogramm liest die Überschrift, die Auswahl und genau eine Bildbeschreibung, die Zeilen im Bild nicht noch einmal, und antippen lassen sich genau die drei Aufträge", () =>
    onPhone({ reducedMotion: true }, async (tab) => {
      for (const lang of ["en", "de"]) {
        const { heading, choice, described } = WORDS[lang];
        await chooseLanguage(tab, lang);
        const section = await tab.readAloud(`document.querySelector("${SECTION}")`);
        const pictures = section.filter(({ role, name }) => /^(image|img|graphics)/i.test(role) || (role === "figure" && name)).map(({ name }) => name);
        assert.equal(pictures.length, 1, `${lang}: Vorgelesen wird nicht genau ein Bild: ${pictures.join(" | ")}`);
        assert.deepEqual(described.filter((words) => !pictures[0].includes(words)), [], `${lang}: Das sagt die Bildbeschreibung nicht: ${pictures[0]}`);
        const besides = section.filter(({ role, name }) => role === "StaticText" && ![heading, choice.asked, ...choice.tasks].some((words) => words.includes(name.trim()))).map(({ name }) => name);
        assert.deepEqual(besides, [], `${lang}: Zeilen aus dem Bild werden zusätzlich zur Bildbeschreibung vorgelesen`);
        assert.deepEqual((await ask(tab, "controls()")).map(({ name }) => name), choice.tasks, `${lang}: Antippen lassen sich nicht genau die drei Aufträge`);
      }
    }));
}

describe("Startseite auf dem Handy: Wie dein Assistent zum Hörer greift", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-ablauf-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone({ scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, ...options });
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

  storyTests(onPhone);
  turningTests(onPhone);
  lookTests(onPhone);
});
