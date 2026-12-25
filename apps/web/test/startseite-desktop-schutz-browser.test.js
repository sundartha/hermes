import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, DESKTOP_VERSION, HALF, holderOf, inPage, inScope, scrollThrough, scrollToSection,
} from "./startseite-im-browser.js";
import { assertInOrder, assertReadOnce, bubbles, SCENE_FUNCTIONS, withWords, WORDS } from "./schutz-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const ROUNDING_PX = 1;
const EDGE_TOLERANCE_PX = 12;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const NARROW_WINDOW = Object.freeze({ width: 700, height: 900 });
const WIDEST_WITH_TALL_PICTURE = Object.freeze({ width: 760, height: 1000 });
const NARROWEST_WITH_WIDE_PICTURE = Object.freeze({ width: 761, height: 1000 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const LOW_AND_WIDE_WINDOWS = Object.freeze([{ width: 1366, height: 650 }, { width: 2560, height: 1080 }]);
const TALL = "hoher Ausschnitt: Antwort unter der Frage";
const WIDE = "breiter Ausschnitt: Antwort rechts neben der Frage";
const SIZES = [
  { width: 560, height: 800 },
  NARROW_WINDOW,
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  LAPTOP,
  { width: 1366, height: 650 },
  { width: 1920, height: 1080 },
];

const SECTION = `${DESKTOP_VERSION} [data-anker="schutz"]`;

function placeOf(lines) {
  const boxes = lines.map((line) => holderOf(line).getBoundingClientRect());
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    right: Math.max(...boxes.map((box) => box.right)),
    top: Math.min(...boxes.map((box) => box.top)),
    bottom: Math.max(...boxes.map((box) => box.bottom)),
  };
}

function cropShown({ question, answer }) {
  const asked = placeOf(question);
  const answered = placeOf(answer);
  if (answered.top >= asked.bottom) return TALL;
  if (answered.left >= asked.right && answered.top < asked.bottom && asked.top < answered.bottom) return WIDE;
  return `weder noch: Frage ${JSON.stringify(asked)}, Antwort ${JSON.stringify(answered)}`;
}

function timesShown({ question, answer }) {
  const texts = inScope("text").map((element) => element.textContent.trim());
  return [...question, ...answer].map((line) => `${texts.filter((text) => text === line).length}× ${line}`);
}

function hermesShown() {
  const hermes = inScope('use[href$="hm-figur"]')[0]?.getBoundingClientRect();
  if (!hermes) return false;
  const section = document.querySelector(window.scopeUnderTest).getBoundingClientRect();
  return [hermes.left >= 0, hermes.right <= innerWidth, hermes.top >= section.top, hermes.bottom <= section.bottom].every(Boolean);
}

function wingOnAnkle() {
  const FOOT_STARTS_AT = 0.8;
  const hermes = inScope('use[href$="hm-figur"]')[0].getBoundingClientRect();
  const wing = inScope('img[src*="reel-fluegel"]')[0].getBoundingClientRect();
  const middle = wing.left + wing.width / HALF;
  const between = (value, from, to) => value > from && value < to;
  return between(middle, hermes.left, hermes.right)
    && between(wing.bottom, hermes.top + hermes.height * FOOT_STARTS_AT, hermes.bottom + ROUNDING_PX)
    && wing.height < hermes.height / HALF;
}

function visibleArm() {
  const STEP_PX = 6;
  const arm = document.querySelector(window.scopeUnderTest).querySelector(".sw-arm");
  const box = arm.getBoundingClientRect();
  const isDrawnOnTop = (left, top) => arm.contains(document.elementsFromPoint(left, top).find((element) => element.closest("svg") && isShown(element)));
  const places = [];
  for (let left = Math.max(0, box.left); left < Math.min(innerWidth, box.right); left += STEP_PX) {
    for (let top = Math.max(0, box.top); top < Math.min(innerHeight, box.bottom); top += STEP_PX) {
      if (isDrawnOnTop(left, top)) places.push(left);
    }
  }
  return places.length ? { left: Math.round(Math.min(...places)) } : null;
}

function holdSceneAtStart() {
  const section = document.querySelector(window.scopeUnderTest);
  const observer = new MutationObserver(() => {
    const animations = section.getAnimations({ subtree: true });
    if (!animations.length) return;
    for (const animation of animations) animation.pause();
    window.heldScene = animations;
    observer.disconnect();
  });
  observer.observe(section, { attributes: true, subtree: true });
}

function armThroughoutScene(words) {
  const STEP_MS = 100;
  const animations = window.heldScene;
  const end = Math.max(...animations.map((animation) => animation.effect.getComputedTiming().endTime));
  const moments = [];
  for (let ms = 0; ms < end + STEP_MS; ms += STEP_MS) {
    for (const animation of animations) animation.currentTime = Math.min(ms, end);
    moments.push({ ms: Math.min(ms, end), question: bubbles(words).question, arm: visibleArm() });
  }
  return moments;
}

const CROPS = `const TALL = ${JSON.stringify(TALL)}; const WIDE = ${JSON.stringify(WIDE)};`;
const FUNCTIONS = [CROPS, ...SCENE_FUNCTIONS, headingInWindow, placeOf, cropShown, timesShown, hermesShown, wingOnAnkle, visibleArm, holdSceneAtStart, armThroughoutScene];

function condition(call) {
  return inPage(call, { scope: SECTION, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function showSection(tab) {
  await tab.evaluate(`document.querySelector('${SECTION}').scrollIntoView({ behavior: "instant", block: "start" })`);
  await tab.settle();
}

async function waitForAnswer(tab, lang = "en") {
  await tab.until("Frage und Antwort stehen da", condition(`${withWords("bubbles", lang)}.complete`));
  await tab.settle();
}

async function assertSectionExists(tab) {
  assert.ok(await tab.evaluate(`Boolean(document.querySelector('${SECTION}')?.checkVisibility())`), `Ab 560 px Breite hat ${HOME} keinen sichtbaren Abschnitt „${WORDS.en.heading}“ (Sprungziel schutz)`);
}

async function assertCrop(tab, { lang = "en", crop, where }) {
  assert.equal(await ask(tab, withWords("cropShown", lang)), crop, `${where}: falscher Bildausschnitt`);
  const lines = [...WORDS[lang].question, ...WORDS[lang].answer];
  assert.deepEqual(await ask(tab, withWords("timesShown", lang)), lines.map((line) => `1× ${line}`), `${where}: Nicht jede Zeile von Frage und Antwort steht genau einmal da`);
}

async function assertWingOnAnkle(tab, where) {
  await tab.until(`${where}: Der Flügel ist geladen`, condition(`inScope('img[src*="reel-fluegel"]').some((picture) => picture.naturalWidth > 0)`));
  assert.ok(await ask(tab, "hermesShown()"), `${where}: Hermes ist nicht ganz zu sehen`);
  assert.ok(await ask(tab, "wingOnAnkle()"), `${where}: Der Flügel sitzt nicht an Hermes’ Knöchel`);
}

function sceneTests(onDesktop) {
  for (const size of [LAPTOP, NARROW_WINDOW]) {
    test(`${size.width}×${size.height}: Kommt der Schutz erstmals ins Bild, erscheint erst die Frage, dann greift die Hand, dann erscheint die Antwort, und beim Zurückscrollen läuft das nicht noch einmal`, () =>
      onDesktop(size, async (tab) => {
        await tab.until("Bevor man den Abschnitt sieht, sind Frage und Antwort noch nicht erschienen", condition(`Object.values(${withWords("bubbles", "en")}).every((shown) => !shown)`));
        await ask(tab, withWords("watchScene", "en"));
        await showSection(tab);
        await waitForAnswer(tab);
        const { frames } = await tab.evaluate("window.scene");
        assertInOrder(frames);
        await scrollToSection(tab, "preise");
        await showSection(tab);
        assert.deepEqual((await tab.evaluate("window.scene")).frames, frames, "Beim zweiten Mal läuft der Ablauf noch einmal");
      }));
  }

  for (const size of [LAPTOP, ...LOW_AND_WIDE_WINDOWS]) {
    test(`${size.width}×${size.height}: Vom fremden Arm ist nichts zu sehen, bevor die Frage erscheint, und danach kommt er nur rechts hinter der Mauer hervor, nie über ihr`, () =>
      onDesktop(size, async (tab) => {
        await ask(tab, "holdSceneAtStart()");
        await showSection(tab);
        await tab.until("Der Ablauf hat begonnen", "Boolean(window.heldScene)");
        const moments = await ask(tab, withWords("armThroughoutScene", "en"));
        const wallEnds = moments.at(-1).arm?.left;
        assert.ok(wallEnds > 0, "Am Ende des Ablaufs ragt der Arm nicht hinter der Mauer hervor");
        assert.equal(moments[0].question, false, "Die Frage steht schon vor dem Ablauf da");
        assert.deepEqual(moments.filter(({ question, arm }) => !question && arm), [], "Der fremde Arm ist schon zu sehen, bevor die Frage erscheint");
        assert.deepEqual(moments.filter(({ arm }) => arm && arm.left < wallEnds - EDGE_TOLERANCE_PX), [], `Der fremde Arm ist links der Mauerkante (bei ${wallEnds} px) zu sehen, also über der Mauer`);
      }));
  }

  for (const [visitor, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false } })) {
    test(`${visitor} stehen Frage und Antwort sofort da, und nichts bewegt sich`, () =>
      onDesktop(options, async (tab) => {
        await ask(tab, withWords("watchScene", "en"));
        await showSection(tab);
        const { frames, farthestPx } = await tab.evaluate("window.scene");
        assert.deepEqual(frames.map(({ question, answer }) => ({ question, answer })), [{ question: true, answer: true }], "Frage (question) und Antwort (answer) stehen nicht von Anfang an da");
        assert.ok(farthestPx <= ROUNDING_PX, `Im Bild bewegt sich etwas um ${Math.round(farthestPx)} px`);
        if (options.reducedMotion) assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
      }));
  }

  test("Handy im Querformat (844×390): Frage und Antwort erscheinen beim Durchscrollen, auch wenn das Bild kaum hineinpasst", () =>
    onDesktop(PHONE_SIDEWAYS, async (tab) => {
      await scrollThrough(tab, "schutz");
      await waitForAnswer(tab);
    }));

  test("Ein Link auf /neu/#schutz landet bei der Überschrift, und Frage und Antwort erscheinen auch dann", () =>
    onDesktop({ path: `${HOME}#schutz` }, async (tab) => {
      const seen = condition(`headingInWindow(${JSON.stringify(WORDS.en.heading)})`);
      await tab.until(`Die Überschrift „${WORDS.en.heading}“ steht im Fenster`, seen);
      await waitForAnswer(tab);
      assert.ok(await tab.evaluate(seen), "Die Seite ist vom Schutz wieder weggesprungen");
    }));
}

function cropTests(onDesktop) {
  test("Bis 760 px Breite zeigt das Bild den hohen Ausschnitt, ab 761 px den breiten, auch wenn man das Fenster nur zieht, und der Ablauf beginnt dabei nicht von vorn", () =>
    onDesktop(LAPTOP, async (tab) => {
      await showSection(tab);
      await waitForAnswer(tab);
      await assertCrop(tab, { crop: WIDE, where: "1280 px" });
      await ask(tab, "watchTurning()");
      for (const [size, crop] of [[WIDEST_WITH_TALL_PICTURE, TALL], [NARROWEST_WITH_WIDE_PICTURE, WIDE], [NARROW_WINDOW, TALL], [LAPTOP, WIDE]]) {
        await tab.resize(size);
        const where = `Auf ${size.width} px gezogen`;
        await assertCrop(tab, { crop, where });
        await assertWingOnAnkle(tab, where);
      }
      const { framesAfterwards, differences } = await tab.evaluate("window.turning");
      assert.ok(framesAfterwards > 0, "Nach dem Zurückziehen wurde kein Bild aufgezeichnet");
      assert.deepEqual(differences, [], "Nach dem Zurückziehen auf 1280 px steht nicht durchgehend das fertige Bild da");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    }));

  test("Zieht man das Fenster mitten im Ablauf von 1280 auf 700 px, steht am Ende trotzdem das ganze fertige Bild im hohen Ausschnitt da", async () => {
    let finished;
    await onDesktop({ ...NARROW_WINDOW, reducedMotion: true }, async (tab) => {
      finished = await ask(tab, "picture()");
    });
    await onDesktop(LAPTOP, async (tab) => {
      await tab.evaluate(`document.querySelector('${SECTION}').scrollIntoView({ behavior: "instant" })`);
      await tab.until("Die Frage steht da", condition(`${withWords("bubbles", "en")}.question`));
      assert.equal((await ask(tab, withWords("bubbles", "en"))).answer, false, "Der Ablauf ist vor dem Ziehen schon zu Ende");
      await tab.resize(NARROW_WINDOW);
      await showSection(tab);
      await waitForAnswer(tab);
      await assertCrop(tab, { crop: TALL, where: "Auf 700 px gezogen" });
      assert.deepEqual(await ask(tab, `differencesFrom(${JSON.stringify(finished)})`), [], "Nach dem Ziehen bleibt das Bild halb fertig stehen");
    });
  });
}

function lookTests(onDesktop) {
  for (const size of SIZES) {
    const crop = size.width <= WIDEST_WITH_TALL_PICTURE.width ? TALL : WIDE;
    test(`${size.width}×${size.height}: Überschrift, Satz, Frage und Antwort sind auf Englisch und Deutsch vollständig lesbar, der Flügel sitzt an Hermes’ Knöchel`, () =>
      onDesktop(size, async (tab) => {
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          await chooseLanguage(tab, lang);
          await showSection(tab);
          await waitForAnswer(tab, lang);
          await assertCrop(tab, { lang, crop, where });
          await assertWingOnAnkle(tab, where);
          const seen = await ask(tab, "whatIsShown()");
          assertReadable(seen, where);
          assertOnlyLanguage(seen, lang, []);
          assertNothingForbidden(seen, lang);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  for (const size of [LAPTOP, NARROW_WINDOW]) {
    test(`${size.width}×${size.height}: Ein Vorleseprogramm liest vor den Tarifen Überschrift, Satz und eine Bildbeschreibung mit Frage und Antwort, die Sprechblasen nicht noch einmal`, () =>
      onDesktop(size, async (tab) => {
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await showSection(tab);
          await waitForAnswer(tab, lang);
          await assertReadOnce(tab, { lang, section: SECTION });
        }
      }));
  }
}

describe("Startseite /neu/ ab 560 px Breite: Schutz", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-schutz-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onDesktop({ path = HOME, scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...LAPTOP, ...options });
    try {
      assert.equal(await tab.open(path, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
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

  sceneTests(onDesktop);
  cropTests(onDesktop);
  lookTests(onDesktop);
});
