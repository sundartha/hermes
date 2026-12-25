import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import {
  HALF, assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, foreignPoints, holderOf, inPage, isInWindow, notSeen,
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

const SECTION = "#loslegen";
const NAMES_IN_DRAWING = ["Hermes", "place_call"];
const WORDS = Object.freeze({
  en: {
    heading: "How your assistant picks up the phone.",
    task: ["Table for four, Friday, 8 pm."],
    promise: ["“Friday at eight?", "Noted.”"],
    summary: ["Booked: Friday, 8 pm,", "table for four.", "The tavern can’t wait."],
    captions: ["You say", "what you need.", "hands over the task.", "Hermes makes the call.", "The tavern picks up."],
    described: ["Table for four, Friday, 8 pm", "Hermes", "tavern", "summary"],
    neighbours: ["Two plans. Cancel any month.", "Five questions, five answers."],
  },
  de: {
    heading: "Wie dein Assistent zum Hörer greift.",
    task: ["Tisch für vier, Freitag, 20 Uhr."],
    promise: ["„Freitag um acht?", "Ist notiert.“"],
    summary: ["Reserviert: Freitag, 20 Uhr,", "Tisch für vier.", "Die Taverne freut sich."],
    captions: ["Du sagst,", "was ansteht.", "gibt den Auftrag.", "Hermes ruft an.", "Die Taverne hebt ab."],
    described: ["Tisch für vier, Freitag, 20 Uhr", "Hermes", "Taverne", "Zusammenfassung"],
    neighbours: ["Zwei Tarife. Jeden Monat kündbar.", "Fünf Fragen, fünf Antworten."],
  },
});

const SLIP_STATIONS = Object.freeze({ chat: { left: 71, top: 250 }, hermes: { left: 32, top: 607 }, tavern: { left: 300, top: 665 } });
const SLIP_TRIPS = Object.freeze([
  { from: "chat", to: "hermes", route: "M71 250C62 300 46 340 34 380C10 440 2 540 32 607" },
  { from: "tavern", to: "chat", route: "M300 665C262 640 222 615 196 618C170 604 138 578 110 557C88 575 56 595 32 607C2 540 10 440 34 380C46 340 62 300 71 250" },
]);
const SLIP_MAY_SWAY_UNITS = 8;

function linesOf(lang) {
  const { task, promise, summary, captions } = WORDS[lang];
  return [...task, ...promise, ...summary, ...captions];
}

function story({ task, promise, summary }) {
  const anyShown = (lines) => lines.some((line) => isShown(holderOf(line)));
  return { task: anyShown(task), promise: anyShown(promise), summary: anyShown(summary) };
}

function allShown(lines) {
  return lines.every((line) => isShown(holderOf(line)));
}

function notDrawn(lines) {
  const drawnWidth = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().width;
  };
  return lines.flatMap((line) => {
    const nodes = document.createTreeWalker(holderOf(line), NodeFilter.SHOW_TEXT);
    const missing = [];
    while (nodes.nextNode()) if (nodes.currentNode.data.trim() && !drawnWidth(nodes.currentNode)) missing.push(`${nodes.currentNode.data} (${line})`);
    return missing;
  });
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

function boxesInDrawing(parts) {
  return parts.map((part) => {
    if (!isShown(part)) return null;
    const { a: scale, e: left, f: top } = part.ownerSVGElement.getScreenCTM();
    const box = part.getBoundingClientRect();
    return { left: (box.left - left) / scale, right: (box.right - left) / scale, top: (box.top - top) / scale, bottom: (box.bottom - top) / scale };
  });
}

function watchSlip() {
  const parts = [...document.querySelector(window.scopeUnderTest).querySelectorAll("svg *")];
  window.slipFrames = [];
  const look = () => {
    window.slipFrames.push(boxesInDrawing(parts));
    requestAnimationFrame(look);
  };
  look();
}

function slipTrips() {
  const SLIP_TRAVELS_AT_LEAST_UNITS = 36;
  const frames = window.slipFrames;
  const middle = (low, high) => (low + high) / HALF;
  const travels = Array.from(frames[0].keys(), (index) => {
    const places = frames.map((boxes) => boxes[index]).filter(Boolean).map(({ left, right }) => middle(left, right));
    return Math.max(...places) - Math.min(...places) > SLIP_TRAVELS_AT_LEAST_UNITS;
  });
  const trips = [[]];
  for (const boxes of frames) {
    const slip = boxes.filter((box, index) => box && travels[index]);
    if (slip.length) {
      const edge = (side, pick) => pick(...slip.map((box) => box[side]));
      trips.at(-1).push({ left: middle(edge("left", Math.min), edge("right", Math.max)), top: middle(edge("top", Math.min), edge("bottom", Math.max)) });
    } else if (trips.at(-1).length) trips.push([]);
  }
  return trips.filter((places) => places.length);
}

function farthestFromRoute(places, route) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", route);
  const points = [];
  for (let along = 0; along <= path.getTotalLength(); along += 1) points.push(path.getPointAtLength(along));
  return Math.max(...places.map(({ left, top }) => Math.min(...points.map((point) => Math.hypot(point.x - left, point.y - top)))));
}

const FUNCTIONS = [...TURNING_FUNCTIONS, boxesInDrawing, watchSlip, slipTrips, farthestFromRoute, holderOf, isInWindow, notSeen, placesInDrawing, story, allShown, notDrawn, watchStory, foreignPoints, headingInWindow];

function condition(call) {
  return inPage(call, { scope: SECTION, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(condition(call));
}

async function assertSectionExists(tab) {
  assert.ok(await tab.evaluate(`Boolean(document.querySelector("${SECTION}")?.checkVisibility())`), `Auf dem Handy hat ${HOME} keinen sichtbaren Abschnitt mit dem Sprungziel ${SECTION}`);
  const missing = await ask(tab, `${JSON.stringify(linesOf("en"))}.filter((text) => !holderOf(text))`);
  assert.deepEqual(missing, [], `Im Abschnitt „${WORDS.en.heading}“ fehlen diese Zeilen`);
}

async function waitForFinishedPicture(tab, lang = "en") {
  await tab.until("Auftrag, Zusage der Taverne und Zusammenfassung stehen da", condition(`allShown(${JSON.stringify(linesOf(lang))})`));
  await tab.settle();
}

function nearestStation(place) {
  const distance = ({ left, top }) => Math.hypot(left - place.left, top - place.top);
  return Object.keys(SLIP_STATIONS).sort((one, other) => distance(SLIP_STATIONS[one]) - distance(SLIP_STATIONS[other]))[0];
}

function slipTest(onPhone) {
  test("Der Zettel wandert an der Schnur entlang vom Chat zu Hermes und von der Taverne über Hermes zurück in den Chat, statt daneben her", () =>
    onPhone({}, async (tab) => {
      await ask(tab, "watchSlip()");
      await scrollToSection(tab, "loslegen");
      await waitForFinishedPicture(tab);
      const trips = await ask(tab, "slipTrips()");
      const ends = trips.map((places) => ({ from: nearestStation(places[0]), to: nearestStation(places.at(-1)) }));
      assert.deepEqual(ends, SLIP_TRIPS.map(({ from, to }) => ({ from, to })), "Der Zettel wandert nicht erst vom Chat zu Hermes und dann von der Taverne zum Chat");
      for (const [index, { from, to, route }] of SLIP_TRIPS.entries()) {
        const farthest = await ask(tab, `farthestFromRoute(slipTrips()[${index}], ${JSON.stringify(route)})`);
        assert.ok(farthest <= SLIP_MAY_SWAY_UNITS, `Von „${from}“ nach „${to}“ ist die Mitte des Zettels bis zu ${Math.round(farthest)} von 360 Bildeinheiten neben seinem Weg, erlaubt sind ${SLIP_MAY_SWAY_UNITS}`);
      }
    }));
}

function turningTests(onPhone) {
  test("Wer das Handy nach dem Ablauf quer und wieder hochkant dreht, sieht sofort das fertige Bild, und nichts läuft noch einmal", () =>
    onPhone({}, async (tab) => {
      await scrollToSection(tab, "loslegen");
      await waitForFinishedPicture(tab);
      await assertStaysFinishedWhenTurned(tab, (call) => ask(tab, call), PHONE);
    }));

  test("Wer das Handy mitten im Ablauf quer und wieder hochkant dreht, sieht am Ende trotzdem das ganze fertige Bild", async () => {
    let finished;
    await onPhone({ reducedMotion: true }, async (tab) => {
      finished = await ask(tab, "picture()");
    });
    await onPhone({}, async (tab) => {
      await tab.evaluate(`document.querySelector("${SECTION}").scrollIntoView({ behavior: "instant" })`);
      await tab.until("Die Taverne sagt zu", condition(`story(${JSON.stringify(WORDS.en)}).promise`));
      assert.equal((await ask(tab, `story(${JSON.stringify(WORDS.en)})`)).summary, false, "Der Ablauf ist vor dem Drehen schon zu Ende");
      await turnPhoneAndBack(tab, PHONE);
      await scrollToSection(tab, "loslegen");
      await waitForFinishedPicture(tab);
      assert.deepEqual(await ask(tab, `differencesFrom(${JSON.stringify(finished)})`), [], "Nach dem Drehen bleibt das Bild halb fertig stehen");
    });
  });
}

function storyTests(onPhone) {
  test("Kommt der Abschnitt erstmals ins Bild, steht da der Auftrag, danach sagt die Taverne zu, zuletzt kommt die Zusammenfassung, und beim Zurückscrollen läuft das nicht noch einmal", () =>
    onPhone({}, async (tab) => {
      const words = JSON.stringify(WORDS.en);
      const { promise, summary } = await ask(tab, `story(${words})`);
      assert.deepEqual({ promise, summary }, { promise: false, summary: false }, "Bevor man den Abschnitt sieht, sind Zusage (promise) oder Zusammenfassung (summary) schon da");
      await ask(tab, `watchStory(${words})`);
      await scrollToSection(tab, "loslegen");
      await waitForFinishedPicture(tab);
      const { frames } = await tab.evaluate("window.story");
      const withTask = frames.filter(({ task }) => task);
      assert.deepEqual(withTask, [
        { task: true, promise: false, summary: false },
        { task: true, promise: true, summary: false },
        { task: true, promise: true, summary: true },
      ], "Auftrag (task), Zusage (promise) und Zusammenfassung (summary) kommen nicht nacheinander");
      await scrollToSection(tab, "fragen");
      await scrollToSection(tab, "loslegen");
      assert.deepEqual((await tab.evaluate("window.story")).frames, frames, "Beim zweiten Mal läuft der Ablauf noch einmal");
    }));

  for (const [visitor, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false } })) {
    test(`${visitor} ist das fertige Bild sofort da, und nichts bewegt sich`, () =>
      onPhone(options, async (tab) => {
        await ask(tab, `watchStory(${JSON.stringify(WORDS.en)})`);
        await scrollToSection(tab, "loslegen");
        const { frames, farthestPx } = await tab.evaluate("window.story");
        assert.deepEqual(frames, [{ task: true, promise: true, summary: true }], "Auftrag (task), Zusage (promise) und Zusammenfassung (summary) stehen nicht von Anfang an da");
        assert.deepEqual(await ask(tab, `notDrawn(${JSON.stringify(linesOf("en"))})`), [], "Diese Wörter stehen im Bild, sind aber nicht gezeichnet");
        assert.ok(farthestPx <= ROUNDING_PX, `Im Bild bewegt sich etwas um ${Math.round(farthestPx)} px`);
        if (options.reducedMotion) assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
      }));
  }

  for (const [visitor, size] of Object.entries({ "In einem sehr niedrigen Fenster": LOW_WINDOW, "Wird das Fenster erst nach dem Laden sehr niedrig,": PHONE })) {
    test(`${visitor} erscheint beim Durchscrollen das fertige Bild, auch wenn es nie ganz hineinpasst`, () =>
      onPhone(size, async (tab) => {
        await tab.resize(LOW_WINDOW);
        await scrollThrough(tab, "loslegen");
        await waitForFinishedPicture(tab);
      }));
  }

  test("Ein Link auf /neu/#loslegen landet bei der Überschrift, und das Bild wird auch dann fertig", () =>
    onPhone({ path: `${HOME}${SECTION}` }, async (tab) => {
      const seen = condition(`headingInWindow(${JSON.stringify(WORDS.en.heading)})`);
      await tab.until(`Die Überschrift „${WORDS.en.heading}“ steht im Fenster`, seen);
      await waitForFinishedPicture(tab);
      assert.ok(await tab.evaluate(seen), "Die Seite ist vom Abschnitt wieder weggesprungen");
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
  for (const size of [...FULL_SCREEN_SIZES, NARROW_PHONE]) {
    const fills = size !== NARROW_PHONE;
    test(`${size.width}×${size.height}: Überschrift und alle Zeilen des Bildes sind zugleich zu sehen${fills ? ", der Abschnitt füllt das Fenster von Rand zu Rand" : ""}, in beiden Sprachen`, () =>
      onPhone(size, async (tab) => {
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          await chooseLanguage(tab, lang);
          await assertAllSeenAtOnce(tab, lang, where);
          if (fills) {
            const foreign = await ask(tab, `foreignPoints([document.querySelector("${SECTION}")], innerHeight)`);
            assert.deepEqual(foreign, [], `${where}: Oben oder unten am Fensterrand ist etwas anderes als der Abschnitt zu sehen`);
          }
          assertReadable(await ask(tab, "whatIsShown()"), where);
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  test("„DE“ und „EN“ stellen den Abschnitt samt Bildbeschreibung ohne Neuladen ganz um, jedes Wort im Bild bleibt gezeichnet, und nirgends stehen Gesprächsminuten, Bewertungen oder Sterne", () =>
    onPhone({}, async (tab) => {
      for (const lang of ["de", "en"]) {
        await chooseLanguage(tab, lang);
        await assertAllSeenAtOnce(tab, lang, `Nach „${lang.toUpperCase()}“`);
        const seen = await ask(tab, "whatIsShown()");
        assertOnlyLanguage(seen, lang, NAMES_IN_DRAWING);
        assertNothingForbidden(seen, lang);
      }
    }));

  test("Ein Vorleseprogramm liest zwischen Tarifen und Fragen die Überschrift und genau eine Bildbeschreibung, die Zeilen im Bild nicht noch einmal", () =>
    onPhone({}, async (tab) => {
      for (const lang of ["en", "de"]) {
        const { heading, described, neighbours: [plans, questions] } = WORDS[lang];
        await chooseLanguage(tab, lang);
        await scrollToSection(tab, "loslegen");
        await waitForFinishedPicture(tab, lang);
        const page = await tab.readAloud("document.body");
        const order = [plans, heading, questions];
        const headings = page.filter(({ role, name }) => role === "heading" && order.includes(name)).map(({ name }) => name);
        assert.deepEqual(headings, order, `${lang}: Die Überschrift wird nicht genau einmal zwischen Tarifen und Fragen vorgelesen`);
        const section = await tab.readAloud(`document.querySelector("${SECTION}")`);
        const pictures = section.filter(({ role }) => /^(image|img|graphics|figure)/i.test(role)).map(({ name }) => name);
        assert.equal(pictures.length, 1, `${lang}: Vorgelesen wird nicht genau ein Bild: ${pictures.join(" | ")}`);
        assert.deepEqual(described.filter((words) => !pictures[0].includes(words)), [], `${lang}: Das sagt die Bildbeschreibung nicht: ${pictures[0]}`);
        const besides = section.filter(({ role, name }) => role === "StaticText" && !heading.includes(name.trim())).map(({ name }) => name);
        assert.deepEqual(besides, [], `${lang}: Zeilen aus dem Bild werden zusätzlich zur Bildbeschreibung vorgelesen`);
      }
    }));
}

describe("Startseite /neu/ auf dem Handy: Wie dein Assistent zum Hörer greift", { skip: SKIP }, () => {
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

  async function onPhone({ path = HOME, scripts = true, ...options }, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, ...options });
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

  storyTests(onPhone);
  slipTest(onPhone);
  turningTests(onPhone);
  lookTests(onPhone);
});
