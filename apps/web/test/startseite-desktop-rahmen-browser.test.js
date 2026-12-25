import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClearOfCutout, clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { DESKTOP_VERSION, HALF, assertReadable, chooseLanguage, inPage, inScope, isCovered, nameOf } from "./startseite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";
import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const APP = "https://app.sundartha.com";
const HOME = "/neu/";
const NOT_FOUND_PAGE = "/neu/404";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const LARGE_SCREEN = Object.freeze({ width: 1920, height: 1080 });
const NARROWEST = Object.freeze({ width: 560, height: 900 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const CAMERA_CUTOUT_PX = 47;
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390, cutout: CAMERA_CUTOUT_PX });
const SIZES = [NARROWEST, { width: 768, height: 1024 }, { width: 1024, height: 768 }, LAPTOP, LARGE_SCREEN];
const NARROWEST_WITH_HEADER_BUTTON_PX = 641;

const TOLERANCE_PX = 2;
const ROUNDING_PX = 1;
const SUBPAGE_EDGE_PX = 24;
const SUBPAGE_BAND_PX = 18;
const LANGUAGES = ["en", "de"];
const FRAME = "header, footer";
const BIG_WING = "reel-fluegel";

const BRAND = Object.freeze({ en: "Hermes by Sundartha", de: "Hermes von Sundartha" });
const CANCEL = Object.freeze({ en: CANCEL_BUTTON_LABEL_EN, de: CANCEL_BUTTON_LABEL });
const FOOTER_LINKS = ["preise", "einrichten", "impressum", "datenschutz", "agb", "kontakt"];

function footerLinks(lang) {
  return FOOTER_LINKS.map((name) => STRINGS[lang][`fuss.${name}`]);
}

function twoRows(lang) {
  return [
    [BRAND[lang], ...footerLinks(lang)],
    ["DE", "EN", STRINGS[lang].cookieSettings, CANCEL[lang], WIDERRUF_LABEL[lang]],
  ];
}

function allControls(lang, width) {
  const words = STRINGS[lang];
  const connect = width >= NARROWEST_WITH_HEADER_BUTTON_PX ? [words["vb.knopf"]] : [];
  const [, lowerRow] = twoRows(lang);
  return [words["kopf.startAria"], words["kopf.anmelden"], ...connect, ...footerLinks(lang), ...lowerRow];
}

function textBox(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    right: Math.max(...boxes.map((box) => box.right)),
    top: Math.min(...boxes.map((box) => box.top)) + scrollY,
    bottom: Math.max(...boxes.map((box) => box.bottom)) + scrollY,
  };
}

function shownIn(root, selector) {
  return [...document.querySelectorAll(`${root} :is(${selector})`)].filter(isShown);
}

function brandIn(root) {
  return shownIn(root, '[data-i18n="kopf.marke"]')[0];
}

function framePieces() {
  return [brandIn("header"), brandIn("footer"), ...shownIn("header", "a:not(.marke), button"), ...shownIn("footer", "a, button")];
}

function overlappingTexts() {
  const pieces = framePieces().map((element) => ({ text: shownText(element), box: textBox(element) }));
  const touch = (one, other) =>
    Math.min(one.right, other.right) - Math.max(one.left, other.left) > ROUNDING_PX && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > ROUNDING_PX;
  return pieces.flatMap((one, index) => pieces.slice(index + 1).filter((other) => touch(one.box, other.box)).map((other) => `${one.text} / ${other.text}`));
}

function footerRows() {
  const wordsOf = (element) => (element === brandIn("footer") ? element.textContent.trim() : shownText(element));
  const pieces = [brandIn("footer"), ...shownIn("footer", "a, button")].map((element) => ({ text: wordsOf(element), ...textBox(element) }));
  const rows = [];
  for (const piece of pieces.sort((one, other) => one.top - other.top)) {
    const middle = (piece.top + piece.bottom) / HALF;
    const row = rows.find(([first]) => middle > first.top && middle < first.bottom);
    if (row) row.push(piece);
    else rows.push([piece]);
  }
  return rows.map((row) => row.sort((one, other) => one.left - other.left).map((piece) => piece.text));
}

function sectionEdges() {
  const { left, right } = inScope(".wrap")[0].getBoundingClientRect();
  return { left, right };
}

function headerPlace() {
  const button = shownIn("header", "button")[0];
  const logo = shownIn("header", ".marke img")[0];
  return {
    left: document.querySelector("header .marke").getBoundingClientRect().left,
    right: button?.getBoundingClientRect().right,
    wing: logo && { width: logo.offsetWidth, height: logo.offsetHeight, address: logo.currentSrc },
    covered: shownIn("header", "a, button").filter((element) => isCovered(element, element.getBoundingClientRect())).map(nameOf),
  };
}

function behindHeader() {
  const start = inScope("h1")[0].closest("section");
  const box = document.querySelector("header").getBoundingClientRect();
  const stack = document.elementsFromPoint(innerWidth / HALF, box.top + box.height / HALF);
  const inFront = stack.slice(0, stack.indexOf(start));
  const isPainted = (element) => !/^rgba\(.*, 0\)$/.test(getComputedStyle(element).backgroundColor);
  return { startsAt: start.getBoundingClientRect().top + scrollY, liesBehind: stack.includes(start), paintedInFront: inFront.filter(isPainted).map((element) => element.tagName) };
}

function wingsInFooter() {
  const pictures = shownIn("footer", "img").map((picture) => picture.currentSrc);
  const painted = shownIn("footer", "*").flatMap((element) => ["::before", "::after"].map((part) => getComputedStyle(element, part)));
  const addresses = painted.filter((style) => style.content !== "none" && style.display !== "none").map((style) => `${style.content} ${style.backgroundImage}`);
  return [...pictures, ...addresses].filter((address) => address.includes("fluegel") || address.includes("wing")).length;
}

function footerPlace() {
  const brand = brandIn("footer");
  const links = shownIn("footer", "nav a").map(textBox);
  const lastOfLower = shownIn("footer", 'a[href="/widerruf"]')[0];
  return {
    brandLeft: brand.getBoundingClientRect().left,
    linksRight: Math.max(...links.map((box) => box.right)),
    languageLeft: textBox(shownIn("footer", '[data-lang="de"]')[0]).left,
    legalRight: lastOfLower.getBoundingClientRect().right,
    wings: wingsInFooter(),
    rows: footerRows(),
  };
}

function lookOfBand(element) {
  if (!isShown(element)) return null;
  return { height: Math.round(element.getBoundingClientRect().height), tile: Math.round(parseFloat(getComputedStyle(element).backgroundSize)) };
}

function bandAboveFooter() {
  return lookOfBand(document.querySelector("footer").previousElementSibling);
}

function bandBetweenSections() {
  return lookOfBand(inScope(".band")[0]);
}

function nameStartsAtEdge(tolerancePx) {
  return Math.abs(textBox(brandIn("header")).left - sectionEdges().left) <= tolerancePx;
}

const FUNCTIONS = [
  textBox, shownIn, brandIn, framePieces, overlappingTexts, footerRows, sectionEdges, headerPlace, behindHeader, wingsInFooter, footerPlace, lookOfBand,
  bandAboveFooter, bandBetweenSections, nameStartsAtEdge,
];

function ask(tab, call, scope = DESKTOP_VERSION) {
  return tab.evaluate(inPage(call, { scope, functions: FUNCTIONS }));
}

async function openPage(tab, path) {
  assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
  assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
  await tab.settle();
}

function assertAt(seenPx, wantedPx, what) {
  assert.ok(Math.abs(seenPx - wantedPx) <= TOLERANCE_PX, `${what} liegt bei ${seenPx} px statt bei ${wantedPx} px`);
}

async function lookAtFooter(tab) {
  await tab.evaluate(`scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })`);
  await tab.settle();
  return ask(tab, "footerPlace()");
}

async function walkThroughFrame(tab) {
  const reached = [];
  const stops = await tab.evaluate(`document.querySelectorAll("a, button, input, summary, [tabindex]").length`);
  for (let step = 0; step <= stops; step += 1) {
    await tab.press("Tab");
    const current = await ask(tab, "focused()", FRAME);
    if (current?.inside) reached.push(current);
  }
  return reached;
}

function headerTests(inTab) {
  for (const size of [LAPTOP, LARGE_SCREEN]) {
    test(`${size.width}×${size.height}: Der Kopf liegt ohne eigene Fläche auf dem Startbildschirm, von der Marke am linken bis zum Knopf am rechten Rand der Abschnitte`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openPage(tab, HOME);
        for (const lang of LANGUAGES) {
          await chooseLanguage(tab, lang);
          await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
          const edges = await ask(tab, "sectionEdges()");
          const header = await ask(tab, "headerPlace()");
          assertAt(header.left, edges.left, `Kopf (${lang}): Der linke Rand der Marke`);
          assertAt(header.right, edges.right, `Kopf (${lang}): Der rechte Rand des Knopfs`);
          assert.deepEqual(header.covered, [], `Kopf (${lang}): Etwas liegt über diesen Verweisen oder Knöpfen`);
        }
        const { startsAt, liesBehind, paintedInFront } = await ask(tab, "behindHeader()");
        assertAt(startsAt, 0, "Der obere Rand des Startbildschirms");
        assert.ok(liesBehind, "Hinter dem Kopf liegt nicht der Startbildschirm");
        assert.deepEqual(paintedInFront, [], "Der Kopf verdeckt den Startbildschirm mit einer eigenen Fläche");
      }));
  }

  test("Im Logo steht ab 560 px der große, hochkant gezeichnete Flügel", () =>
    inTab({ ...NARROWEST, reducedMotion: true }, async (tab) => {
      await openPage(tab, HOME);
      const { wing } = await ask(tab, "headerPlace()");
      assert.ok(wing, "Im Logo ist kein Flügel zu sehen");
      assert.ok(wing.address.includes(BIG_WING) && wing.height > wing.width, `Im Logo steht ein anderer Flügel: ${JSON.stringify(wing)}`);
    }));

  test("Ist der Flügel vom Logo abgehoben, rückt der Name „Hermes“ an den linken Rand der Abschnitte", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME);
      await tab.until("Der Name im Kopf beginnt am linken Rand der Abschnitte", inPage(`nameStartsAtEdge(${TOLERANCE_PX})`, { functions: FUNCTIONS }));
    }));
}

function footerTests(inTab) {
  for (const size of [LAPTOP, LARGE_SCREEN]) {
    test(`${size.width}×${size.height}: Das Band über dem Fuß ist so hoch und so groß gemustert wie die Bänder zwischen den Abschnitten`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openPage(tab, HOME);
        const between = await ask(tab, "bandBetweenSections()");
        assert.ok(between, "Zwischen den Abschnitten ist kein Band zu sehen");
        assert.deepEqual(await ask(tab, "bandAboveFooter()"), between);
      }));

    test(`${size.width}×${size.height}: Der Fuß hat zwei Zeilen über die ganze Breite der Abschnitte: Marke mit Flügel und Verweise, darunter Sprache, Cookies, Kündigen und Widerrufen`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openPage(tab, HOME);
        for (const lang of LANGUAGES) {
          await chooseLanguage(tab, lang);
          const edges = await ask(tab, "sectionEdges()");
          const footer = await lookAtFooter(tab);
          assert.deepEqual(footer.rows, twoRows(lang), `Fuß (${lang}): Zeilen von oben nach unten, jede von links nach rechts`);
          assert.equal(footer.wings, 1, `Fuß (${lang}): Vor der Marke steht nicht genau ein Flügel`);
          assertAt(footer.brandLeft, edges.left, `Fuß (${lang}): Der linke Rand der Marke`);
          assertAt(footer.linksRight, edges.right, `Fuß (${lang}): Das Ende der Verweise`);
          assertAt(footer.languageLeft, edges.left, `Fuß (${lang}): Der Anfang von „DE“`);
          assertAt(footer.legalRight, edges.right, `Fuß (${lang}): Der rechte Rand von „${WIDERRUF_LABEL[lang]}“`);
        }
      }));
  }
}

function everyWidthTests(inTab) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: In Kopf und Fuß sind alle Verweise und Knöpfe da, kein Text ist abgeschnitten oder liegt auf einem anderen, nichts läuft seitlich über`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openPage(tab, HOME);
        for (const lang of LANGUAGES) {
          await chooseLanguage(tab, lang);
          const where = `${size.width}×${size.height}, ${lang}`;
          const names = (await ask(tab, "controls()", FRAME)).map(({ name }) => name);
          assert.deepEqual(names.sort(), allControls(lang, size.width).sort(), `${where}: Verweise und Knöpfe in Kopf und Fuß`);
          assertReadable(await ask(tab, "whatIsShown()", FRAME), where);
          assert.deepEqual(await ask(tab, "overlappingTexts()"), [], `${where}: Texte liegen aufeinander`);
        }
      }));
  }

  test("Handy im Querformat (844×390): Kein Text von Kopf und Fuß liegt unter der Kamera-Aussparung", () =>
    inTab({ ...PHONE_SIDEWAYS, reducedMotion: true }, async (tab) => {
      await openPage(tab, HOME);
      for (const lang of LANGUAGES) {
        await chooseLanguage(tab, lang);
        assertClearOfCutout(await ask(tab, "whatIsShown()", FRAME), { path: `${HOME} (${lang})`, cutout: CAMERA_CUTOUT_PX });
      }
    }));

  for (const size of [NARROWEST, LAPTOP]) {
    test(`${size.width}×${size.height}: Mit Tab erreicht man jeden Verweis und Knopf in Kopf und Fuß, und jeder zeigt den Fokus`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openPage(tab, HOME);
        const resting = new Map((await ask(tab, "controls()", FRAME)).map(({ name, look }) => [name, look]));
        const reached = await walkThroughFrame(tab);
        const names = new Set(reached.map(({ name }) => name));
        assert.deepEqual(allControls("en", size.width).filter((name) => !names.has(name)), [], "Mit Tab nicht erreichbar");
        assert.deepEqual(reached.filter(({ name, look }) => look === resting.get(name)).map(({ name }) => name), [], "Zeigt den Fokus nicht");
      }));
  }
}

function untouchedTests(inTab) {
  test("Unterseite /neu/404 bei 1280 px: schmales Band, Kopf und Fuß 24 px vom Rand, alles im Fuß untereinander und ohne Flügel", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, NOT_FOUND_PAGE);
      const header = await ask(tab, "headerPlace()");
      assertAt(header.left, SUBPAGE_EDGE_PX, "Der linke Rand der Marke im Kopf");
      assert.ok(!header.wing.address.includes(BIG_WING), `Im Kopf lädt das große Flügelbild: ${header.wing.address}`);
      assert.deepEqual(await ask(tab, "bandAboveFooter()"), { height: SUBPAGE_BAND_PX, tile: SUBPAGE_BAND_PX });
      const footer = await lookAtFooter(tab);
      assertAt(footer.brandLeft, SUBPAGE_EDGE_PX, "Der linke Rand der Marke im Fuß");
      assert.equal(footer.wings, 0, "Im Fuß steht ein Flügel");
      assert.deepEqual(footer.rows, [
        ["Pricing", "Setup", "Contact", "Imprint", "Privacy", "Terms"],
        [CANCEL.en, WIDERRUF_LABEL.en],
        [BRAND.en, "Cookie settings", "DE", "EN"],
      ]);
    }));

  test("Handy-Fassung bei 390 px: kein Band über dem Fuß, kein Flügel im Fuß, und der Kopf lädt nicht das große Flügelbild", () =>
    inTab({ ...PHONE, reducedMotion: true }, async (tab) => {
      await openPage(tab, HOME);
      const header = await ask(tab, "headerPlace()");
      assert.ok(!header.wing?.address.includes(BIG_WING), `Im Kopf lädt das große Flügelbild: ${header.wing?.address}`);
      assert.equal(await ask(tab, "bandAboveFooter()"), null, "Über dem Fuß steht ein Band");
      const footer = await lookAtFooter(tab);
      assert.equal(footer.wings, 0, "Im Fuß steht ein Flügel");
      assert.deepEqual(footer.rows, [
        ["Pricing", "Questions", "Contact"],
        ["Imprint", "Privacy", "Terms"],
        [CANCEL.en, WIDERRUF_LABEL.en],
        [BRAND.en, "Cookie settings", "DE", "EN"],
      ]);
    }));
}

describe("Startseite /neu/, Kopfleiste, Band und Fuß der Desktop-Fassung im Browser", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-rahmen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab(options, visit) {
    const tab = await browser.openTab(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  headerTests(inTab);
  footerTests(inTab);
  everyWidthTests(inTab);
  untouchedTests(inTab);
});
