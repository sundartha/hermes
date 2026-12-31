import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import {
  CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED, assertClean, clickByText, FAST_ANIMATIONS, findChrome, isShown, serveSite, shownText, startBrowser, UNKNOWN_ADDRESS, statusExpectedAt,
} from "./neue-seite-im-browser.js";
import {
  DESKTOP_VERSION, SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS, assertCardWalk, assertNothingForbidden, assertOnlyLanguage, assertReadable, inPage, inScope, named,
  withPromptAllowedToBeShortened,
} from "./startseite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const MCP_ADDRESS = `${APP}/mcp`;
const HOME = "/";
const NOT_FOUND_PAGE = UNKNOWN_ADDRESS;
const HALF = 2;
const PADDING_PX = 8;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const SMALL_PHONE = Object.freeze({ width: 320, height: 568 });
const NARROWEST_WITH_HEADER_BUTTON = Object.freeze({ width: 641, height: 900 });
const WIDEST_WITHOUT_HEADER_BUTTON = Object.freeze({ width: 640, height: 900 });
const SIZES = [
  SMALL_PHONE,
  { width: 390, height: 664 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  LAPTOP,
  { width: 1366, height: 650 },
  { width: 1920, height: 1080 },
  NARROWEST_WITH_HEADER_BUTTON,
  { width: 844, height: 390 },
];

const HEADER = "header";
const CARD = "dialog[open]";
const CLOSING = `${DESKTOP_VERSION} .schluss`;
const OPENERS = Object.freeze({
  "im Kopf": HEADER,
  "im Startbild": `${DESKTOP_VERSION} .start`,
  "am Schluss": `${DESKTOP_VERSION} > :last-child`,
});
const WORDS = Object.freeze({
  en: { connect: "Connect your assistant", close: "Close", copy: "Copy prompt", copied: "Copied", marked: "Selected: copy now", price: "from €7.99 a month · cancel any month" },
  de: { connect: "Assistenten verbinden", close: "Schließen", copy: "Auftrag kopieren", copied: "Kopiert", marked: "Markiert: jetzt kopieren", price: "ab 7,99 € im Monat · monatlich kündbar" },
});
const FORMER_BUTTON_TEXT = /get a number|nummer holen/iu;
const NOT_TRANSLATED = ["Starter", "Pro", "Claude", "→", "×"];

function centerOf(label) {
  const element = named(label);
  if (!element) return null;
  element.scrollIntoView({ block: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

function centerOfText(wording) {
  const box = inScope("*").findLast((element) => shownText(element) === wording).getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

function cardBox() {
  const { left, top, height } = document.querySelector("dialog[open]").getBoundingClientRect();
  return { left, middle: top + height / HALF };
}

function cardState() {
  const card = document.querySelector("dialog[open]");
  return { open: isShown(card), focusInside: Boolean(card?.contains(document.activeElement)) };
}

function desktopPictures() {
  return [...document.querySelectorAll('[data-fassung="desktop"] img')].map((picture) => picture.src);
}

function picturesInWindow() {
  return [...document.images].filter((picture) => {
    const { top, bottom, width } = picture.getBoundingClientRect();
    return width > 0 && bottom > 0 && top < innerHeight;
  }).map((picture) => picture.src);
}

function shownPictures() {
  return inScope("img").map((picture) => {
    picture.scrollIntoView({ block: "center", behavior: "instant" });
    return picture.src;
  });
}

const FUNCTIONS = [named, centerOf, centerOfText, cardBox, cardState, desktopPictures, picturesInWindow, shownPictures];

function condition(call, scope = DESKTOP_VERSION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope = DESKTOP_VERSION) {
  return tab.evaluate(condition(call, scope));
}

async function openPage(tab, path) {
  assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
  assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
  await tab.settle();
}

async function chooseLanguage(tab, lang) {
  assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
  await tab.settle();
}

async function clickOn(tab, { scope, label, where }) {
  const spot = await ask(tab, `centerOf(${JSON.stringify(label)})`, scope);
  assert.ok(spot, `${where}: kein sichtbarer Knopf oder Verweis „${label}“`);
  await tab.clickAt(spot.left, spot.top);
}

async function enterOn(tab, { scope, label, where }) {
  const found = await ask(tab, `(named(${JSON.stringify(label)})?.focus(), Boolean(named(${JSON.stringify(label)})))`, scope);
  assert.ok(found, `${where}: kein sichtbarer Knopf oder Verweis „${label}“`);
  await tab.press("Enter");
}

async function assertCardOpen(tab, after) {
  await tab.until(`${after}: Die Karte „Assistenten verbinden“ ist offen`, condition("cardState().open"));
  const { focusInside } = await ask(tab, "cardState()");
  assert.ok(focusInside, `${after}: Der Fokus liegt nicht in der Karte`);
}

async function openCard(tab, { where = "im Kopf", act = clickOn, lang = "en" } = {}) {
  await act(tab, { scope: OPENERS[where], label: WORDS[lang].connect, where });
  await assertCardOpen(tab, `Knopf ${where}`);
}

async function clickBeside(tab) {
  const { left, middle } = await ask(tab, "cardBox()");
  assert.ok(left > PADDING_PX, "Neben der Karte ist kein Platz zum Klicken");
  await tab.clickAt(left / HALF, middle);
}

const CLOSINGS = Object.freeze({
  Escape: (tab) => tab.press("Escape"),
  "„Close“": (tab) => clickOn(tab, { scope: CARD, label: WORDS.en.close, where: "Karte" }),
  "ein Klick daneben": clickBeside,
});

async function assertCardClosed(tab, after) {
  await tab.until(`${after}: Die Karte ist zu`, condition("!cardState().open"));
}

async function assertFocusBack(tab, { where, after }) {
  const back = await ask(tab, `document.activeElement === named(${JSON.stringify(WORDS.en.connect)})`, OPENERS[where]);
  assert.ok(back, `${after}: Der Fokus ist nicht zurück auf dem Knopf ${where}`);
}

function lookAt(tab, scope) {
  return ask(tab, "whatIsShown()", scope);
}

function textsOf(seen) {
  return seen.texts.map((entry) => entry.text);
}

async function assertOpensAndCloses(tab, { where, act, closing }) {
  await openCard(tab, { where, act });
  await CLOSINGS[closing](tab);
  await assertCardClosed(tab, closing);
  await assertFocusBack(tab, { where, after: closing });
}

function openAndCloseTests(inTab) {
  for (const where of Object.keys(OPENERS)) {
    test(`„Connect your assistant“ ${where} öffnet per Mausklick die Karte mit dem Fokus darin; Escape, „Close“ und ein Klick daneben schließen sie, der Fokus kehrt zum Knopf zurück`, () =>
      inTab(LAPTOP, async (tab) => {
        await openPage(tab, HOME);
        for (const closing of Object.keys(CLOSINGS)) await assertOpensAndCloses(tab, { where, act: clickOn, closing });
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));

    test(`„Connect your assistant“ ${where} öffnet per Enter die Karte mit dem Fokus darin; Escape schließt sie, der Fokus kehrt zum Knopf zurück`, () =>
      inTab(LAPTOP, async (tab) => {
        await openPage(tab, HOME);
        await assertOpensAndCloses(tab, { where, act: enterOn, closing: "Escape" });
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      }));
  }

  for (const lang of ["en", "de"]) {
    test(`Am Handy (320×568) öffnet „${WORDS[lang].connect}“ im Startbild die Karte`, () =>
      inTab(SMALL_PHONE, async (tab) => {
        await openPage(tab, HOME);
        await chooseLanguage(tab, lang);
        await openCard(tab, { where: "im Startbild", lang });
      }));
  }

  test("Der Fokus kehrt auch dann zum Knopf zurück, wenn der Browser angeklickten Knöpfen keinen Fokus gibt (wie Safari)", () =>
    inTab({ ...LAPTOP, beforeScripts: [SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS] }, async (tab) => {
      await openPage(tab, HOME);
      await openCard(tab);
      await tab.press("Escape");
      await assertCardClosed(tab, "Escape");
      await assertFocusBack(tab, { where: "im Kopf", after: "Escape" });
    }));

  test("Ein Klick auf den freien Rand innerhalb der Karte schließt sie nicht", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME);
      await openCard(tab);
      const { left, middle } = await ask(tab, "cardBox()");
      await tab.clickAt(left + PADDING_PX, middle);
      assert.ok((await ask(tab, "cardState()")).open, "Die Karte ging zu, obwohl man in sie hineingeklickt hat");
    }));

  test("Markiert man Text in der Karte mit der Maus und lässt erst neben ihr los, bleibt sie offen", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME);
      await openCard(tab);
      const { left, middle } = await ask(tab, "cardBox()");
      const text = await ask(tab, `centerOfText(${JSON.stringify(STRINGS.en["vb.titel"])})`, CARD);
      await tab.drag(text, { left: left / HALF, top: middle });
      await tab.settle();
      assert.ok((await ask(tab, "cardState()")).open, "Die Karte ging beim Markieren zu");
      assert.notEqual(await tab.evaluate("String(getSelection())"), "", "Die Maus hat nichts markiert, der Test misst nichts");
    }));
}

async function copyPrompt(tab, { lang, answer }) {
  await openCard(tab, { lang });
  await tab.until(`Die Karte bietet „${WORDS[lang].copy}“ an`, condition(`Boolean(named(${JSON.stringify(WORDS[lang].copy)}))`, CARD));
  await clickOn(tab, { scope: CARD, label: WORDS[lang].copy, where: "Karte" });
  await tab.until(`Die Karte sagt „${answer}“`, condition(`visibleTexts().some(({ text }) => text === ${JSON.stringify(answer)})`, CARD));
}

function copyTests(inTab) {
  for (const [browser, clipboard] of [["", CLIPBOARD_ALLOWED], [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING]]) {
    test(`„Copy prompt“ legt den ganzen Auftrag in der gewählten Sprache in die Zwischenablage und sagt „Copied“${browser}`, () =>
      inTab({ ...LAPTOP, beforeScripts: [clipboard] }, async (tab) => {
        await tab.uhr.anhalten();
        await openPage(tab, HOME);
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await tab.evaluate("void (window.__kopiert.length = 0)");
          await copyPrompt(tab, { lang, answer: WORDS[lang].copied });
          const copied = await tab.evaluate("window.__kopiert");
          assert.deepEqual(copied, [STRINGS[lang]["vb.auftrag"]], `Auf „${lang}“ liegt etwas anderes als der Auftrag in der Zwischenablage`);
          assert.ok(copied[0].includes(MCP_ADDRESS), `Der Auftrag nennt die Adresse ${MCP_ADDRESS} nicht: ${copied[0]}`);
          await tab.press("Escape");
        }
      }));
  }

  test("Verweigert der Browser das Kopieren, ist der ganze Auftrag zu lesen und markiert, und „Selected: copy now“ steht da statt „Copied“", () =>
    inTab({ ...LAPTOP, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openPage(tab, HOME);
      await copyPrompt(tab, { lang: "en", answer: WORDS.en.marked });
      const marked = await tab.evaluate(`String(getSelection()).replace(/\\s+/g, " ").trim()`);
      assert.equal(marked, STRINGS.en["vb.auftrag"], "Markiert ist nicht genau der Auftrag");
      const seen = await lookAt(tab, CARD);
      assert.ok(!textsOf(seen).includes(WORDS.en.copied), "Die Karte sagt „Copied“, obwohl nichts kopiert wurde");
      assertReadable(seen, "Karte mit markiertem Auftrag");
    }));
}

function placeTests({ inTab, onShared }) {
  for (const lang of ["en", "de"]) {
    onShared(`Der Schluss nennt den Preis „${WORDS[lang].price}“`, { ...LAPTOP, lang }, async (tab) => {
      const texts = textsOf(await lookAt(tab, CLOSING));
      assert.ok(texts.includes(WORDS[lang].price), `Erwartet im Schluss (${lang}) „${WORDS[lang].price}“, dort steht: ${texts.join(" | ")}`);
    });

    onShared(`Im Schluss gibt es nur einen Knopf und keinen Verweis daneben: „${WORDS[lang].connect}“`, { ...LAPTOP, lang }, async (tab) => {
      const names = (await ask(tab, "controls()", CLOSING)).map(({ name }) => name);
      assert.deepEqual(names, [WORDS[lang].connect]);
    });

    onShared(`Nirgends auf der Startseite (${lang}) steht noch „Get a number“ oder „Nummer holen“`, { ...LAPTOP, lang }, async (tab) => {
      const texts = await ask(tab, `inScope("a, button, h1, h2, h3, p, li").map(shownText)`, "body");
      assert.ok(texts.includes(WORDS[lang].connect), `Die Seite ist nicht auf „${lang}“, der Test misst nichts`);
      assert.deepEqual(texts.filter((text) => FORMER_BUTTON_TEXT.test(text)), []);
    });
  }

  onShared("Die Bilder im Schluss sind geladen", { ...LAPTOP, lang: "en" }, async (tab) => {
    const pictures = await ask(tab, "shownPictures()", CLOSING);
    assert.ok(pictures.length > 0, "Der Schluss zeigt kein Bild");
    await tab.until("Alle Bilder im Schluss sind geladen", condition(`inScope("img").every((picture) => picture.naturalWidth > 0)`, CLOSING));
  });

  test("Der Knopf steht ab 641 px im Kopf, darunter nur auf der Seite selbst, und auf der Seite für unbekannte Adressen gar nicht", () =>
    inTab(NARROWEST_WITH_HEADER_BUTTON, async (tab) => {
      const label = JSON.stringify(WORDS.en.connect);
      const shownIn = (scope) => ask(tab, `Boolean(named(${label}))`, scope);
      await openPage(tab, HOME);
      assert.ok(await shownIn(HEADER), "Bei 641 px fehlt der Knopf im Kopf der Startseite");
      await tab.resize(WIDEST_WITHOUT_HEADER_BUTTON);
      assert.equal(await shownIn(HEADER), false, "Bei 640 px steht der Knopf noch im Kopf");
      assert.ok(await shownIn(DESKTOP_VERSION), "Bei 640 px fehlt der Knopf auf der Seite");
      await tab.resize(LAPTOP);
      assert.equal(await tab.open(NOT_FOUND_PAGE), statusExpectedAt(NOT_FOUND_PAGE));
      assert.equal(await shownIn("body"), false, "Auf der Seite für unbekannte Adressen steht der Knopf auch");
    }));
}

function sharedCriteriaTests(inTab) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Kopf und Karte sind auf Englisch und Deutsch vollständig lesbar`, () =>
      inTab(size, async (tab) => {
        await openPage(tab, HOME);
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          assertReadable(await lookAt(tab, HEADER), `Kopf, ${lang}`);
          await openCard(tab, { lang, where: size.width >= NARROWEST_WITH_HEADER_BUTTON.width ? "im Kopf" : "am Schluss" });
          assertReadable(withPromptAllowedToBeShortened(await lookAt(tab, CARD), lang), `Karte, ${lang}`);
          await tab.press("Escape");
        }
      }));
  }

  test("„DE“ und „EN“ stellen Kopf und Karte ganz um, auch gleich nach dem Kopieren, und nichts nennt Gesprächsminuten oder Sterne", () =>
    inTab({ ...LAPTOP, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await tab.uhr.anhalten();
      await openPage(tab, HOME);
      await copyPrompt(tab, { lang: "en", answer: WORDS.en.copied });
      await tab.press("Escape");
      for (const lang of ["de", "en"]) {
        await chooseLanguage(tab, lang);
        await openCard(tab, { lang });
        for (const scope of [HEADER, CARD]) {
          const seen = await lookAt(tab, scope);
          assertOnlyLanguage(seen, lang, NOT_TRANSLATED);
          assertNothingForbidden(seen, lang);
        }
        await tab.press("Escape");
      }
    }));

  test("Mit „weniger Bewegung“ und nur mit der Tastatur: Tab erreicht den Knopf im Kopf und alles in der Karte, zeigt den Fokus, und nichts bewegt sich", () =>
    inTab({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      await openPage(tab, HOME);
      const atRest = (await ask(tab, "controls()", HEADER)).find(({ name }) => name === WORDS.en.connect);
      assert.ok(atRest, `Im Kopf fehlt „${WORDS.en.connect}“`);
      await ask(tab, `void document.querySelector("header a").focus()`);
      const headerStops = [];
      while (headerStops.at(-1)?.name !== WORDS.en.connect) {
        await tab.press("Tab");
        const stop = await ask(tab, "focused()", HEADER);
        assert.ok(stop?.inside, `Tab erreicht „${WORDS.en.connect}“ im Kopf nicht`);
        headerStops.push(stop);
      }
      assert.notEqual(headerStops.at(-1).look, atRest.look, "Der Knopf im Kopf zeigt den Fokus nicht");

      await tab.press("Enter");
      await assertCardOpen(tab, "Enter");
      await assertCardWalk(tab, (call) => ask(tab, call, CARD));
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
    }));
}

describe("Startseite am Desktop: Schluss und Karte „Assistenten verbinden“", { skip: SKIP }, () => {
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

  const { onShared, describePages } = sharedPages(async ({ lang, ...size }) => {
    const tab = await browser.openTab({ ...size, ...FAST_ANIMATIONS });
    await openPage(tab, HOME);
    await chooseLanguage(tab, lang);
    return tab;
  });

  async function inTab(options, visit) {
    const tab = await browser.openTab({ ...options, ...FAST_ANIMATIONS });
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  openAndCloseTests(inTab);
  copyTests(inTab);
  placeTests({ inTab, onShared });
  sharedCriteriaTests(inTab);
  describePages();
});
