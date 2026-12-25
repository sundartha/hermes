import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, assertClearOfCutout, clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";
import { CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/neu/";
const NOT_FOUND_PAGE = "/neu/404";
const HTTP_OK = 200;
const MIN_FONT_PX = 9;
const ROUNDING_PX = 1;
const INSIDE_EDGE_PX = 1;
const HALF = 2;

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const LOW_LAPTOP = Object.freeze({ width: 1366, height: 650 });
const LARGE_SCREEN = Object.freeze({ width: 1920, height: 1080 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const CAMERA_CUTOUT_PX = 47;
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390, cutout: CAMERA_CUTOUT_PX });
const SIZES = [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, LAPTOP, LOW_LAPTOP, LARGE_SCREEN];
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PLAN_NAMES = ["Starter", "Pro"];
const PLANS = {
  en: [
    { button: "Choose Starter", href: `${APP}/app/bezahlen?tarif=starter`, says: ["Starter", "€4.99", "a month", "+ €2 one-time setup fee"] },
    {
      button: "Choose Pro",
      href: `${APP}/app/bezahlen?tarif=business`,
      says: ["Pro", "€9.99", "a month", "that’s 33 cents a day", "+ €2 one-time setup fee", "4× the talk time"],
    },
  ],
  de: [
    { button: "Starter wählen", href: `${APP}/app/bezahlen?tarif=starter`, says: ["Starter", "4,99 €", "im Monat", "+ 2 € einmalige Setup-Gebühr"] },
    {
      button: "Pro wählen",
      href: `${APP}/app/bezahlen?tarif=business`,
      says: ["Pro", "9,99 €", "im Monat", "das sind 33 Cent am Tag", "+ 2 € einmalige Setup-Gebühr", "4× so viel Gesprächszeit"],
    },
  ],
};
const PAGE_HEAD = {
  en: { title: "Hermes: Your AI assistant is calling", price: "€4.99" },
  de: { title: "Hermes: Dein KI-Assistent ruft an", price: "4,99 €" },
};

const TALK_MINUTES = /\d+\s*(?:\p{L}+\s+)?\p{L}*minut/iu;
const RATING = /[★☆⭐]|\bstars?\b|\bsterne?\b|\d[.,]\d\s*(?:\/|von|out of)\s*5/iu;

function inDesktopVersion(selector) {
  const version = document.querySelector('[data-fassung="desktop"]');
  return [...version.querySelectorAll(selector)].filter((element) => !element.closest("[data-geschichte]") && isShown(element));
}

function isCovered(element, box) {
  const hit = document.elementFromPoint(box.left + box.width / HALF, box.top + box.height / HALF);
  return !hit || !(element.contains(hit) || hit.contains(element));
}

function isClipped(element, box) {
  for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflow === "visible") continue;
    const frame = parent.getBoundingClientRect();
    if (box.left < frame.left - ROUNDING_PX || box.right > frame.right + ROUNDING_PX) return true;
    if (box.top < frame.top - ROUNDING_PX || box.bottom > frame.bottom + ROUNDING_PX) return true;
  }
  return false;
}

function measure(element, content) {
  element.scrollIntoView({ block: "center", behavior: "instant" });
  const range = document.createRange();
  range.selectNodeContents(content);
  const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    right: Math.max(...boxes.map((box) => box.right)),
    fontPx: parseFloat(getComputedStyle(element).fontSize) * (element.currentCSSZoom ?? 1),
    outside: boxes.some((box) => box.left < -ROUNDING_PX || box.right > innerWidth + ROUNDING_PX),
    clipped: boxes.some((box) => isClipped(element, box)),
    covered: boxes.some((box) => isCovered(element, box)),
  };
}

function visibleTexts() {
  return inDesktopVersion("*").flatMap((element) =>
    [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE && node.data.trim())
      .map((node) => ({ text: node.data.replace(/\s+/g, " ").trim(), ...measure(element, node) })),
  );
}

function spokenTexts() {
  return inDesktopVersion("*").flatMap((element) => ["aria-label", "alt"].map((name) => element.getAttribute(name)).filter(Boolean));
}

function planCards() {
  return inDesktopVersion("a").map((link) => {
    let card = link.parentElement;
    while (card && !card.querySelector("h1, h2, h3, h4")) card = card.parentElement;
    return { button: shownText(link), href: link.href, text: card ? shownText(card) : "" };
  });
}

function whatIsShown() {
  return {
    texts: visibleTexts(),
    spoken: spokenTexts(),
    cards: planCards(),
    title: document.title,
    description: document.querySelector('meta[name="description"]').content,
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
  };
}

function focusLook(element) {
  const { outlineStyle, boxShadow } = getComputedStyle(element);
  return `${outlineStyle} ${boxShadow}`;
}

function controls() {
  return inDesktopVersion("a[href], button, input, summary, [tabindex='0']").map((element) => ({
    name: shownText(element) || element.getAttribute("aria-label"),
    look: focusLook(element),
  }));
}

function focused() {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  return { name: shownText(element) || element.getAttribute("aria-label"), look: focusLook(element), desktop: Boolean(element.closest('[data-fassung="desktop"]')) };
}

function legalLinkSizes(labels) {
  const links = [...document.querySelectorAll("footer a")].filter(isShown);
  return labels.map((label) => {
    const link = links.find((candidate) => shownText(candidate).toLowerCase() === label.toLowerCase());
    return link ? getComputedStyle(link).fontSize : `„${label}“ fehlt`;
  });
}

function edgesOf(label) {
  const link = inDesktopVersion("a").find((candidate) => shownText(candidate) === label);
  if (!link) return null;
  link.scrollIntoView({ block: "center", behavior: "instant" });
  const box = link.getBoundingClientRect();
  return {
    oben: { left: box.left + box.width / HALF, top: box.top + INSIDE_EDGE_PX },
    links: { left: box.left + INSIDE_EDGE_PX, top: box.top + box.height / HALF },
  };
}

function catchClicks() {
  window.clickedLinks = [];
  document.addEventListener("click", (event) => {
    event.preventDefault();
    window.clickedLinks.push(event.target.closest("a")?.href ?? "kein Link");
  }, true);
}

const IN_PAGE = [
  isShown,
  shownText,
  inDesktopVersion,
  isCovered,
  isClipped,
  measure,
  visibleTexts,
  spokenTexts,
  planCards,
  whatIsShown,
  focusLook,
  controls,
  focused,
  legalLinkSizes,
  edgesOf,
  catchClicks,
];

function inPage(call) {
  return `(() => {
    const ROUNDING_PX = ${ROUNDING_PX};
    const HALF = ${HALF};
    const INSIDE_EDGE_PX = ${INSIDE_EDGE_PX};
    ${IN_PAGE.map(String).join("\n")}
    return ${call};
  })()`;
}

function look(tab) {
  return tab.evaluate(inPage("whatIsShown()"));
}

async function click(tab, { scope, label }) {
  assert.ok(await tab.evaluate(clickByText(scope, label)), `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
}

async function openPage(tab, path) {
  assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
}

async function openHome(tab) {
  await openPage(tab, HOME);
  await click(tab, { scope: '[role="dialog"] button', label: "Necessary only" });
}

async function lookIn(tab, lang) {
  await click(tab, { scope: "footer button", label: lang.toUpperCase() });
  return look(tab);
}

function assertPlans(seen, lang) {
  for (const plan of PLANS[lang]) {
    const card = seen.cards.find((candidate) => candidate.button.toLowerCase() === plan.button.toLowerCase());
    const buttons = seen.cards.map((candidate) => candidate.button).join(" | ");
    assert.ok(card, `Desktop-Startseite (${lang}): kein sichtbarer Tarifknopf „${plan.button}“ (gesehen: ${buttons || "keiner"})`);
    assert.equal(card.href, plan.href, `„${plan.button}“ führt auf die falsche Adresse`);
    for (const words of plan.says) assert.ok(card.text.includes(words), `Tarif zu „${plan.button}“ nennt nicht „${words}“, sondern: ${card.text}`);
  }
}

function assertReadable(seen, where) {
  assert.ok(seen.scrollWidth <= seen.viewportWidth, `${where}: Seite läuft seitlich über (${seen.scrollWidth} px bei ${seen.viewportWidth} px)`);
  const having = (problem) => seen.texts.filter(problem).map((entry) => entry.text);
  assert.deepEqual(having((entry) => entry.outside), [], `${where}: Text ragt seitlich aus dem Fenster`);
  assert.deepEqual(having((entry) => entry.clipped), [], `${where}: Text ist abgeschnitten`);
  assert.deepEqual(having((entry) => entry.covered), [], `${where}: Text ist verdeckt`);
  assert.deepEqual(having((entry) => entry.fontPx < MIN_FONT_PX), [], `${where}: Text ist kleiner als ${MIN_FONT_PX} px`);
}

function wordsOf(lang) {
  const parts = Object.values(STRINGS[lang]).flat().map((part) => part?.text ?? part);
  return new Set(parts.filter((part) => typeof part === "string").map((part) => part.replace(/\s+/g, " ").trim()));
}

function assertOnlyLanguage(seen, lang) {
  const known = wordsOf(lang);
  const shown = [...seen.texts.map((entry) => entry.text), ...seen.spoken];
  const strange = shown.filter((text) => !known.has(text) && !PLAN_NAMES.includes(text));
  assert.deepEqual(strange, [], `Nach dem Umschalten auf „${lang}“ stehen Texte da, die nicht aus STRINGS.${lang} kommen`);
}

function assertNothingForbidden(seen, lang) {
  for (const text of [...seen.texts.map((entry) => entry.text), ...seen.spoken, ...seen.cards.map((card) => card.text), seen.title, seen.description]) {
    assert.doesNotMatch(text, TALK_MINUTES, `Die Seite (${lang}) nennt Gesprächsminuten`);
    assert.doesNotMatch(text, RATING, `Die Seite (${lang}) nennt eine Bewertung oder Sterne`);
  }
}

async function walkWithTab(tab) {
  const reached = [];
  const stops = await tab.evaluate(`document.querySelectorAll("a, button, input, summary, [tabindex]").length`);
  for (let step = 0; step <= stops; step += 1) {
    await tab.press("Tab");
    const current = await tab.evaluate(inPage("focused()"));
    if (current?.desktop) reached.push(current);
    else if (reached.length > 0) break;
  }
  return reached;
}

function edgeClickTests(inTab) {
  for (const size of [LAPTOP, LARGE_SCREEN]) {
    test(`${size.width}×${size.height}: ein Mausklick knapp innerhalb des Rands eines Tarifknopfs öffnet dessen Link, auch wenn man die Taste hält`, () =>
      inTab(size, async (tab) => {
        await openHome(tab);
        await tab.evaluate(inPage("catchClicks()"));
        const opened = {};
        const expected = {};
        for (const { button, href } of PLANS.en) {
          for (const edge of ["oben", "links"]) {
            const edges = await tab.evaluate(inPage(`edgesOf(${JSON.stringify(button)})`));
            assert.ok(edges, `kein sichtbarer Tarifknopf „${button}“`);
            await tab.evaluate("window.clickedLinks.length = 0");
            await tab.clickAt(edges[edge].left, edges[edge].top);
            opened[`${button}, Rand ${edge}`] = await tab.evaluate("window.clickedLinks");
            expected[`${button}, Rand ${edge}`] = [href];
          }
        }
        assert.deepEqual(opened, expected, "Klicks am Rand der Tarifknöpfe gehen verloren");
      }));
  }
}

function frameTests(inTab) {
  for (const size of [LOW_LAPTOP, LARGE_SCREEN]) {
    test(`${size.width}×${size.height}: Kündigen und Widerrufen sind neben den Tarifen so groß wie auf /neu/404`, () =>
      inTab(size, async (tab) => {
        const labels = JSON.stringify([CANCEL_BUTTON_LABEL_EN, WIDERRUF_LABEL.en]);
        await openHome(tab);
        assertPlans(await look(tab), "en");
        const onHome = await tab.evaluate(inPage(`legalLinkSizes(${labels})`));
        await openPage(tab, NOT_FOUND_PAGE);
        const onNotFound = await tab.evaluate(inPage(`legalLinkSizes(${labels})`));
        assert.ok(onNotFound.every((fontSize) => fontSize.endsWith("px")), `Fuß von ${NOT_FOUND_PAGE}: ${onNotFound.join(", ")}`);
        assert.deepEqual(onHome, onNotFound);
      }));
  }

  test("Seitentitel und Beschreibung sagen, was Hermes ist und ab welchem Preis, auf Englisch und Deutsch", () =>
    inTab(LAPTOP, async (tab) => {
      await openHome(tab);
      for (const lang of ["en", "de"]) {
        const seen = await lookIn(tab, lang);
        assert.equal(seen.title, PAGE_HEAD[lang].title);
        assert.ok(seen.description.includes(PAGE_HEAD[lang].price), `Beschreibung nennt nicht „${PAGE_HEAD[lang].price}“, sondern: ${seen.description}`);
      }
    }));
}

describe("Startseite /neu/, Desktop-Fassung im Browser", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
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

  test("zeigt Starter und Pro mit Preis und Setup-Gebühr, die Knöpfe führen zum Bezahlen in der App, auf Englisch und Deutsch", () =>
    inTab(LAPTOP, async (tab) => {
      await openHome(tab);
      assertPlans(await look(tab), "en");
      assertPlans(await lookIn(tab, "de"), "de");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  for (const size of SIZES) {
    test(`${size.width}×${size.height}: alle Texte sind auf Englisch und Deutsch vollständig lesbar`, () =>
      inTab(size, async (tab) => {
        await openHome(tab);
        for (const lang of ["en", "de"]) {
          const seen = await lookIn(tab, lang);
          assertPlans(seen, lang);
          assertReadable(seen, `${size.width}×${size.height}, ${lang}`);
        }
      }));
  }

  test("Handy im Querformat (844×390): kein Text liegt unter der Kamera-Aussparung, auf Englisch und Deutsch", () =>
    inTab(PHONE_SIDEWAYS, async (tab) => {
      await openHome(tab);
      for (const lang of ["en", "de"]) {
        const seen = await lookIn(tab, lang);
        assertPlans(seen, lang);
        assertClearOfCutout(seen, { path: `${HOME} (${lang})`, cutout: CAMERA_CUTOUT_PX });
      }
    }));

  test("„DE“ und „EN“ stellen ohne Neuladen jeden sichtbaren Text und Vorlesetext um", () =>
    inTab(LAPTOP, async (tab) => {
      await openHome(tab);
      for (const lang of ["de", "en"]) {
        const seen = await lookIn(tab, lang);
        assertPlans(seen, lang);
        assertOnlyLanguage(seen, lang);
      }
    }));

  test("nennt in keiner Sprache Gesprächsminuten, eine Bewertungsnote oder Sterne", () =>
    inTab(LAPTOP, async (tab) => {
      await openHome(tab);
      for (const lang of ["en", "de"]) {
        const seen = await lookIn(tab, lang);
        assertPlans(seen, lang);
        assertNothingForbidden(seen, lang);
      }
    }));

  test("mit „weniger Bewegung“ steht alles sofort still da, und jeder Knopf ist mit Tab erreichbar und zeigt den Fokus", () =>
    inTab({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      await openHome(tab);
      assertPlans(await look(tab), "en");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");

      const expected = await tab.evaluate(inPage("controls()"));
      const reached = await walkWithTab(tab);
      assert.deepEqual(reached.map((entry) => entry.name), expected.map((entry) => entry.name), "Mit Tab sind nicht alle Bedienelemente der Reihe nach erreichbar");
      const unmarked = expected.filter((entry, index) => entry.look === reached[index].look).map((entry) => entry.name);
      assert.deepEqual(unmarked, [], "Diese Bedienelemente zeigen den Fokus nicht");
    }));

  test("zieht man das Fenster von 1280 auf 390 px, sind die Desktop-Tarife nicht mehr zu sehen", () =>
    inTab(LAPTOP, async (tab) => {
      await openHome(tab);
      assertPlans(await look(tab), "en");
      await tab.resize(PHONE);
      const seen = await look(tab);
      assert.deepEqual(seen.texts.map((entry) => entry.text), [], "Bei 390 px sind noch Texte der Desktop-Fassung zu sehen");
    }));

  edgeClickTests(inTab);
  frameTests(inTab);
});
