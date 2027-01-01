import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { resizablePages } from "./gemeinsame-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SAME_LINE_PX = 1;
const ROUNDING_PX = 0.5;
const HALF = 2;

const SIZES = [
  { width: 1800, height: 1000 },
  { width: 1440, height: 815 },
  { width: 1280, height: 720 },
  { width: 900, height: 815 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 402, height: 714 },
  { width: 375, height: 553 },
  { width: 874, height: 402 },
];

const LEGAL_PAGES = [
  { path: "/impressum", browserLanguage: "de-DE", heading: "Impressum" },
  { path: "/impressum", browserLanguage: "en-US", heading: "Imprint" },
  { path: "/datenschutz", browserLanguage: "de-DE", heading: "Datenschutz" },
  { path: "/datenschutz", browserLanguage: "en-US", heading: "Privacy" },
  { path: "/agb", browserLanguage: "de-DE", heading: "Allgemeine Geschäftsbedingungen" },
  { path: "/agb", browserLanguage: "en-US", heading: "General Terms and Conditions" },
];

const HERMES_DRAWING = "die Zeichnung von Hermes";
const SUBPAGES = [
  {
    path: "/kuendigen",
    motif: "gast-caesar.webp",
    de: { heading: "Verträge kündigen", goldenLine: "So beendest du deinen Hermes-Vertrag" },
    en: { heading: "Cancel contracts", goldenLine: "How to end your Hermes contract" },
  },
  {
    path: "/widerruf",
    motif: "gast-aphrodite.webp",
    de: { heading: "Vertrag widerrufen", goldenLine: "Drei Angaben genügen" },
    en: { heading: "Withdraw from contract", goldenLine: "Three details are all we need" },
  },
  {
    path: "/widerruf/rueckgaengig",
    motif: "gast-socrates.webp",
    de: { heading: "Widerruf rückgängig machen", goldenLine: "Schön, dass du bleiben möchtest" },
    en: { heading: "Undo withdrawal", goldenLine: "Glad you want to stay" },
  },
  {
    path: "/support",
    motif: HERMES_DRAWING,
    de: { heading: "Wie können wir helfen?", goldenLine: "Antworten zu Anrufen, Daten und Vertrag" },
    en: { heading: "How can we help?", goldenLine: "Answers about calls, data and your contract" },
  },
  {
    path: UNKNOWN_ADDRESS,
    motif: "gast-alexander.webp",
    de: { heading: "Seite nicht gefunden.", goldenLine: "So weit kam nicht einmal Alexander" },
    en: { heading: "Page not found.", goldenLine: "Not even Alexander made it this far" },
  },
];
const LANGUAGES = [
  { lang: "de", browserLanguage: "de-DE" },
  { lang: "en", browserLanguage: "en-US" },
];
const DESKTOP = { width: 1440, height: 815 };

const QUESTION_OPEN = "Cookie-Frage offen";
const QUESTION_ANSWERED = "Cookie-Frage beantwortet";
const NECESSARY_ONLY = { "de-DE": "Nur notwendige", "en-US": "Necessary only" };
const COOKIE_QUESTION_SHOWN = `(${isShown})(document.querySelector("[data-consent-root]"))`;

const LOGO_AND_HEADING = `(() => {
  const isShown = ${isShown};
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const heading = [...document.querySelectorAll("main h1")].find(isShown);
  const letters = document.createRange();
  letters.selectNodeContents(heading);
  return { heading: heading.innerText.trim(), logoLeft: logo.getBoundingClientRect().left, headingLeft: letters.getBoundingClientRect().left };
})()`;
const BAND = `[...document.querySelector("main").children].find((part) => part.querySelector("h1"))`;

function linesOf(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const lines = [];
  while (walker.nextNode()) {
    const { data, parentElement } = walker.currentNode;
    if (!isShown(parentElement)) continue;
    const lineHeight = parseFloat(getComputedStyle(parentElement).lineHeight);
    for (const { 0: word, index } of data.matchAll(/\S+/g)) {
      const letters = document.createRange();
      letters.setStart(walker.currentNode, index);
      letters.setEnd(walker.currentNode, index + word.length);
      for (const { left, right, top, bottom } of letters.getClientRects()) {
        const middle = (top + bottom) / HALF;
        const sameLine = lines.find((line) => line.parentElement === parentElement && Math.abs(line.middle - middle) < 1);
        if (sameLine) Object.assign(sameLine, { words: [...sameLine.words, word], right });
        else lines.push({ parentElement, middle, words: [word], left, right, top: middle - lineHeight / HALF, bottom: middle + lineHeight / HALF });
      }
    }
  }
  return lines.map(({ parentElement, words, left, right, top, bottom }) => ({ text: words.join(" "), inHeading: Boolean(parentElement.closest("h1")), words: words.length, left, right, top, bottom }));
}

function pictureIn(element) {
  if (element.localName === "svg") return { name: HERMES_DRAWING };
  const source = element.localName === "img" ? element.currentSrc : /url\("(?!data:)([^"]+)"\)/.exec(getComputedStyle(element).backgroundImage)?.[1];
  return source && { name: source.split("/").at(-1), source };
}

async function isLoaded({ source }) {
  if (!source) return true;
  const image = new Image();
  image.src = source;
  return image.decode().then(() => true, () => false);
}

function lookAtPage(band) {
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const inBand = linesOf(band);
  const belowBand = [...document.querySelector("main").children].filter((part) => part !== band);
  const shown = [...band.querySelectorAll("*")].filter(isShown);
  const pictures = shown.filter(pictureIn).map((element) => ({ ...pictureIn(element), box: element.getBoundingClientRect().toJSON() }));
  return Promise.all(pictures.map(async (picture) => ({ ...picture, loaded: await isLoaded(picture) }))).then((motifs) => ({
    scrolled: scrollY,
    windowHeight: innerHeight,
    logoLeft: logo.getBoundingClientRect().left,
    band: band.getBoundingClientRect().toJSON(),
    heading: inBand.filter(({ inHeading }) => inHeading),
    goldenLine: inBand.filter(({ inHeading }) => !inHeading),
    content: belowBand.flatMap(linesOf),
    motifs,
  }));
}

function firstField() {
  const field = [...document.querySelectorAll("main input")].find(isShown);
  const [label] = field.labels;
  const { top } = label.getBoundingClientRect();
  const { bottom } = field.getBoundingClientRect();
  return { name: label.innerText.trim(), top, bottom, windowHeight: innerHeight };
}

const inPage = (call) => `(() => {
  const HALF = ${HALF};
  const HERMES_DRAWING = ${JSON.stringify(HERMES_DRAWING)};
  ${[isShown, linesOf, pictureIn, isLoaded, lookAtPage, firstField].map(String).join("\n")}
  return ${call};
})()`;
const PAGE_LOOK = inPage(`lookAtPage(${BAND})`);
const FIRST_FIELD_PLACE = inPage("firstField()");

const textOf = (lines) => lines.map(({ text }) => text).join(" ");
const sidesOf = ({ left, top, right, bottom }) => `links ${left}, oben ${top}, rechts ${right}, unten ${bottom}`;
const isInside = (inner, outer) => inner.left >= outer.left - ROUNDING_PX && inner.right <= outer.right + ROUNDING_PX && inner.top >= outer.top - ROUNDING_PX && inner.bottom <= outer.bottom + ROUNDING_PX;
const isCovering = (one, other) => one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;

async function answerCookieQuestion(tab, browserLanguage) {
  const label = NECESSARY_ONLY[browserLanguage];
  assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", label)), `In der Cookie-Frage fehlt der Knopf „${label}“`);
  await tab.until("Die Cookie-Frage ist weg", `!${COOKIE_QUESTION_SHOWN}`);
  await tab.settle();
}

const SIDEWAYS_PX = "document.documentElement.scrollWidth - document.documentElement.clientWidth";

function sizeTests(onResized, { opened, motif, heading, goldenLine }) {
  const { path, browserLanguage } = opened;
  for (const size of SIZES) {
    const where = `Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage},`;

    onResized(`${where} beginnen Logo, Überschrift, goldene Zeile und Inhalt auf derselben Linie`, { ...opened, size }, async (tab) => {
      const seen = await tab.evaluate(PAGE_LOOK);
      assert.equal(textOf(seen.goldenLine), goldenLine, "Goldene Zeile");
      const starts = { Überschrift: seen.heading[0].left, "goldene Zeile": seen.goldenLine[0].left, Inhalt: seen.content[0].left };
      const offLine = Object.entries(starts).filter(([, left]) => Math.abs(left - seen.logoLeft) > SAME_LINE_PX);
      assert.deepEqual(offLine, [], `Das Logo beginnt bei ${seen.logoLeft} px. Mehr als ${SAME_LINE_PX} px daneben beginnen`);
    });

    onResized(`${where} steht das Motiv ${motif} geladen und ganz im Kopf und überdeckt keinen Text`, { ...opened, size }, async (tab) => {
      const seen = await tab.evaluate(PAGE_LOOK);
      assert.deepEqual(seen.motifs.map(({ name, loaded }) => ({ name, loaded })), [{ name: motif, loaded: true }], "Bilder im Kopf");
      const [{ box }] = seen.motifs;
      assert.ok(isInside(box, seen.band), `Das Motiv (${sidesOf(box)}) ragt aus dem Kopf (${sidesOf(seen.band)})`);
      const covered = [...seen.heading, ...seen.goldenLine].filter((line) => isCovering(box, line)).map((line) => `„${line.text}“ (${sidesOf(line)})`);
      assert.deepEqual(covered, [], `Das Motiv (${sidesOf(box)}) überdeckt`);
    });

    onResized(`${where} steht kein Wort der Überschrift allein in der letzten Zeile`, { ...opened, size }, async (tab) => {
      const { heading: lines } = await tab.evaluate(PAGE_LOOK);
      assert.equal(textOf(lines), heading, "Überschrift der Seite");
      assert.ok(lines.length === 1 || lines.at(-1).words > 1, `Die Überschrift bricht so um: ${lines.map(({ text }) => text).join(" / ")}`);
    });

    onResized(`${where} lässt sich die Seite nicht seitlich rollen`, { ...opened, size }, async (tab) => {
      assert.equal(await tab.evaluate(SIDEWAYS_PX), 0, "So viele px lässt sich die Seite seitlich schieben");
    });

    for (const situation of [QUESTION_OPEN, QUESTION_ANSWERED]) {
      onResized(`${where} ${situation}, ist die erste Textzeile des Inhalts ohne Rollen ganz zu sehen`, { ...opened, situation, size }, async (tab) => {
        const { scrolled, windowHeight, content: [first] } = await tab.evaluate(PAGE_LOOK);
        assert.equal(scrolled, 0, "So weit ist die Seite gerollt");
        assert.ok(first.top >= 0 && first.bottom <= windowHeight, `„${first.text}“ steht von ${first.top} bis ${first.bottom} px, das Fenster ist ${windowHeight} px hoch`);
      });
    }
  }
}

describe("Seitenkopf: Logo, Überschrift und Inhalt stehen auf einer Linie, das Motiv im Kopf", { skip: SKIP }, () => {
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

  const { onResized, describePages } = resizablePages(async ({ path, size, browserLanguage, situation }) => {
    const tab = await browser.openTab({ ...size, browserLanguage, reducedMotion: true });
    assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
    assert.equal(await tab.evaluate(COOKIE_QUESTION_SHOWN), true, "Die Cookie-Frage ist beim ersten Besuch nicht zu sehen");
    if (situation === QUESTION_ANSWERED) await answerCookieQuestion(tab, browserLanguage);
    return tab;
  });

  for (const { path, browserLanguage, heading } of LEGAL_PAGES) {
    for (const size of SIZES) {
      const where = `Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage},`;

      onResized(`${where} beginnt die Überschrift „${heading}“ auf derselben Linie wie das Logo`, { path, browserLanguage, size }, async (tab) => {
        const seen = await tab.evaluate(LOGO_AND_HEADING);
        assert.equal(seen.heading, heading, "Überschrift der Seite");
        const apart = Math.abs(seen.headingLeft - seen.logoLeft);
        assert.ok(apart <= SAME_LINE_PX, `Das Logo beginnt bei ${seen.logoLeft} px, die Überschrift bei ${seen.headingLeft} px. Erlaubt ist höchstens ${SAME_LINE_PX} px Unterschied`);
      });

      onResized(`${where} lässt sich die Seite nicht seitlich rollen`, { path, browserLanguage, size }, async (tab) => {
        assert.equal(await tab.evaluate(SIDEWAYS_PX), 0, "So viele px lässt sich die Seite seitlich schieben");
      });
    }
  }

  for (const { path, motif, ...wording } of SUBPAGES) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      const { heading, goldenLine } = wording[lang];
      const opened = { path, browserLanguage, situation: QUESTION_ANSWERED };

      onResized(`Auf ${path}, Browser spricht ${browserLanguage}, steht unter der Überschrift „${heading}“ die Zeile „${goldenLine}“`, { ...opened, size: DESKTOP }, async (tab) => {
        const seen = await tab.evaluate(PAGE_LOOK);
        assert.deepEqual({ heading: textOf(seen.heading), below: textOf(seen.goldenLine) }, { heading, below: goldenLine });
        assert.ok(seen.goldenLine[0].top >= seen.heading.at(-1).bottom - SAME_LINE_PX, `Die Zeile beginnt bei ${seen.goldenLine[0].top} px, die Überschrift endet erst bei ${seen.heading.at(-1).bottom} px`);
      });

      onResized(`Auf ${path}, Browser spricht ${browserLanguage}, liest ein Bildschirmleser vom Kopf nur Überschrift und goldene Zeile, kein Bild`, { ...opened, size: DESKTOP }, async (tab) => {
        const spoken = await tab.readAloud(BAND);
        assert.deepEqual(spoken.filter(({ role }) => role === "StaticText").map(({ name }) => name), [heading, goldenLine], "Vorgelesener Text");
        assert.deepEqual(spoken.filter(({ role }) => /image|img|svg|graphic/i.test(role)), [], "Vorgelesene Bilder");
      });

      sizeTests(onResized, { opened, motif, heading, goldenLine });
    }

    test(`Schaltet jemand ${path} von DE auf EN und zurück, wechselt die goldene Zeile mit`, async () => {
      const tab = await browser.openTab({ ...DESKTOP, browserLanguage: "de-DE", reducedMotion: true });
      const goldenLineAfter = async (button) => {
        assert.ok(await tab.evaluate(clickByText("footer button", button)), `Im Fuß fehlt der Knopf „${button}“`);
        await tab.settle();
        return textOf((await tab.evaluate(PAGE_LOOK)).goldenLine);
      };
      try {
        assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
        assert.equal(await goldenLineAfter("EN"), wording.en.goldenLine, "Nach dem Klick auf EN");
        assert.equal(await goldenLineAfter("DE"), wording.de.goldenLine, "Nach dem Klick auf DE");
      } finally {
        await tab.close();
      }
    });
  }

  for (const { browserLanguage } of LANGUAGES) {
    for (const size of SIZES) {
      onResized(`Auf /widerruf bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}, ist das erste Feld samt Beschriftung ohne Rollen ganz zu sehen, sobald die Cookie-Frage beantwortet ist`, { path: "/widerruf", browserLanguage, situation: QUESTION_ANSWERED, size }, async (tab) => {
        const { name, top, bottom, windowHeight } = await tab.evaluate(FIRST_FIELD_PLACE);
        assert.equal(name, "Name", "Beschriftung des ersten Felds");
        assert.ok(top >= 0 && bottom <= windowHeight, `Das Feld samt Beschriftung steht von ${top} bis ${bottom} px, das Fenster ist ${windowHeight} px hoch`);
      });
    }
  }

  describePages();
});
