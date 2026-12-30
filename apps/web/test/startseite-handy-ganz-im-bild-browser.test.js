import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";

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
const STRIP_WIDTH_PX = 6;
const STRIP_HEIGHT_PX = 56;
const BEHIND_CLOCK_PX = 72;
const BEHIND_BAR_PX = 104;
const LARGEST_COLOR_STEP = 2;
const BUBBLES_IN_PROTECTION = 2;
const WIDEST_PHONE = 430;
const NARROWEST_WITH_FOOTER_IN_ROWS = 660;
const NARROWEST_WITH_NOTE_IN_ONE_LINE = 680;
const LARGEST_GAP_IN_WINDOWS = 0.08;
const FILLED_AT_LEAST = 0.85;
const LARGEST_HEADING_STEP_PX = 4;
const ABOVE_CAPITALS_EM = 0.27;
const LARGEST_EMPTY_SHARE_BELOW_CLOSING = 0.1;
const SAME_HEADING_HEIGHT = [
  { width: 360, height: 640, names: ["Ablauf", "Schutz", "Tarife", "Wünsche", "Schluss"] },
  { width: 390, height: 664, names: ["Ablauf", "Schutz", "Tarife", "Wünsche", "Schluss"] },
  { width: 430, height: 932, names: ["Ablauf", "Schutz", "Tarife", "Wünsche", "Schluss"] },
  { width: 740, height: 990, names: ["Ablauf", "Tarife", "Schluss"] },
];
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

function linesOfSmallPrint() {
  const text = document.createRange();
  text.selectNodeContents(document.querySelector("#preise .uhr-klein"));
  return new Set([...text.getClientRects()].map(({ top }) => Math.round(top))).size;
}

function filledShareOfWindow(id) {
  const content = [...document.getElementById(id).querySelectorAll("h2, p, li, summary, a, img")].filter(isShown);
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

function closingOnPhone() {
  const closing = [...document.querySelectorAll("section")].findLast(isShown);
  closing.scrollIntoView({ block: "start", behavior: "instant" });
  const [button, price] = [".verbinden", ".schluss-note"].map((part) => closing.querySelector(part).getBoundingClientRect());
  const column = closing.querySelector(".wrap");
  const { paddingLeft, paddingRight } = getComputedStyle(column);
  return {
    emptyBelowPricePx: Math.round(closing.getBoundingClientRect().bottom - price.bottom),
    windowHeight: innerHeight,
    buttonNarrowerThanTextColumnPx: Math.max(0, Math.round(column.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - button.width)),
  };
}

function bubbleBoxes() {
  const drawing = [...document.querySelectorAll('[data-anker="schutz"] figure svg')].find(isShown);
  return [...drawing.querySelectorAll(".sw-blase")].map((bubble) => {
    const { left, right } = bubble.getBoundingClientRect();
    return { left, right };
  });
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
    covered: [...closing.querySelectorAll("a, button, h2, p")].filter((element) => isShown(element) && (isCovered(element) || (element.matches("a, button") && isUnderWing(element.getBoundingClientRect())))).map((element) => element.innerText),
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

function headingBelowTopEdge(id, aboveCapitals) {
  const section = id ? document.getElementById(id) : [...document.querySelectorAll("section")].findLast(isShown);
  const heading = section.querySelector("h2");
  const text = document.createRange();
  text.selectNodeContents(heading);
  const topOfText = Math.min(...[...text.getClientRects()].map(({ top }) => top));
  return Math.round(topOfText + aboveCapitals * Number.parseFloat(getComputedStyle(heading).fontSize) - section.getBoundingClientRect().top);
}

function placeOfSection(id) {
  const { top, bottom } = document.getElementById(id).getBoundingClientRect();
  return { top: top + scrollY, bottom: bottom + scrollY };
}

async function meanColor(base64) {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))]));
  const canvas = new OffscreenCanvas(1, 1).getContext("2d");
  canvas.imageSmoothingQuality = "high";
  canvas.drawImage(image, 0, 0, 1, 1);
  return [...canvas.getImageData(0, 0, 1, 1).data];
}

async function colorAtLeftEdge(tab, top) {
  const strip = { ["x"]: 0, ["y"]: top, width: STRIP_WIDTH_PX, height: STRIP_HEIGHT_PX, scale: 1 };
  const { data } = await tab.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: strip });
  return tab.evaluate(inPage(`meanColor(${JSON.stringify(data)})`));
}

const inPage = (call) => `(() => { ${[isShown, headingBelowTopEdge, placeOfSection, meanColor, planPlaces, largestGapInPlans, linesOfSmallPrint, filledShareOfWindow, answersThatMakeQuestionsTallerThanWindow, tallerThanWindow, closingWithFooterIsTallerThanWindowBy, closingOnPhone, bubbleBoxes, wrongAboutWingInClosing, widthsWithoutOwnLineForHighlight].map(String).join("\n")} return ${call}; })()`;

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
      test(`${size.width}×${size.height}, ${browserLanguage}: Im halben Computerfenster steht das Kleingedruckte der Tarife in einer Zeile`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.equal(await tab.evaluate(inPage("linesOfSmallPrint()")), 1);
        }));
    }
  }
}

function headingHeightTests(onHome) {
  for (const { names, ...size } of SAME_HEADING_HEIGHT) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Die Überschriften von ${names.join(", ")} beginnen auf gleicher Höhe`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const heights = await Promise.all(names.map((name) => tab.evaluate(inPage(`headingBelowTopEdge(${JSON.stringify(SECTIONS[name] ?? null)}, ${ABOVE_CAPITALS_EM})`))));
          const step = Math.max(...heights) - Math.min(...heights);
          assert.ok(step <= LARGEST_HEADING_STEP_PX, `${names.join(", ")} beginnen ${heights.join(", ")} px unter dem oberen Rand, höchstens ${LARGEST_HEADING_STEP_PX} px Unterschied sind erlaubt`);
        }));
    }
  }
}

function bubbleTests(onHome) {
  for (const browserLanguage of LANGUAGES) {
    for (const size of PHONES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Am Handy sind im Schutz die Kästen von Frage und Antwort mit allen Rändern im Bild`, () =>
        onHome({ ...size, touch: true, browserLanguage }, async (tab) => {
          const boxes = await tab.evaluate(inPage("bubbleBoxes()"));
          assert.equal(boxes.length, BUBBLES_IN_PROTECTION, "So viele Kästen hat das Bild zum Schutz");
          boxes.forEach(({ left, right }) => assert.ok(left >= 0 && right <= size.width, `Ein Kasten reicht von ${Math.round(left)} bis ${Math.round(right)} px, das Bild von 0 bis ${size.width} px`));
        }));
    }
  }
}

function closingOnPhoneTests(onHome) {
  for (const size of PHONES) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Am Handy bleibt unter dem Preis im Schluss höchstens ein Zehntel des Bildschirms leer`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const { emptyBelowPricePx, windowHeight } = await tab.evaluate(inPage("closingOnPhone()"));
          const allowedPx = Math.round(windowHeight * LARGEST_EMPTY_SHARE_BELOW_CLOSING);
          assert.ok(emptyBelowPricePx <= allowedPx, `Unter dem Preis sind ${emptyBelowPricePx} px leer, erlaubt sind ${allowedPx} px`);
        }));

      test(`${size.width}×${size.height}, ${browserLanguage}: Am Handy ist der Knopf im Schluss so breit wie die Textspalte`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const { buttonNarrowerThanTextColumnPx } = await tab.evaluate(inPage("closingOnPhone()"));
          assert.ok(buttonNarrowerThanTextColumnPx <= ROUNDING_PX, `Der Knopf ist ${buttonNarrowerThanTextColumnPx} px schmaler als die Textspalte`);
        }));
    }
  }
}

function edgeColorTests(onHome) {
  const EDGES = [
    { name: "Schutz", where: "hinter der Uhr", edgeAndInside: ({ top }) => [top, top + BEHIND_CLOCK_PX] },
    { name: "Tarife", where: "hinter der Uhr", edgeAndInside: ({ top }) => [top, top + BEHIND_CLOCK_PX] },
    { name: "Tarife", where: "hinter der Leiste des Browsers", edgeAndInside: ({ bottom }) => [bottom - STRIP_HEIGHT_PX, bottom - STRIP_HEIGHT_PX - BEHIND_BAR_PX] },
    { name: "Wünsche", where: "hinter der Uhr", edgeAndInside: ({ top }) => [top, top + BEHIND_CLOCK_PX] },
    { name: "Wünsche", where: "hinter der Leiste des Browsers", edgeAndInside: ({ bottom }) => [bottom - STRIP_HEIGHT_PX, bottom - STRIP_HEIGHT_PX - BEHIND_BAR_PX] },
  ];
  for (const { name, where, edgeAndInside } of EDGES) {
    test(`${name} am Handy: Der Streifen ${where} hat dieselbe Farbe wie die Seite daneben`, () =>
      onHome({ width: 390, height: 664, browserLanguage: "de-DE", touch: true }, async (tab) => {
        const [edge, inside] = edgeAndInside(await tab.evaluate(inPage(`placeOfSection(${JSON.stringify(SECTIONS[name])})`)));
        const [atEdge, atInside] = [await colorAtLeftEdge(tab, edge), await colorAtLeftEdge(tab, inside)];
        const step = Math.max(...atEdge.map((value, channel) => Math.abs(value - atInside[channel])));
        assert.ok(step <= LARGEST_COLOR_STEP, `Der Streifen hat die Farbe ${atEdge}, die Seite daneben ${atInside}`);
      }));
  }
}

function colorBesidePageTests(onHome) {
  const BESIDE_PAGE = "getComputedStyle(document.body).backgroundColor";
  const colorOf = (selector) => `getComputedStyle(document.querySelector('${selector}')).backgroundColor`;

  test("Am Seitenende hat die Fläche unter der Seite, die Safari hinter seiner Leiste zeigt, die Farbe des Fußes, und zurück am Anfang wieder die des Startbildschirms", () =>
    onHome({ width: 390, height: 664, browserLanguage: "de-DE", touch: true }, async (tab) => {
      const footer = await tab.evaluate(colorOf("body > .fu"));
      const start = await tab.evaluate(colorOf('[data-fassung="desktop"] .start'));
      const besidePageAt = async (place) => {
        await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
        await tab.settle();
        return tab.evaluate(BESIDE_PAGE);
      };
      assert.equal(await besidePageAt("document.documentElement.scrollHeight"), footer, "Am Seitenende");
      assert.equal(await besidePageAt(0), start, "Zurück am Anfang");
    }));
}

describe("Startseite: nichts ist angeschnitten", { skip: SKIP }, () => {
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
  edgeColorTests(onHome);
  colorBesidePageTests(onHome);
  headingHeightTests(onHome);
  bubbleTests(onHome);

  for (const size of [...PHONES, ...HALF_SCREENS_AND_TABLETS, ...COMPUTERS].filter(({ width }) => width <= WIDEST_PHONE || width >= NARROWEST_WITH_FOOTER_IN_ROWS)) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Schluss und Fuß der Seite passen zusammen ganz ins Fenster`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const tooTall = await tab.evaluate(inPage("closingWithFooterIsTallerThanWindowBy()"));
          assert.ok(tooTall <= ROUNDING_PX, `Schluss und Fuß sind zusammen ${tooTall} px höher als das Fenster`);
        }));
    }
  }

  closingOnPhoneTests(onHome);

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
