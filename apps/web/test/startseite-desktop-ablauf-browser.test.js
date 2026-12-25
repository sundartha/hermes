import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { undrawnWords, WORDS } from "./ablauf-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, assistantInHeadline, CALLER_FUNCTIONS, FULLY_SHOWN, opacityOf } from "./startbildschirm-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, DESKTOP_VERSION, HALF, inPage, inScope, scrollThrough, TURNING_FUNCTIONS, wingOnAnkle,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const HTTP_OK = 200;
const ROUNDING_PX = 1;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const TABLET = Object.freeze({ width: 768, height: 1024 });
const WIDEST_WITH_TALL_PICTURE = Object.freeze({ width: 1259, height: 800 });
const NARROWEST_WITH_WIDE_PICTURE = Object.freeze({ width: 1260, height: 800 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const SIZES = [{ width: 560, height: 800 }, TABLET, { width: 1024, height: 768 }, LAPTOP, { width: 1366, height: 650 }, { width: 1920, height: 1080 }];
const TALL = "hoch: Die Taverne antwortet unter dem Auftrag";
const WIDE = "quer: Die Taverne antwortet rechts vom Auftrag";
const pictureAt = ({ width }) => (width <= WIDEST_WITH_TALL_PICTURE.width ? TALL : WIDE);

const SECTION = `${DESKTOP_VERSION} [data-anker="loslegen"]`;
const SAME_IN_BOTH_LANGUAGES = ["Hermes", "place_call", "MCP", `${APP}/mcp`];
const ALL_ASSISTANTS = ["ChatGPT", "Claude", "Gemini", "Muse"];
const STORY = ["task", "tool", "call", "promise", "summary"];
const FINISHED = Object.freeze({ task: true, tool: true, call: false, promise: true, summary: true });

const DESKTOP_WORDS = Object.freeze({
  en: {
    lede: "Hermes is a tool your assistant uses on its own: it hands over the task, Hermes makes the call from a real number, and afterwards the chat shows what came of it.",
    captions: ["You say what you need.", "Your assistant hands over the task.", "Hermes makes the call.", "The tavern picks up."],
    chatHead: "Your assistant",
    sign: "Tavern",
    direction: { [TALL]: "From top to bottom", [WIDE]: "From left to right" },
    closing: "Your assistant is waiting for its number.",
  },
  de: {
    lede: "Hermes ist ein Werkzeug, das dein Assistent selbst bedient: Er gibt den Auftrag, Hermes telefoniert über eine echte Nummer, und danach steht im Chat, was herauskam.",
    captions: ["Du sagst, was ansteht.", "Dein Assistent gibt den Auftrag.", "Hermes ruft an.", "Die Taverne hebt ab."],
    chatHead: "Dein Assistent",
    sign: "Taverne",
    direction: { [TALL]: "Von oben nach unten", [WIDE]: "Von links nach rechts" },
    closing: "Dein Assistent wartet auf seine Nummer.",
  },
});

function sentencesOf(lang) {
  const { task, promise, summary } = WORDS[lang];
  return { task: task.join(" "), tool: "place_call", promise: promise.join(" "), summary: summary.join(" ") };
}

function textInPicture() {
  return inScope("svg text").map((element) => element.textContent).join(" ").replace(/\s+/g, " ");
}

function missingInPicture(sentences) {
  const shown = textInPicture();
  return sentences.filter((sentence) => !shown.includes(sentence));
}

function undrawnInPicture() {
  return inScope("svg text").flatMap(undrawnWords);
}

function pictureShown({ task, promise }) {
  const boxOf = (line) => inScope("svg text").find((element) => element.textContent.includes(line))?.getBoundingClientRect();
  const [asked, answered] = [boxOf(task[0]), boxOf(promise[0])];
  if (!asked || !answered) return "Auftrag oder Zusage fehlt";
  if (answered.top >= asked.bottom) return TALL;
  return answered.left >= asked.right ? WIDE : "weder hoch noch quer";
}

function marcusInTavern(sign) {
  const board = inScope("svg text").find((element) => element.textContent.trim() === sign)?.getBoundingClientRect();
  const marcus = inScope('img[src*="bueste-marcus"]')[0]?.getBoundingClientRect();
  if (!board || !marcus) return false;
  const middle = board.left + board.width / HALF;
  return marcus.left < middle && marcus.right > middle && marcus.top >= board.top && marcus.bottom > board.bottom;
}

function phonePlaces() {
  return [...document.querySelector(window.scopeUnderTest).querySelectorAll(".ab-klingel")].map((bell) => bell.getBoundingClientRect().top - bell.ownerSVGElement.getBoundingClientRect().top);
}

function watchStory(sentences) {
  const RINGING_MOVES_PX = 1;
  const atRest = phonePlaces();
  window.story = [];
  let hasRung = false;
  const look = () => {
    hasRung ||= phonePlaces().some((place, index) => Math.abs(place - atRest[index]) > RINGING_MOVES_PX);
    const shown = textInPicture();
    const now = { call: hasRung };
    for (const [what, sentence] of Object.entries(sentences)) now[what] = shown.includes(sentence);
    const last = window.story.at(-1);
    if (!last || Object.keys(now).some((what) => now[what] !== last[what])) window.story.push(now);
    requestAnimationFrame(look);
  };
  look();
}

function assistantInChat(headText) {
  const section = document.querySelector(SECTION);
  const heads = inScope("text, span").filter((element) => section.contains(element) && element.textContent.trim() === headText).map((element) => element.getBoundingClientRect());
  const isBesideHead = (logo) => heads.some((head) => {
    const middle = logo.top + logo.height / HALF;
    return logo.right <= head.left + ROUNDING_PX && head.left - logo.right < head.width && middle > head.top && middle < head.bottom;
  });
  const isSeen = (logo) => logo.naturalWidth > 0 && opacityOf(logo) >= FULLY_SHOWN && isBesideHead(logo.getBoundingClientRect());
  const logos = [...section.querySelectorAll('img[src*="logo-"]')].filter(isSeen);
  const files = Object.keys(ASSISTANT_OF_LOGO).filter((file) => logos.some((logo) => logo.src.includes(`logo-${file}`)));
  return files.map((file) => ASSISTANT_OF_LOGO[file]).join(" und ");
}

function watchAgreement(headText) {
  window.agreed = [];
  const look = () => {
    const calling = assistantInHeadline();
    if (calling && calling === assistantInChat(headText) && calling !== window.agreed.at(-1)) window.agreed.push(calling);
    requestAnimationFrame(look);
  };
  look();
}

const CONSTANTS = `const TALL = ${JSON.stringify(TALL)}; const WIDE = ${JSON.stringify(WIDE)}; const SECTION = ${JSON.stringify(SECTION)};`;
const FUNCTIONS = [
  CONSTANTS, ...CALLER_FUNCTIONS, ...TURNING_FUNCTIONS, undrawnWords, wingOnAnkle, textInPicture, missingInPicture, undrawnInPicture, pictureShown, marcusInTavern,
  phonePlaces, watchStory, assistantInChat, watchAgreement,
];

function condition(call, scope = SECTION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope) {
  return tab.evaluate(condition(call, scope));
}

async function bringIntoView(tab) {
  await tab.evaluate(`document.querySelector('${SECTION}').scrollIntoView({ behavior: "instant", block: "start" })`);
}

function everySentence(lang) {
  return [...Object.values(sentencesOf(lang)), ...DESKTOP_WORDS[lang].captions];
}

async function waitForFinishedPicture(tab, lang = "en") {
  await tab.until("Auftrag, Werkzeug, Zusage, Zusammenfassung und alle Bildunterschriften stehen da", condition(`missingInPicture(${JSON.stringify(everySentence(lang))}).length === 0`));
  await tab.settle();
}

async function assertPicture(tab, { lang = "en", shown, where }) {
  assert.equal(await ask(tab, `pictureShown(${JSON.stringify(WORDS[lang])})`), shown, `${where}: Das Bild steht falsch`);
}

async function assertPicturesInPlace(tab, { lang, where }) {
  await tab.until(`${where}: Caesar, Marcus und Hermes’ Flügel sind geladen`, condition(`["bueste-caesar", "bueste-marcus", "reel-fluegel"].every((file) => inScope('img[src*="' + file + '"]').some((picture) => picture.naturalWidth > 0))`));
  assert.ok(await ask(tab, "wingOnAnkle()"), `${where}: Der Flügel sitzt nicht an Hermes’ Knöchel`);
  assert.ok(await ask(tab, `marcusInTavern(${JSON.stringify(DESKTOP_WORDS[lang].sign)})`), `${where}: Marcus steht nicht unter dem Schild der Taverne`);
}

function storyTests(onDesktop) {
  for (const size of [LAPTOP, TABLET]) {
    test(`${size.width}×${size.height}: Kommt das Bild erstmals ins Fenster, erscheinen nacheinander Auftrag und Werkzeug, dann klingelt das Telefon, die Taverne sagt zu, zuletzt kommt die Zusammenfassung, und beim Zurückscrollen läuft das nicht noch einmal`, () =>
      onDesktop(size, async (tab) => {
        await ask(tab, `watchStory(${JSON.stringify(sentencesOf("en"))})`);
        const [{ tool, promise, summary }] = await tab.evaluate("window.story");
        assert.deepEqual({ tool, promise, summary }, { tool: false, promise: false, summary: false }, "Bevor man das Bild sieht, sind Werkzeug (tool), Zusage (promise) oder Zusammenfassung (summary) schon da");
        await bringIntoView(tab);
        await waitForFinishedPicture(tab);
        const frames = await tab.evaluate("window.story");
        const begins = STORY.map((what) => frames.findIndex((frame) => frame[what]));
        assert.ok(begins.every((frame, index) => frame >= 0 && (index === 0 || frame > begins[index - 1])), `Der Weg läuft nicht in der Reihenfolge ${STORY.join(", ")} ab: ${JSON.stringify(frames)}`);
        await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
        await tab.settle();
        await bringIntoView(tab);
        await tab.settle();
        assert.deepEqual(await tab.evaluate("window.story"), frames, "Beim zweiten Mal läuft der Ablauf noch einmal");
      }));
  }

  for (const [visitor, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false } })) {
    test(`${visitor} ist das fertige Bild sofort da, im Chat steht Claudes Logo, und nichts klingelt oder bewegt sich`, () =>
      onDesktop(options, async (tab) => {
        await ask(tab, `watchStory(${JSON.stringify(sentencesOf("en"))})`);
        await bringIntoView(tab);
        await waitForFinishedPicture(tab);
        assert.deepEqual(await tab.evaluate("window.story"), [FINISHED], "Auftrag (task), Werkzeug (tool), Zusage (promise) und Zusammenfassung (summary) stehen nicht von Anfang an da, oder das Telefon klingelt (call)");
        await tab.until("Im Chat steht Claudes Logo", condition(`assistantInChat(${JSON.stringify(DESKTOP_WORDS.en.chatHead)}) === "Claude"`));
        if (options.reducedMotion) assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
      }));
  }

  test("Handy im Querformat (844×390): Beim Durchscrollen wird das Bild fertig, auch wenn es nie ganz hineinpasst", () =>
    onDesktop(PHONE_SIDEWAYS, async (tab) => {
      await scrollThrough(tab, "loslegen");
      await waitForFinishedPicture(tab);
    }));
}

function turningTests(onDesktop) {
  test("Unter 1260 px Breite steht das Bild hoch, ab 1260 px quer, auch wenn man das Fenster nur zieht, und der Ablauf beginnt dabei nicht von vorn", () =>
    onDesktop(LAPTOP, async (tab) => {
      await bringIntoView(tab);
      await waitForFinishedPicture(tab);
      await assertPicture(tab, { shown: WIDE, where: "1280 px" });
      await ask(tab, "watchTurning()");
      for (const size of [WIDEST_WITH_TALL_PICTURE, NARROWEST_WITH_WIDE_PICTURE, TABLET, LAPTOP]) {
        await tab.resize(size);
        const where = `Auf ${size.width} px gezogen`;
        assert.deepEqual(await ask(tab, `missingInPicture(${JSON.stringify(everySentence("en"))})`), [], `${where}: Das Bild ist nicht mehr fertig`);
        await assertPicture(tab, { shown: pictureAt(size), where });
      }
      const { framesAfterwards, differences } = await tab.evaluate("window.turning");
      assert.ok(framesAfterwards > 0, "Nach dem Zurückziehen wurde kein Bild aufgezeichnet");
      assert.deepEqual(differences, [], "Nach dem Zurückziehen auf 1280 px steht nicht durchgehend das fertige Bild da");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    }));

  test("Zieht man das Fenster mitten im Ablauf von 1280 auf 768 px, steht am Ende trotzdem das ganze fertige Bild da", async () => {
    let finished;
    await onDesktop({ ...TABLET, reducedMotion: true }, async (tab) => {
      finished = await ask(tab, "picture()");
    });
    await onDesktop(LAPTOP, async (tab) => {
      const { tool, summary } = sentencesOf("en");
      await bringIntoView(tab);
      await tab.until("Der Assistent ruft das Werkzeug auf", condition(`missingInPicture(${JSON.stringify([tool])}).length === 0`));
      assert.deepEqual(await ask(tab, `missingInPicture(${JSON.stringify([summary])})`), [summary], "Der Ablauf ist vor dem Ziehen schon zu Ende");
      await tab.resize(TABLET);
      await bringIntoView(tab);
      await waitForFinishedPicture(tab);
      await assertPicture(tab, { shown: TALL, where: "Auf 768 px gezogen" });
      assert.deepEqual(await ask(tab, `differencesFrom(${JSON.stringify(finished)})`), [], "Nach dem Ziehen bleibt das Bild halb fertig stehen");
    });
  });
}

function callerTests(onDesktop) {
  test("Im Chatfenster steht immer das Logo des Assistenten, der oben gerade anruft, im queren wie im hohen Bild", () =>
    onDesktop(LAPTOP, async (tab) => {
      await bringIntoView(tab);
      await ask(tab, `watchAgreement(${JSON.stringify(DESKTOP_WORDS.en.chatHead)})`, DESKTOP_VERSION);
      for (let count = 1; count <= ALL_ASSISTANTS.length; count += 1) {
        await tab.until(`Überschrift und Chatfenster zeigen zum ${count}. Mal einen neuen, gemeinsamen Assistenten`, `window.agreed.length >= ${count}`);
      }
      const seen = await tab.evaluate("window.agreed");
      assert.deepEqual(seen.slice(0, ALL_ASSISTANTS.length).sort(), ALL_ASSISTANTS, `Nicht jeder Assistent stand zugleich in der Überschrift und im Chat: ${seen.join(", ")}`);
      await tab.resize(TABLET);
      await bringIntoView(tab);
      const before = await tab.evaluate("window.agreed.length");
      await tab.until("Auch im hohen Bild wechselt das Logo mit der Überschrift", `window.agreed.length > ${before} + 1`);
    }));
}

function lookTests(onDesktop) {
  for (const size of [LAPTOP, TABLET]) {
    test(`${size.width}×${size.height}: Nach „DE“ und wieder „EN“ stehen alle Sätze des Bildes in der gewählten Sprache da, auch „Hermes ruft an.“, und jedes Wort ist gezeichnet`, () =>
      onDesktop({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["de", "en"]) {
          await chooseLanguage(tab, lang);
          assert.deepEqual(await ask(tab, `missingInPicture(${JSON.stringify(everySentence(lang))})`), [], `Nach „${lang.toUpperCase()}“ fehlen Sätze im Bild`);
          assert.deepEqual(await ask(tab, "undrawnInPicture()"), [], `Nach „${lang.toUpperCase()}“ stehen Wörter im Bild, sind aber nicht gezeichnet`);
        }
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      }));
  }

  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Überschrift, Satz und jeder Text im Bild sind auf Englisch und Deutsch vollständig lesbar, Marcus, Hermes und sein Flügel stehen richtig`, () =>
      onDesktop({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          await chooseLanguage(tab, lang);
          await bringIntoView(tab);
          await waitForFinishedPicture(tab, lang);
          await assertPicture(tab, { lang, shown: pictureAt(size), where });
          await assertPicturesInPlace(tab, { lang, where });
          const seen = await ask(tab, "whatIsShown()");
          assertReadable(seen, where);
          assertOnlyLanguage(seen, lang, SAME_IN_BOTH_LANGUAGES);
          assertNothingForbidden(seen, lang);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  test("Ein Vorleseprogramm liest zwischen Tarifen und Schluss Überschrift, Satz und genau eine Bildbeschreibung in Leserichtung des Bildes, die Zeilen im Bild nicht noch einmal", () =>
    onDesktop({ reducedMotion: true }, async (tab) => {
      for (const size of [LAPTOP, TABLET]) {
        await tab.resize(size);
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await assertReadOnce(tab, { lang, shown: pictureAt(size), where: `${size.width} px, ${lang}` });
        }
      }
    }));
}

async function assertReadOnce(tab, { lang, shown, where }) {
  const { heading, described, neighbours: [plans] } = WORDS[lang];
  const { lede, direction, closing } = DESKTOP_WORDS[lang];
  const order = [plans, heading, closing];
  const page = await tab.readAloud("document.body");
  const headings = page.filter(({ role, name }) => role === "heading" && order.includes(name)).map(({ name }) => name);
  assert.deepEqual(headings, order, `${where}: Die Überschrift wird nicht genau einmal zwischen Tarifen und Schluss vorgelesen`);
  const section = await tab.readAloud(`document.querySelector(${JSON.stringify(SECTION)})`);
  const lines = section.filter(({ role }) => role === "StaticText").map(({ name }) => name);
  assert.equal(lines.filter((line) => line === lede).length, 1, `${where}: „${lede}“ wird nicht genau einmal vorgelesen`);
  const pictures = section.filter(({ role, name }) => /^(image|img|graphics)/i.test(role) || (role === "figure" && name)).map(({ name }) => name);
  assert.equal(pictures.length, 1, `${where}: Vorgelesen wird nicht genau ein Bild: ${pictures.join(" | ")}`);
  assert.deepEqual([direction[shown], ...described].filter((words) => !pictures[0].includes(words)), [], `${where}: Das sagt die Bildbeschreibung nicht: ${pictures[0]}`);
  const { task, promise, summary } = WORDS[lang];
  const twice = lines.filter((line) => ["place_call", ...task, ...promise, ...summary].some((words) => line.includes(words)));
  assert.deepEqual(twice, [], `${where}: Zeilen aus dem Bild werden zusätzlich zur Bildbeschreibung vorgelesen`);
}

describe("Startseite /neu/ ab 560 px Breite: Wie dein Assistent zum Hörer greift", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-ablauf-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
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
        assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
        await tab.settle();
      }
      assert.ok(await tab.evaluate(`Boolean(document.querySelector('${SECTION}')?.checkVisibility())`), `Ab 560 px Breite hat ${HOME} keinen sichtbaren Abschnitt „${WORDS.en.heading}“ (Sprungziel loslegen)`);
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  storyTests(onDesktop);
  turningTests(onDesktop);
  callerTests(onDesktop);
  lookTests(onDesktop);
});
