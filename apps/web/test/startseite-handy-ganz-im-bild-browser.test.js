import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONES = [
  { width: 360, height: 640 }, { width: 360, height: 740 }, { width: 360, height: 800 }, { width: 375, height: 667 }, { width: 375, height: 812 },
  { width: 390, height: 664 }, { width: 390, height: 762 }, { width: 390, height: 844 }, { width: 430, height: 932 },
];
const HALF_SCREENS_AND_TABLETS = [{ width: 640, height: 740 }, { width: 720, height: 900 }, { width: 740, height: 860 }, { width: 740, height: 1000 }, { width: 820, height: 1180 }, { width: 960, height: 1000 }];
const HALF_WINDOWS = [{ width: 640, height: 740 }, { width: 720, height: 900 }, { width: 740, height: 990 }];
const COMPUTERS = [{ width: 1024, height: 768 }, { width: 1366, height: 600 }, { width: 1280, height: 720 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }];
const LOW_COMPUTER = Object.freeze({ width: 1366, height: 600 });
const HEADING_WIDTHS = ["11ch", "12ch", "13ch", "14ch", "15ch", "16ch", "17ch", "18ch", "20ch", "22ch", "24ch"];
const SMALLEST_PHONE = Object.freeze({ width: 320, height: 454 });
const PHONES_AND_COMPUTERS = [...PHONES, { width: 430, height: 739 }, { width: 500, height: 860 }, ...COMPUTERS];
const LANGUAGES = ["en-US", "de-DE"];
const ROUNDING_PX = 2;
const NARROWEST_WITH_FOOTER_IN_ROWS = 660;
const NARROWEST_WITH_NOTE_IN_ONE_LINE = 680;
const LARGEST_GAP_IN_WINDOWS = 0.08;
const FILLED_AT_LEAST = 0.85;
const SECTIONS = Object.freeze({ Ablauf: "loslegen", Schutz: "schutz", Tarife: "preise", Fragen: "fragen", Wünsche: "wuensche" });

function planPlaces() {
  document.getElementById("preise").scrollIntoView({ block: "start", behavior: "instant" });
  const placeOf = (element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, right, inWindow: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight };
  };
  const partsOf = (selector) => [...document.querySelectorAll(`#preise ${selector}`)].filter(isShown).map(placeOf);
  return { clocks: partsOf("label"), buttons: partsOf("article a") };
}

function largestGapInPlans() {
  const rows = [...document.querySelectorAll("#preise :is(h2, p, h3, li, a, label)")].filter(isShown).map((element) => element.getBoundingClientRect());
  const gaps = rows.toSorted((one, other) => one.top - other.top).slice(1).map((row) => row.top - Math.max(...rows.filter(({ top }) => top < row.top).map(({ bottom }) => bottom)));
  return Math.max(...gaps) / innerHeight;
}

function sentencesUnderPlans() {
  const list = document.querySelector("#preise ul");
  const paper = list.parentElement.getBoundingClientRect();
  const isBelow = (paragraph) => paragraph.getBoundingClientRect().top >= paper.bottom;
  return [...document.querySelectorAll("#preise p")].filter(isBelow).map((paragraph) => {
    const boxes = [];
    const texts = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = document.createRange();
      text.selectNodeContents(texts.currentNode);
      boxes.push(...text.getClientRects());
    }
    const lines = new Set(boxes.map(({ bottom }) => Math.round(bottom)));
    return { lines: lines.size, endsWithPaper: boxes.every(({ right }) => right <= paper.right) };
  });
}

function filledShareOfWindow(id) {
  const content = [...document.getElementById(id).querySelectorAll("h2, p, summary, a, img")].filter(isShown);
  const rows = content.map((element) => element.getBoundingClientRect());
  return (Math.max(...rows.map(({ bottom }) => bottom)) - Math.min(...rows.map(({ top }) => top))) / innerHeight;
}

function answersThatMakeQuestionsTallerThanWindow(id, tolerance) {
  const section = document.getElementById(id);
  const tooTall = [...section.querySelectorAll("summary")].filter((question) => {
    question.click();
    return section.getBoundingClientRect().height > innerHeight + tolerance;
  });
  return tooTall.map((question) => question.innerText);
}

function tallerThanWindow(sections, tolerance) {
  return Object.keys(sections).filter((name) => document.getElementById(sections[name]).getBoundingClientRect().height > innerHeight + tolerance);
}

function closingWithFooterIsTallerThanWindowBy() {
  const closing = [...document.querySelectorAll("section")].findLast(isShown);
  return Math.max(0, Math.round(document.documentElement.scrollHeight - scrollY - closing.getBoundingClientRect().top - innerHeight));
}

function wrongAboutWingInClosing() {
  const closing = [...document.querySelectorAll("section")].findLast(isShown);
  closing.scrollIntoView({ block: "start", behavior: "instant" });
  const [area, wing] = [closing, closing.querySelector(".schluss-fluegel")].map((element) => element.getBoundingClientRect());
  const isUnderWing = ({ left, top, right, bottom }) => left < wing.right && right > wing.left && top < wing.bottom && bottom > wing.top;
  const isCovered = (element) => {
    const content = document.createRange();
    content.selectNodeContents(element);
    return [...content.getClientRects()].some(isUnderWing);
  };
  return {
    outsidePx: Math.max(0, Math.round(Math.max(area.top - wing.top, wing.bottom - area.bottom, -wing.left, wing.right - innerWidth))),
    covered: [...closing.querySelectorAll("a, h2, p")].filter((element) => isShown(element) && (isCovered(element) || (element.matches("a") && isUnderWing(element.getBoundingClientRect())))).map((element) => element.innerText),
  };
}

function widthsWithoutOwnLineForHighlight(widths) {
  const heading = [...document.querySelectorAll("section")].findLast(isShown).querySelector("h2");
  const highlight = document.createRange();
  highlight.selectNodeContents(heading.querySelector("em"));
  return widths.filter((width) => {
    heading.style.maxWidth = width;
    const lines = [...highlight.getClientRects()];
    return lines.length > 1 || lines[0].left - heading.getBoundingClientRect().left > 1;
  });
}

const inPage = (call) => `(() => { ${[isShown, planPlaces, largestGapInPlans, sentencesUnderPlans, filledShareOfWindow, answersThatMakeQuestionsTallerThanWindow, tallerThanWindow, closingWithFooterIsTallerThanWindowBy, wrongAboutWingInClosing, widthsWithoutOwnLineForHighlight].map(String).join("\n")} return ${call}; })()`;

function halfWindowAndQuestionTests(onHome) {
  for (const size of HALF_WINDOWS) {
    for (const browserLanguage of LANGUAGES) {
      for (const name of ["Tarife", "Fragen"]) {
        test(`${size.width}×${size.height}, ${browserLanguage}: Im halben Computerfenster füllen die ${name} fast die ganze Höhe`, () =>
          onHome({ ...size, browserLanguage }, async (tab) => {
            const share = await tab.evaluate(inPage(`filledShareOfWindow(${JSON.stringify(SECTIONS[name])})`));
            assert.ok(share >= FILLED_AT_LEAST, `Die ${name} füllen ${share} der Fensterhöhe, mindestens ${FILLED_AT_LEAST} sollen es sein`);
          }));
      }
    }
  }

  for (const size of [...PHONES, ...HALF_WINDOWS]) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Am Handy und im halben Computerfenster passen die Fragen auch mit offener Antwort ganz ins Fenster`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(inPage(`answersThatMakeQuestionsTallerThanWindow(${JSON.stringify(SECTIONS.Fragen)}, ${ROUNDING_PX})`)), []);
        }));
    }
  }

  for (const size of HALF_WINDOWS.filter(({ width }) => width >= NARROWEST_WITH_NOTE_IN_ONE_LINE)) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Im halben Computerfenster stehen die Sätze unter den Tarifen je in einer eigenen Zeile und enden spätestens mit dem Zettel`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(inPage("sentencesUnderPlans()")), [{ lines: 2, endsWithPaper: true }, { lines: 1, endsWithPaper: true }]);
        }));
    }
  }
}

describe("Startseite: nichts ist angeschnitten", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-ganz-im-bild-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onHome(options, visit) {
    const tab = await browser.openTab({ ...options, reducedMotion: true });
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
      const necessary = options.browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
      await tab.settle();
      return await visit(tab);
    } finally {
      await tab.close();
    }
  }

  for (const size of PHONES) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Die drei Sanduhren stehen nebeneinander und sind samt dem Knopf der gewählten ganz im Bild`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const { clocks, buttons } = await tab.evaluate(inPage("planPlaces()"));
          assert.deepEqual(clocks.map(({ inWindow }) => inWindow), [true, true, true], `Nicht ganz im Fenster: ${JSON.stringify(clocks)}`);
          assert.deepEqual(buttons.map(({ inWindow }) => inWindow), [true], `Nicht genau ein Knopf ganz im Fenster: ${JSON.stringify(buttons)}`);
          assert.ok(clocks[0].right <= clocks[1].left && clocks[1].right <= clocks[2].left, `Die Sanduhren stehen nicht nebeneinander: ${JSON.stringify(clocks)}`);
        }));

      test(`${size.width}×${size.height}, ${browserLanguage}: Überschrift, Sanduhren und Sätze der Tarife verteilen sich über den Bildschirm, nirgends bleibt eine große Lücke`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const gap = await tab.evaluate(inPage("largestGapInPlans()"));
          assert.ok(gap <= LARGEST_GAP_IN_WINDOWS, `Die größte Lücke ist ${gap} Bildschirme hoch, erlaubt sind ${LARGEST_GAP_IN_WINDOWS}`);
        }));

      test(`${size.width}×${size.height}, ${browserLanguage}: Ablauf, Schutz, Tarife, Fragen und Wünsche passen je ganz ins Fenster`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(inPage(`tallerThanWindow(${JSON.stringify(SECTIONS)}, ${ROUNDING_PX})`)), []);
        }));
    }
  }

  for (const size of [...HALF_SCREENS_AND_TABLETS, ...COMPUTERS]) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Ablauf, Schutz, Tarife, Fragen und Wünsche passen je ganz ins Fenster`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(inPage(`tallerThanWindow(${JSON.stringify(SECTIONS)}, ${ROUNDING_PX})`)), []);
        }));
    }
  }

  halfWindowAndQuestionTests(onHome);

  for (const size of [...HALF_SCREENS_AND_TABLETS, ...COMPUTERS].filter(({ width }) => width >= NARROWEST_WITH_FOOTER_IN_ROWS)) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Schluss und Fuß der Seite passen zusammen ganz ins Fenster`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const tooTall = await tab.evaluate(inPage("closingWithFooterIsTallerThanWindowBy()"));
          assert.ok(tooTall <= ROUNDING_PX, `Schluss und Fuß sind zusammen ${tooTall} px höher als das Fenster`);
        }));
    }
  }

  for (const browserLanguage of LANGUAGES) {
    test(`${LOW_COMPUTER.width}×${LOW_COMPUTER.height}, ${browserLanguage}: Der farbige Teil der Überschrift im Schluss steht allein in einer Zeile, egal wie breit ein Browser ihre Schrift zeichnet`, () =>
      onHome({ ...LOW_COMPUTER, browserLanguage }, async (tab) => {
        assert.deepEqual(await tab.evaluate(inPage(`widthsWithoutOwnLineForHighlight(${JSON.stringify(HEADING_WIDTHS)})`)), []);
      }));

    test(`${SMALLEST_PHONE.width}×${SMALLEST_PHONE.height}, ${browserLanguage}: Auch auf dem kleinsten Handy passt der Ablauf ganz ins Fenster`, () =>
      onHome({ ...SMALLEST_PHONE, browserLanguage }, async (tab) => {
        assert.deepEqual(await tab.evaluate(inPage(`tallerThanWindow(${JSON.stringify({ Ablauf: SECTIONS.Ablauf })}, ${ROUNDING_PX})`)), []);
      }));
  }

  for (const size of PHONES_AND_COMPUTERS) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Der Flügel im Schluss ist ganz zu sehen und liegt weder auf Knopf noch Text`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(inPage("wrongAboutWingInClosing()")), { outsidePx: 0, covered: [] });
        }));
    }
  }
});
