import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { assertCalmGaps, CALM_GAP_PX, linesOnPage, MOST_RESTLESS_PERCENT, WIDEST_GAP_PX } from "./blocksatz-im-browser.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, serveSite, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const SIZES = [
  { width: 1800, height: 1000 },
  { width: 1440, height: 815 },
  { width: 900, height: 815 },
  { width: 820, height: 1180 },
  { width: 402, height: 714 },
  { width: 375, height: 553 },
];
const PATHS = ["/kuendigen", "/widerruf", "/widerruf/rueckgaengig", "/support", UNKNOWN_ADDRESS];
const LANGUAGES = [
  { lang: "de", browserLanguage: "de-DE" },
  { lang: "en", browserLanguage: "en-US" },
];
const PAGES = [
  ...LANGUAGES.flatMap((language) => PATHS.map((path) => ({ ...language, path, scripts: true, name: `${path}, Browser spricht „${language.lang}“` }))),
  { lang: "en", browserLanguage: "en-US", path: "/widerruf/rueckgaengig", scripts: false, name: "/widerruf/rueckgaengig ohne JavaScript" },
];

const PARAGRAPHS = ".lesespalte :is(p, .step__text):not(.doc-actions)";
const INTRO_FONT_PX = `parseFloat(getComputedStyle([...document.querySelectorAll(".lesespalte .doc-lead")].find((intro) => intro.checkVisibility())).fontSize)`;
const LARGEST_INTRO_PX = 22;
const ROUNDING_PX = 1;

describe("Fließtext auf Kündigen, Widerruf, Widerruf rückgängig, Hilfe und 404", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;
  const measured = [];

  async function measure({ name, path, browserLanguage, scripts }) {
    const tab = await browser.openTab({ ...SIZES[0], browserLanguage });
    try {
      assert.equal(await tab.open(path, { scripts }), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
      for (const size of SIZES) {
        await tab.resize(size);
        const where = `${name}, ${size.width} × ${size.height}`;
        const lines = await linesOnPage(tab, PARAGRAPHS);
        assert.ok(lines.length > 0, `${where}: keine Textzeile gefunden, der Test misst nichts`);
        measured.push({ name, size, introFontPx: await tab.evaluate(INTRO_FONT_PX), lines: lines.map((line) => ({ ...line, where })) });
      }
    } finally {
      await tab.close();
    }
  }

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
    for (const page of PAGES) await measure(page);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  // Auf der 404-Seite steht jeder Satz als eigener Absatz auf einer Zeile, dort gibt es keine zweite Zeile zu messen.
  for (const { name } of PAGES.filter(({ path }) => path !== UNKNOWN_ADDRESS)) {
    test(`${name}: Einleitung und Absätze stehen in jeder Fenstergröße im Blocksatz, jede Zeile außer der letzten reicht bis an die rechte Kante`, () => {
      const fullLines = measured.filter((page) => page.name === name).flatMap(({ lines }) => lines).filter(({ isLast }) => !isLast);
      assert.ok(fullLines.length > 0, `${name}: kein mehrzeiliger Absatz gefunden, der Test misst nichts`);
      const ragged = fullLines
        .filter(({ missingAtRightEdge }) => Math.abs(missingAtRightEdge) > ROUNDING_PX)
        .map(({ where, text, missingAtRightEdge }) => `${where}: ${missingAtRightEdge.toFixed(1)} px vor der rechten Kante endet „${text}“`);
      assert.deepEqual(ragged, [], `${ragged.length} von ${fullLines.length} Zeilen stehen nicht im Blocksatz:\n${ragged.join("\n")}`);
    });
  }

  for (const { lang } of LANGUAGES) {
    test(`Browser spricht „${lang}“: Keine Wortlücke ist über ${WIDEST_GAP_PX} px, höchstens ${MOST_RESTLESS_PERCENT} von 100 Zeilen haben eine über ${CALM_GAP_PX} px`, () => {
      const names = PAGES.filter((page) => page.lang === lang).map(({ name }) => name);
      assertCalmGaps(measured.filter(({ name }) => names.includes(name)).flatMap(({ lines }) => lines));
    });
  }

  for (const size of SIZES) {
    test(`${size.width} × ${size.height}: Die Einleitung ist auf allen fünf Seiten gleich groß und höchstens ${LARGEST_INTRO_PX} px`, () => {
      const intros = measured.filter((page) => page.size === size).map(({ name, introFontPx }) => ({ name, introFontPx }));
      const [first] = intros;
      assert.deepEqual(intros, PAGES.map(({ name }) => ({ name, introFontPx: first.introFontPx })), "Die Einleitung ist nicht auf jeder Seite gleich groß");
      assert.ok(first.introFontPx <= LARGEST_INTRO_PX, `Die Einleitung ist ${first.introFontPx} px groß, erlaubt sind ${LARGEST_INTRO_PX} px`);
    });
  }
});
