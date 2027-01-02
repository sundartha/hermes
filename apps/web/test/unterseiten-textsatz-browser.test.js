import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, isShown, serveSite, shownText, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { assertCalmGaps, GAP_LIMITS, PRINTED_LINES } from "./zeilen-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const LARGEST_INTRO_PX = 22;
const SAME_PLACE_PX = 1;
const HYPHEN_PX = { from: 7, to: 9 };

const SIZES = [
  { width: 1800, height: 1000 },
  { width: 1440, height: 815 },
  { width: 900, height: 815 },
  { width: 820, height: 1180 },
  { width: 402, height: 714 },
  { width: 375, height: 553 },
];

const INTRO_PAGES = {
  "de-DE": [
    { path: "/kuendigen", intro: "Du kannst deinen", others: ["Die Kündigung wirkt", "Mit dem Vertragsende"] },
    { path: "/widerruf", intro: "Hiermit widerrufst du", others: [] },
    { path: "/widerruf/rueckgaengig", intro: "Mit dem Knopf", others: [] },
    { path: "/support", intro: "Hermes wird von Sundartha", others: [] },
    { path: UNKNOWN_ADDRESS, intro: "Diese Seite gibt es nicht", others: ["Vielleicht hilft"] },
  ],
  "en-US": [
    { path: "/kuendigen", intro: "You can cancel", others: ["The cancellation takes effect", "When the contract ends"] },
    { path: "/widerruf", intro: "You hereby withdraw", others: [] },
    { path: "/widerruf/rueckgaengig", intro: "Use the button", others: [] },
    { path: "/support", intro: "Hermes is provided by Sundartha", others: [] },
    { path: UNKNOWN_ADDRESS, intro: "This page does not exist", others: ["Maybe the way back"] },
  ],
};

const NOT_FOUND = [
  { browserLanguage: "de-DE", fromTop: ["Diese Seite gibt es nicht (mehr).", "Vielleicht hilft der Weg zurück zum Start.", "Zur Startseite"] },
  { browserLanguage: "en-US", fromTop: ["This page does not exist (any more).", "Maybe the way back to the start helps.", "To the homepage"] },
];

const CANCEL = [
  { browserLanguage: "de-DE", fromTop: ["Du kannst deinen", "Die Kündigung wirkt", "Mit dem Vertragsende"] },
  { browserLanguage: "en-US", fromTop: ["You can cancel", "The cancellation takes effect", "When the contract ends"] },
];

async function textBlocks(linesOf) {
  await document.fonts.ready;
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const blocks = [...document.querySelectorAll("main p, main a")].filter(isShown).map((element) => {
    const { left, top, bottom } = element.getBoundingClientRect();
    return { text: shownText(element).replaceAll("\u00AD", ""), left, top, bottom, fontSize: parseFloat(getComputedStyle(element).fontSize), lines: linesOf(element) };
  });
  return { logoLeft: logo.getBoundingClientRect().left, blocks };
}

const TEXT_BLOCKS = `(() => { ${[isShown, shownText, PRINTED_LINES].map(String).join("\n")}\n return (${textBlocks})(printedLines); })()`;

function blockStarting(blocks, start, where) {
  const block = blocks.find(({ text }) => text.startsWith(start));
  assert.ok(block, `${where}: Kein eigener Absatz beginnt mit „${start}“. Zu sehen sind:\n${blocks.map(({ text }) => `„${text}“`).join("\n")}`);
  return block;
}

function assertBelowEachOther(blocks, left) {
  const places = blocks.map((block) => `„${block.text}“ links ${block.left}, oben ${block.top}, unten ${block.bottom}`).join("\n");
  assert.ok(blocks.every((block) => Math.abs(block.left - left) <= SAME_PLACE_PX), `Nicht alle beginnen auf der linken Kante des Inhalts bei ${left} px:\n${places}`);
  assert.ok(blocks.slice(1).every((block, index) => block.top >= blocks[index].bottom), `Nicht alle stehen untereinander:\n${places}`);
}

function endsOnRightEdge({ toEdge, endsAtSyllable }) {
  if (endsAtSyllable) return toEdge >= HYPHEN_PX.from && toEdge <= HYPHEN_PX.to;
  return Math.abs(toEdge) <= SAME_PLACE_PX;
}

describe("Textsatz auf Kündigen, Widerruf, Widerruf rückgängig, Hilfe und 404", { skip: SKIP }, () => {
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

  async function inEverySize({ path, browserLanguage, sizes = SIZES }) {
    const tab = await browser.openTab({ ...sizes[0], browserLanguage, reducedMotion: true });
    try {
      assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
      const seen = [];
      for (const size of sizes) {
        await tab.resize(size);
        seen.push({ where: `${path} bei ${size.width} × ${size.height}`, ...(await tab.evaluate(TEXT_BLOCKS)) });
      }
      return seen;
    } finally {
      await tab.close();
    }
  }

  async function paragraphsOf({ path, intro, others }, browserLanguage) {
    const seen = await inEverySize({ path, browserLanguage });
    return seen.flatMap(({ where, blocks }) => [intro, ...others].map((start) => ({ where, ...blockStarting(blocks, start, where) })));
  }

  for (const size of SIZES) {
    for (const { browserLanguage, fromTop } of NOT_FOUND) {
      test(`404 bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}: Zwei Absätze und darunter der Knopf „${fromTop.at(-1)}“ stehen untereinander`, async () => {
        const [{ logoLeft, blocks }] = await inEverySize({ path: UNKNOWN_ADDRESS, browserLanguage, sizes: [size] });
        const parts = fromTop.map((wording) => blocks.find(({ text }) => text === wording));
        assert.deepEqual(parts.map((part) => part?.text), fromTop, `Nicht jeder Satz ist ein eigener Absatz. Zu sehen sind:\n${blocks.map(({ text }) => `„${text}“`).join("\n")}`);
        assertBelowEachOther(parts, logoLeft);
      });
    }

    for (const { browserLanguage, fromTop } of CANCEL) {
      test(`/kuendigen bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}: Links stehen drei Absätze untereinander, der erste in größerer Schrift`, async () => {
        const [{ where, logoLeft, blocks }] = await inEverySize({ path: "/kuendigen", browserLanguage, sizes: [size] });
        const parts = fromTop.map((start) => blockStarting(blocks, start, where));
        assertBelowEachOther(parts, logoLeft);
        const [first, second, third] = parts.map(({ fontSize }) => fontSize);
        assert.ok(first > second && first > third, `Der erste Absatz hat ${first} px, die anderen haben ${second} und ${third} px`);
      });
    }
  }

  for (const [browserLanguage, pages] of Object.entries(INTRO_PAGES)) {
    test(`Browser spricht ${browserLanguage}: Die Einleitung ist auf allen fünf Seiten und in jeder Fenstergröße gleich groß, höchstens ${LARGEST_INTRO_PX} px`, async () => {
      const intros = [];
      for (const page of pages) intros.push(...(await paragraphsOf({ ...page, others: [] }, browserLanguage)));
      const sizes = intros.map(({ where, fontSize }) => `${where}: ${fontSize} px`).join("\n");
      assert.ok(intros.every(({ fontSize }) => fontSize <= LARGEST_INTRO_PX), `Eine Einleitung ist größer als ${LARGEST_INTRO_PX} px:\n${sizes}`);
      assert.ok(intros.every(({ fontSize }) => fontSize === intros[0].fontSize), `Die Einleitungen sind verschieden groß:\n${sizes}`);
    });

    test(`Einleitungen und Absätze darunter auf allen fünf Seiten, Browser spricht ${browserLanguage}: In jeder Fenstergröße endet jede Zeile außer der letzten an der rechten Kante`, async () => {
      const paragraphs = [];
      for (const page of pages) paragraphs.push(...(await paragraphsOf(page, browserLanguage)));
      const fullLines = paragraphs.flatMap(({ where, lines }) => lines.slice(0, -1).map((line) => ({ where, ...line })));
      assert.ok(fullLines.length > 0, "Kein Absatz hat mehr als eine Zeile, der Test misst nichts");
      const ragged = fullLines.filter((line) => !endsOnRightEdge(line)).map(({ where, text, toEdge }) => `${where}: „${text}“ endet ${toEdge.toFixed(1)} px vor der rechten Kante`);
      assert.deepEqual(ragged, [], `Zeilen, die nicht an der rechten Kante enden:\n${ragged.join("\n")}`);
    });

    test(`Einleitungen und Absätze darunter auf allen fünf Seiten, Browser spricht ${browserLanguage}: ${GAP_LIMITS}`, async () => {
      const paragraphs = [];
      for (const page of pages) paragraphs.push(...(await paragraphsOf(page, browserLanguage)));
      assertCalmGaps(paragraphs.flatMap(({ where, lines }) => lines.map((line) => ({ where, ...line }))));
    });
  }
});
