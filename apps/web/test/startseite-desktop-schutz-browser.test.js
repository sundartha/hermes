import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { assertClean, clickByText, FAST_ANIMATIONS, findChrome, headingInWindow, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, DESKTOP_VERSION, holderOf, inPage, inScope, scrollThrough, wrongAboutWingInCorner,
} from "./startseite-im-browser.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assertInOrder, assertReadOnce, SCENE_FUNCTIONS, withWords, WORDS } from "./schutz-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const ROUNDING_PX = 1;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const NARROW_WINDOW = Object.freeze({ width: 700, height: 900 });
const WIDEST_WITH_TALL_PICTURE = Object.freeze({ width: 1250, height: 1000 });
const NARROWEST_WITH_WIDE_PICTURE = Object.freeze({ width: 1251, height: 1000 });
const PHONE = Object.freeze({ width: 390, height: 664 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const TALL = "hoher Ausschnitt: Frage und Antwort stehen auf verschiedener Höhe";
const WIDE = "breiter Ausschnitt: Antwort rechts neben der Frage";
const SIZES_WITH_WING = [
  { width: 320, height: 568 },
  PHONE,
  { width: 430, height: 932 },
  { width: 1024, height: 768 },
  LAPTOP,
  { width: 1366, height: 650 },
  { width: 1920, height: 1080 },
];
const HALF_WINDOWS = [{ width: 560, height: 800 }, NARROW_WINDOW, { width: 768, height: 1024 }, { width: 900, height: 1043 }];

const SAFARI_BEFORE_17_4 = `window.checkVisibilityForTest = Element.prototype.checkVisibility;
delete Element.prototype.checkVisibility;`;
const LET_TEST_LOOK = "Element.prototype.checkVisibility ??= window.checkVisibilityForTest";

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
  if (answered.top >= asked.bottom || answered.bottom <= asked.top) return TALL;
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

const CROPS = `const TALL = ${JSON.stringify(TALL)}; const WIDE = ${JSON.stringify(WIDE)};`;
function isWingOutOfWindow() {
  const fixed = inScope('img[src*="reel-fluegel"]').filter((picture) => picture.checkVisibility());
  return fixed.length === 0 && !flyingWing({ inside: { left: 0, top: 0, right: innerWidth, bottom: innerHeight } });
}

const FUNCTIONS = [CROPS, ...SCENE_FUNCTIONS, headingInWindow, placeOf, cropShown, timesShown, hermesShown, wrongAboutWingInCorner, isWingOutOfWindow];

function condition(call) {
  return inPage(call, { scope: SECTION, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function bringIntoView(tab) {
  await tab.evaluate(`document.querySelector('${SECTION}').scrollIntoView({ behavior: "instant", block: "start" })`);
}

async function showSection(tab) {
  await bringIntoView(tab);
  await tab.settle();
}

async function waitForAnswer(tab, lang = "en") {
  await tab.until("Frage und Antwort stehen da", condition(`${withWords("bubbles", lang)}.complete`));
  await tab.settle();
}

function assertNoScriptErrors(tab) {
  assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
}

async function assertSectionExists(tab) {
  assert.ok(await tab.evaluate(`Boolean(document.querySelector('${SECTION}')?.checkVisibility())`), `Die Startseite ${HOME} hat keinen sichtbaren Abschnitt „${WORDS.en.heading}“ (Sprungziel schutz)`);
}

async function assertCrop(tab, { lang = "en", crop, where }) {
  assert.equal(await ask(tab, withWords("cropShown", lang)), crop, `${where}: falscher Bildausschnitt`);
  const lines = [...WORDS[lang].question, ...WORDS[lang].answer];
  assert.deepEqual(await ask(tab, withWords("timesShown", lang)), lines.map((line) => `1× ${line}`), `${where}: Nicht jede Zeile von Frage und Antwort steht genau einmal da`);
}

async function assertHermesShown(tab, where) {
  assert.ok(await ask(tab, "hermesShown()"), `${where}: Hermes ist nicht ganz zu sehen`);
}

async function untilWingInCorner(tab, where) {
  await tab.until(`${where}: Der Flügel sitzt frei oben rechts`, condition("wrongAboutWingInCorner().length === 0"));
}

async function untilWingIsGone(tab, where) {
  await tab.until(`${where}: Der Flügel ist aus dem Fenster geflogen`, condition("isWingOutOfWindow()"));
}

function sceneTests(onDesktop) {
  test("Auf einem iPhone mit Safari vor 17.4 bricht kein Skript ab, und Frage, Hand und Antwort kommen auch dort nacheinander", () =>
    onDesktop({ ...PHONE, touch: true, beforeScripts: [SAFARI_BEFORE_17_4] }, async (tab) => {
      await ask(tab, withWords("watchScene", "en"));
      await showSection(tab);
      await waitForAnswer(tab);
      const { frames } = await tab.evaluate("window.scene");
      assertInOrder(frames);
    }));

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
    onDesktop({ ...PHONE_SIDEWAYS, ...FAST_ANIMATIONS }, async (tab) => {
      await scrollThrough(tab, "schutz");
      await waitForAnswer(tab);
    }));

  test("Ein Link auf /#schutz landet bei der Überschrift, und Frage und Antwort erscheinen auch dann", () =>
    onDesktop({ path: `${HOME}#schutz`, ...FAST_ANIMATIONS }, async (tab) => {
      const seen = condition(`headingInWindow(${JSON.stringify(WORDS.en.heading)})`);
      await tab.until(`Die Überschrift „${WORDS.en.heading}“ steht im Fenster`, seen);
      await waitForAnswer(tab);
      assert.ok(await tab.evaluate(seen), "Die Seite ist vom Schutz wieder weggesprungen");
    }));
}

function cropTests(onDesktop) {
  test("Im hohen Fenster zeigt das Bild den hohen Ausschnitt, im breiten den breiten, auch wenn man das Fenster nur zieht, und der Ablauf beginnt dabei nicht von vorn", () =>
    onDesktop(LAPTOP, async (tab) => {
      await showSection(tab);
      await waitForAnswer(tab);
      await assertCrop(tab, { crop: WIDE, where: "1280 px" });
      await ask(tab, "watchTurning()");
      for (const [size, crop, untilWing] of [[WIDEST_WITH_TALL_PICTURE, TALL, untilWingInCorner], [NARROWEST_WITH_WIDE_PICTURE, WIDE, untilWingInCorner], [NARROW_WINDOW, TALL, untilWingIsGone], [LAPTOP, WIDE, untilWingInCorner]]) {
        await tab.resize(size);
        const where = `Auf ${size.width} px gezogen`;
        await assertCrop(tab, { crop, where });
        await bringIntoView(tab);
        await assertHermesShown(tab, where);
        await untilWing(tab, where);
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
      await bringIntoView(tab);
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

function lookTests(onShared) {
  const looks = [
    ...SIZES_WITH_WING.map((size) => ({ size, wing: "der Flügel sitzt frei oben rechts", untilWing: untilWingInCorner })),
    ...HALF_WINDOWS.map((size) => ({ size, wing: "im halben Fenster ist kein Flügel zu sehen", untilWing: untilWingIsGone })),
  ];
  for (const { size, wing, untilWing } of looks) {
    const crop = size.width <= size.height ? TALL : WIDE;
    onShared(`${size.width}×${size.height}: Überschrift, Satz, Frage und Antwort sind auf Englisch und Deutsch vollständig lesbar, ${wing}`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        const where = `${size.width}×${size.height}, ${lang}`;
        await chooseLanguage(tab, lang);
        await showSection(tab);
        await waitForAnswer(tab, lang);
        await assertCrop(tab, { lang, crop, where });
        await assertHermesShown(tab, where);
        await untilWing(tab, where);
        const seen = await ask(tab, "whatIsShown()");
        assertReadable(seen, where);
        assertOnlyLanguage(seen, lang, []);
        assertNothingForbidden(seen, lang);
      }
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    });
  }

  for (const size of [LAPTOP, NARROW_WINDOW]) {
    onShared(`${size.width}×${size.height}: Ein Vorleseprogramm liest vor den Tarifen Überschrift, Satz und eine Bildbeschreibung mit Frage und Antwort, die Sprechblasen nicht noch einmal`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        await showSection(tab);
        await waitForAnswer(tab, lang);
        await assertReadOnce(tab, { lang, section: SECTION });
      }
    });
  }
}

describe("Startseite: Schutz", { skip: SKIP }, () => {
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

  async function openHome({ path = HOME, scripts = true, ...options }) {
    const tab = await browser.openTab({ ...LAPTOP, ...options });
    assert.equal(await tab.open(path, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
    await tab.evaluate(LET_TEST_LOOK);
    if (scripts) {
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await tab.settle();
    }
    await assertSectionExists(tab);
    return tab;
  }

  async function onDesktop(options, check) {
    const tab = await openHome(options);
    try {
      await check(tab);
      assertNoScriptErrors(tab);
    } finally {
      await tab.close();
    }
  }

  sceneTests(onDesktop);
  cropTests(onDesktop);
  const { onShared, describePages } = sharedPages((size) => openHome({ ...size, ...FAST_ANIMATIONS }));
  lookTests(onShared);
  describePages({ "Kein Skript bricht ab": assertNoScriptErrors });
});
