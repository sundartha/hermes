import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, isShown, NO_ANSWER, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, foreignPoints, HALF, inPage, inScope, isCovered } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const FULL_SCREEN_SIZES = [{ width: 430, height: 740 }, PHONE, { width: 375, height: 553 }];
const CLAUDE_KEEPS_CALLING = Object.freeze({ reducedMotion: true });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });
const SENTENCE_BY_HEIGHT = Object.freeze({ 681: "long", 680: "short", 521: "short", 520: "none" });

const TOLERANCE_PX = 1;
const FULLY_SHOWN = 0.9;
const LATEST_MS = 2000;
const SLOW_COMPUTER_MS = 500;
const IMAGES = /\.(png|webp|svg|avif|jpg)$/;
const FONTS = /\.woff2$/;
const IMAGES_AND_FONTS = /\.(png|webp|svg|avif|jpg|woff2)$/;
const SCRIPTS = /\.m?js$/;

const START = '[data-fassung="handy"] [data-anker="top"]';
const WORDS = Object.freeze({
  en: {
    signIn: "Sign in",
    headline: "Your Claude is calling.",
    long: "Hermes gives your AI assistant a phone number of its own.",
    short: "A phone number for your AI assistant.",
    button: "Connect your assistant",
    phone: "A phone is ringing: your AI assistant is calling through Hermes.",
    onPhone: ["Claude", "AI assistant via Hermes", "Slide to answer"],
    sign: "GAIUS JULIUS CAESAR Hasn’t answered his own phone since 2026.",
  },
  de: {
    signIn: "Anmelden",
    headline: "Dein Claude ruft an.",
    long: "Hermes gibt deinem KI-Assistenten eine eigene Telefonnummer.",
    short: "Eine Telefonnummer für deinen KI-Assistenten.",
    button: "Assistenten verbinden",
    phone: "Ein Handy klingelt: Dein KI-Assistent ruft über Hermes an.",
    onPhone: ["Claude", "KI-Assistent über Hermes", "Zum Annehmen streichen"],
    sign: "GAIUS JULIUS CAESAR Geht seit 2026 nicht mehr selbst ans Telefon.",
  },
});
const CLOCK = "9:41";
const NAMES = ["Claude", CLOCK];

function saying(wording) {
  const letters = (text) => text.replace(/\s+/g, "");
  return inScope(":not(svg, svg *)").findLast((element) => letters(shownText(element)) === letters(wording));
}

function sentenceShown({ long, short }) {
  const shown = Object.entries({ long, short }).filter(([, wording]) => saying(wording)).map(([which]) => which);
  return shown.join(" und ") || "none";
}

function phoneOnStart({ phone }) {
  return inScope("[aria-label]").find((element) => element.getAttribute("aria-label") === phone);
}

function partsOf(words) {
  return {
    Anmelden: [...document.querySelectorAll("header a")].find((link) => isShown(link) && shownText(link) === words.signIn),
    Überschrift: inScope("h1")[0],
    Satz: saying(words.long) ?? saying(words.short),
    Knopf: inScope("button").find((element) => shownText(element) === words.button),
    Handy: phoneOnStart(words),
    Schild: saying(words.sign),
    Caesar: inScope("img").find((image) => image.src.includes("bueste-caesar")),
  };
}

function boxAround(boxes) {
  const drawn = boxes.filter((box) => box.width > 0 && box.height > 0);
  return {
    left: Math.min(...drawn.map((box) => box.left)),
    top: Math.min(...drawn.map((box) => box.top)),
    right: Math.max(...drawn.map((box) => box.right)),
    bottom: Math.max(...drawn.map((box) => box.bottom)),
  };
}

function faceOf(bust) {
  const FACE = { left: 0.35, right: 0.6, top: 0.3, bottom: 0.5 };
  const box = bust.getBoundingClientRect();
  return new DOMRect(box.left + box.width * FACE.left, box.top + box.height * FACE.top, box.width * (FACE.right - FACE.left), box.height * (FACE.bottom - FACE.top));
}

function drawnBoxes(name, element, words) {
  if (name === "Handy") return partsOfPhone(words).map((part) => part.getBoundingClientRect());
  if (name === "Caesar") return [faceOf(element)];
  if (name === "Knopf" || name === "Schild") return [element.getBoundingClientRect()];
  const range = document.createRange();
  range.selectNodeContents(element);
  return [...range.getClientRects()].filter((box) => box.width > 0);
}

function inWindow(box) {
  return box.left >= -TOLERANCE_PX && box.top >= -TOLERANCE_PX && box.right <= innerWidth + TOLERANCE_PX && box.bottom <= innerHeight + TOLERANCE_PX;
}

function seenParts(words) {
  const parts = Object.entries(partsOf(words)).filter(([, element]) => element);
  return Object.fromEntries(parts.map(([name, element]) => {
    const boxes = drawnBoxes(name, element, words);
    const box = boxAround(boxes);
    return [name, { box, inWindow: inWindow(box), covered: boxes.some((each) => isCovered(element, each)) }];
  }));
}

function opacityOf(element) {
  let opacity = 1;
  for (let part = element; part; part = part.parentElement) opacity *= Number(getComputedStyle(part).opacity);
  return opacity;
}

function partsOfPhone(words) {
  const sign = saying(words.sign);
  return [...phoneOnStart(words).querySelectorAll("*")].filter((element) => isShown(element) && !sign?.contains(element) && !element.contains(sign ?? null));
}

function phoneShows(words) {
  const inside = partsOfPhone(words).filter((element) => opacityOf(element) >= FULLY_SHOWN);
  const logos = inside.map((element) => /logo-([a-z]+)/.exec(element.src)?.[1]).filter(Boolean);
  const innermost = inside.filter((element) => element instanceof HTMLElement && !element.children.length);
  const labels = innermost.filter((element) => shownText(element));
  return { logos, texts: labels.map(shownText), boxes: labels.map((element) => boxAround([element.getBoundingClientRect()])) };
}

function visibleHeadlines() {
  return [...document.querySelectorAll("h1")].filter(isShown).map(shownText);
}

function recordAppearance(words) {
  window.appearance = { firstFrameMs: null, shownMs: null };
  const look = (now) => {
    const parts = Object.entries(partsOf(words)).filter(([name]) => name !== "Caesar");
    if (document.querySelector(window.scopeUnderTest)) window.appearance.firstFrameMs ??= now;
    if (parts.every(([, part]) => part && opacityOf(part) >= FULLY_SHOWN)) window.appearance.shownMs = now;
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

const CONSTANTS = `const TOLERANCE_PX = ${TOLERANCE_PX}; const FULLY_SHOWN = ${FULLY_SHOWN};`;
const FUNCTIONS = [
  CONSTANTS, saying, sentenceShown, phoneOnStart, partsOf, boxAround, faceOf, drawnBoxes, inWindow, seenParts,
  opacityOf, partsOfPhone, phoneShows, visibleHeadlines, recordAppearance, foreignPoints,
];
const TEXTS = ["Anmelden", "Überschrift", "Satz", "Knopf"];
const ALL_PARTS = [...TEXTS, "Handy", "Schild", "Caesar"];

function onStart(call) {
  return inPage(call, { scope: START, functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(onStart(call));
}

function withWords(call, lang) {
  return `${call}(${JSON.stringify(WORDS[lang])})`;
}

async function assertStartExists(tab) {
  assert.ok(await tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(START)})?.checkVisibility())`), `Auf dem Handy hat ${HOME} keinen Startbildschirm (Abschnitt mit dem Sprungziel „top“)`);
}

function overlap(one, other) {
  return Math.min(one.right, other.right) - Math.max(one.left, other.left) > TOLERANCE_PX && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > TOLERANCE_PX;
}

function overlapping(parts, picture, names) {
  return names.filter((name) => overlap(parts[picture].box, parts[name].box)).map((name) => `${picture} auf ${name}`);
}

async function assertWholeStartInWindow(tab, lang, where) {
  const parts = await ask(tab, withWords("seenParts", lang));
  assert.deepEqual(ALL_PARTS.filter((name) => !parts[name]), [], `${where}: Auf dem Startbildschirm fehlt etwas`);
  const outside = ALL_PARTS.filter((name) => !parts[name].inWindow).map((name) => `${name} ${JSON.stringify(parts[name].box)}`);
  assert.deepEqual(outside, [], `${where}: Ohne Scrollen nicht ganz im Fenster`);
  assert.deepEqual([...TEXTS, "Schild"].filter((name) => parts[name].covered), [], `${where}: Etwas liegt darüber`);
  const touching = [...overlapping(parts, "Handy", TEXTS), ...overlapping(parts, "Schild", TEXTS)];
  assert.deepEqual(touching, [], `${where}: Diese Teile überschneiden sich`);
  const shown = await ask(tab, withWords("phoneShows", lang));
  const onPhoneTexts = ["Schild", "Caesar"].filter((name) => shown.boxes.some((box) => overlap(parts[name].box, box)));
  assert.deepEqual(onPhoneTexts, [], `${where}: Das überschneidet sich mit der Schrift auf dem Handy`);
  assert.deepEqual(shown.logos, ["claude"], `${where}: Das Handy zeigt nicht genau das Logo von Claude`);
  assert.deepEqual(WORDS[lang].onPhone.filter((text) => !shown.texts.includes(text)), [], `${where}: Das steht nicht auf dem Handy`);
}

async function assertTextsReadable(tab, lang, where) {
  const { texts: drawnOnPhone } = await ask(tab, withWords("phoneShows", lang));
  const seen = await ask(tab, "whatIsShown()");
  assertReadable({ ...seen, texts: seen.texts.filter(({ text }) => !drawnOnPhone.includes(text)) }, where);
  await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
  await tab.settle();
}

function layoutTests(onPhone) {
  for (const size of FULL_SCREEN_SIZES) {
    test(`${size.width}×${size.height}: Anmelden, Überschrift, Satz, Knopf, das Handy mit dem Anruf von Claude und Caesar mit Schild sind ohne Scrollen zusammen zu sehen und füllen das Fenster, in beiden Sprachen`, () =>
      onPhone({ ...size, ...CLAUDE_KEEPS_CALLING }, async (tab) => {
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          await chooseLanguage(tab, lang);
          await assertWholeStartInWindow(tab, lang, where);
          const foreign = await ask(tab, "foreignPoints([document.querySelector(window.scopeUnderTest), document.querySelector('header')], innerHeight)");
          assert.deepEqual(foreign, [], `${where}: Oben oder unten am Fensterrand ist etwas anderes als der Startbildschirm zu sehen`);
          await assertTextsReadable(tab, lang, where);
        }
        await tab.until("Das Bild von Caesar ist geladen", onStart(`${withWords("partsOf", "de")}.Caesar.naturalWidth > 0`));
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }

  test("320×568: Kein Text des Startbildschirms ist abgeschnitten oder verdeckt, nichts läuft seitlich über, in beiden Sprachen", () =>
    onPhone({ ...NARROW_PHONE, ...CLAUDE_KEEPS_CALLING }, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        await assertTextsReadable(tab, lang, `320×568, ${lang}`);
      }
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Bis 680 px Fensterhöhe steht der kurze Satz statt des langen, bis 520 px keiner", () =>
    onPhone({}, async (tab) => {
      const seen = { en: {}, de: {} };
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        for (const height of Object.keys(SENTENCE_BY_HEIGHT)) {
          await tab.resize({ width: PHONE.width, height: Number(height) });
          seen[lang][height] = await ask(tab, withWords("sentenceShown", lang));
        }
      }
      assert.deepEqual(seen, { en: SENTENCE_BY_HEIGHT, de: SENTENCE_BY_HEIGHT }, "Bei diesen Fensterhöhen steht der falsche Satz (long = langer, short = kurzer, none = keiner)");
    }));

  for (const [visitor, options] of Object.entries({ "Ohne JavaScript": { scripts: false }, "Mit „weniger Bewegung“": { reducedMotion: true } })) {
    test(`${visitor} ist der ganze Startbildschirm zu sehen`, () =>
      onPhone(options, (tab) => assertWholeStartInWindow(tab, "en", visitor)));
  }
}

function wordingTests(onPhone) {
  test("Es gibt genau eine sichtbare h1, sie nennt Claude, und „DE“ und „EN“ stellen den ganzen Startbildschirm ohne Neuladen um", () =>
    onPhone(CLAUDE_KEEPS_CALLING, async (tab) => {
      for (const lang of ["en", "de", "en"]) {
        await chooseLanguage(tab, lang);
        assert.deepEqual(await ask(tab, "visibleHeadlines()"), [WORDS[lang].headline]);
        const seen = await ask(tab, "whatIsShown()");
        assertOnlyLanguage(seen, lang, NAMES);
        assertNothingForbidden(seen, lang);
      }
    }));

  test("Ein Vorleseprogramm liest Überschrift, Satz und die Beschreibung des Handys je einmal, die Uhr im gezeichneten Handy nicht", () =>
    onPhone(CLAUDE_KEEPS_CALLING, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        const spoken = (await tab.readAloud("document.body")).map(({ role, name }) => ({ role, name: name.replace(/\s+/g, " ").trim() }));
        const count = (matches) => spoken.filter(matches).length;
        const { headline, long, short, phone } = WORDS[lang];
        assert.equal(count(({ role, name }) => role === "heading" && name === headline), 1, `„${headline}“ wird nicht genau einmal als Überschrift vorgelesen`);
        assert.equal(count(({ name }) => name === phone), 1, `„${phone}“ wird nicht genau einmal vorgelesen`);
        assert.equal(count(({ role, name }) => role === "StaticText" && [long, short].includes(name)), 1, `${lang}: Vorgelesen wird nicht genau ein Satz unter der Überschrift`);
        assert.equal(count(({ name }) => name === CLOCK), 0, `${lang}: Die Uhr im gezeichneten Handy wird vorgelesen`);
      }
    }));

  test("„Connect your assistant“ auf dem Startbildschirm öffnet die Karte mit Claude und dem Auftrag für eine andere KI", () =>
    onPhone({}, async (tab) => {
      const parts = await ask(tab, withWords("seenParts", "en"));
      assert.ok(parts.Knopf, "Auf dem Startbildschirm fehlt der Knopf „Connect your assistant“");
      const { left, right, top, bottom } = parts.Knopf.box;
      await tab.clickAt((left + right) / HALF, (top + bottom) / HALF);
      const card = await tab.evaluate(`document.querySelector("dialog[open]")?.innerText ?? ""`);
      for (const offered of ["Claude", "Copy prompt"]) assert.ok(card.includes(offered), `Nach dem Antippen steht keine Karte mit „${offered}“ da (gesehen: ${card})`);
    }));
}

function failing(pattern) {
  return { answer: ({ url }) => (pattern.test(new URL(url).pathname) ? NO_ANSWER : null) };
}

function appearanceTests(openTab) {
  const cases = {
    "Kommen die Bilder nie an": { neverArriving: IMAGES },
    "Kommen die Schriften nie an": { neverArriving: FONTS },
    "Schlagen Bilder und Schriften fehl": failing(IMAGES_AND_FONTS),
    "Laufen die Skripte nicht": failing(SCRIPTS),
  };
  for (const [what, { neverArriving, ...options }] of Object.entries(cases)) {
    test(`${what}, erscheint der Startbildschirm trotzdem nach spätestens 2 Sekunden`, () =>
      openTab({ ...PHONE, ...options, beforeScripts: [onStart(withWords("recordAppearance", "en"))] }, async (tab, origin) => {
        const held = neverArriving && tab.hold(neverArriving);
        await tab.cdp("Page.navigate", { url: `${origin}${HOME}` });
        await tab.until("Die Seite ist da", `location.pathname === ${JSON.stringify(HOME)} && document.readyState !== "loading"`);
        await assertStartExists(tab);
        await tab.until("Der Startbildschirm ist erschienen", "window.appearance.shownMs !== null");
        if (held) assert.ok(held.count() > 0, "Es wurde nichts zurückgehalten, der Test misst nichts");
        const { firstFrameMs, shownMs } = await tab.evaluate("window.appearance");
        assert.ok(shownMs - firstFrameMs <= LATEST_MS + SLOW_COMPUTER_MS, `Der Startbildschirm war erst nach ${Math.round(shownMs - firstFrameMs)} ms zu sehen`);
      }));
  }
}

describe("Startseite auf dem Handy: Startbildschirm", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-start-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function openTab(options, check) {
    const tab = await browser.openTab({ touch: true, ...options });
    try {
      await check(tab, server.origin);
    } finally {
      await tab.close();
    }
  }

  function onPhone({ scripts = true, ...options }, check) {
    return openTab({ ...PHONE, ...options }, async (tab) => {
      assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      if (scripts) {
        assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
        await tab.settle();
      }
      await assertStartExists(tab);
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    });
  }

  layoutTests(onPhone);
  wordingTests(onPhone);
  appearanceTests(openTab);
});
