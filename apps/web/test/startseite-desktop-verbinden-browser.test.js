import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import {
  CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED, assertClean, clickByText, findChrome, headingInWindow, isShown, serveSite, shownText, startBrowser,
} from "./neue-seite-im-browser.js";
import { DESKTOP_VERSION, assertNothingForbidden, assertOnlyLanguage, assertReadable, inPage, inScope } from "./startseite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const MCP_ADDRESS = `${APP}/mcp`;
const HOME = "/neu/";
const NOT_FOUND_PAGE = "/neu/404";
const HTTP_OK = 200;
const HALF = 2;
const PADDING_PX = 8;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const NARROWEST_WITH_HEADER_BUTTON = Object.freeze({ width: 641, height: 900 });
const WIDEST_WITHOUT_HEADER_BUTTON = Object.freeze({ width: 640, height: 900 });
const SIZES = [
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
const OPENERS = Object.freeze({ "im Kopf": HEADER, "am Schluss": DESKTOP_VERSION });
const WORDS = Object.freeze({
  en: { connect: "Connect your assistant", close: "Close", copy: "Copy prompt", copied: "Copied", marked: "Selected: copy now", price: "from €4.99 a month" },
  de: { connect: "Assistenten verbinden", close: "Schließen", copy: "Auftrag kopieren", copied: "Kopiert", marked: "Markiert: jetzt kopieren", price: "ab 4,99 € im Monat" },
});
const NOT_TRANSLATED = ["Starter", "Pro", "Claude", "ChatGPT", "→", "×"];
const PLANS_HEADING_PARTS = STRINGS.en["tarif.titel"];
const PLANS_HEADING = PLANS_HEADING_PARTS.map((part) => part.text ?? part).join("");
const SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS = `addEventListener("mousedown", (event) => {
  if (event.target.closest("button")) event.preventDefault();
}, true);`;

function named(label) {
  const candidates = inScope("a, button");
  return candidates.findLast((element) => element.getAttribute("aria-label") === label || shownText(element).startsWith(label));
}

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

function picturesOnlyInDesktopSections() {
  const addresses = (selector) => [...document.querySelectorAll(selector)].map((picture) => new URL(picture.getAttribute("src") ?? picture.getAttribute("href"), location.href).href);
  const elsewhere = addresses('[data-fassung="handy"] :is(img, image), [data-geschichte] :is(img, image)');
  return addresses('[data-fassung="desktop"] :is(img, image)').filter((address) => !elsewhere.includes(address));
}

function shownPictures() {
  return inScope("img").map((picture) => {
    picture.scrollIntoView({ block: "center", behavior: "instant" });
    return picture.src;
  });
}

const FUNCTIONS = [named, centerOf, centerOfText, cardBox, cardState, picturesOnlyInDesktopSections, shownPictures, headingInWindow];

function condition(call, scope = DESKTOP_VERSION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope = DESKTOP_VERSION) {
  return tab.evaluate(condition(call, scope));
}

async function openPage(tab, path) {
  assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
  assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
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

const WAYS = Object.freeze({ Mausklick: clickOn, Enter: enterOn });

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

function withPromptAllowedToBeShortened(seen, lang) {
  const prompt = STRINGS[lang]["vb.auftrag"];
  const texts = seen.texts.map((entry) => (entry.text === prompt ? { ...entry, outside: false, clipped: false, covered: false } : entry));
  return { ...seen, texts };
}

function textsOf(seen) {
  return seen.texts.map((entry) => entry.text);
}

function openAndCloseTests(inTab) {
  for (const [way, act] of Object.entries(WAYS)) {
    for (const where of Object.keys(OPENERS)) {
      test(`„Connect your assistant“ ${where} öffnet per ${way} die Karte mit dem Fokus darin; Escape, „Close“ und ein Klick daneben schließen sie, der Fokus kehrt zum Knopf zurück`, () =>
        inTab(LAPTOP, async (tab) => {
          await openPage(tab, HOME);
          for (const [closing, close] of Object.entries(CLOSINGS)) {
            await openCard(tab, { where, act });
            await close(tab);
            await assertCardClosed(tab, closing);
            await assertFocusBack(tab, { where, after: closing });
          }
          assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
          await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
        }));
    }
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

function choiceTests(inTab) {
  for (const { assistant, where, way } of [
    { assistant: "Claude", where: "im Kopf", way: "Mausklick" },
    { assistant: "ChatGPT", where: "am Schluss", way: "Enter" },
  ]) {
    test(`Wählt man in der Karte „${assistant}“ (geöffnet ${where}, ${way}), geht sie zu, und die Tarife stehen im Fenster`, () =>
      inTab(LAPTOP, async (tab) => {
        await openPage(tab, HOME);
        await openCard(tab, { where });
        await WAYS[way](tab, { scope: CARD, label: assistant, where: "Karte" });
        await assertCardClosed(tab, `„${assistant}“`);
        const plansSeen = condition(`headingInWindow(${JSON.stringify(PLANS_HEADING)})`);
        await tab.until("Die Überschrift der Tarife ist im Fenster zu sehen", plansSeen);
        await tab.settle();
        assert.ok(await tab.evaluate(plansSeen), "Die Seite ist von den Tarifen wieder weggesprungen");
      }));
  }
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

function placeTests(inTab) {
  test("Der Schluss nennt den Preis „from €4.99 a month“ / „ab 4,99 € im Monat“, und seine Bilder sind geladen", () =>
    inTab(LAPTOP, async (tab) => {
      await openPage(tab, HOME);
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        const texts = textsOf(await lookAt(tab, DESKTOP_VERSION));
        assert.ok(texts.some((text) => text.includes(WORDS[lang].price)), `Auf der Startseite (${lang}) steht nirgends „${WORDS[lang].price}“`);
      }
      const pictures = await ask(tab, "shownPictures()");
      assert.ok(pictures.length > 0, "Der Schluss zeigt kein Bild");
      await tab.until("Alle sichtbaren Bilder sind geladen", condition(`inScope("img").every((picture) => picture.naturalWidth > 0)`));
    }));

  test("Der Knopf steht ab 641 px im Kopf, darunter nur am Schluss, und auf /neu/404 gar nicht", () =>
    inTab(NARROWEST_WITH_HEADER_BUTTON, async (tab) => {
      const label = JSON.stringify(WORDS.en.connect);
      const shownIn = (scope) => ask(tab, `Boolean(named(${label}))`, scope);
      await openPage(tab, HOME);
      assert.ok(await shownIn(HEADER), "Bei 641 px fehlt der Knopf im Kopf der Startseite");
      await tab.resize(WIDEST_WITHOUT_HEADER_BUTTON);
      assert.equal(await shownIn(HEADER), false, "Bei 640 px steht der Knopf noch im Kopf");
      assert.ok(await shownIn(DESKTOP_VERSION), "Bei 640 px fehlt der Knopf am Schluss");
      await tab.resize(LAPTOP);
      assert.equal(await tab.open(NOT_FOUND_PAGE), HTTP_OK);
      assert.equal(await shownIn("body"), false, "Auf /neu/404 steht der Knopf auch");
    }));

  test("Bei 390 px lädt kein Bild der Desktop-Abschnitte", () =>
    inTab(PHONE, async (tab) => {
      await openPage(tab, HOME);
      const pictures = await ask(tab, "picturesOnlyInDesktopSections()");
      assert.ok(pictures.length > 0, "Die Desktop-Abschnitte haben kein eigenes Bild, der Test misst nichts");
      assert.deepEqual(tab.requests.filter((url) => pictures.includes(url)), [], "Auf dem Handy lädt die Seite Bilder, die dort niemand sieht");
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
          await openCard(tab, { lang });
          assertReadable(withPromptAllowedToBeShortened(await lookAt(tab, CARD), lang), `Karte, ${lang}`);
          await tab.press("Escape");
        }
      }));
  }

  test("„DE“ und „EN“ stellen Kopf und Karte ganz um, auch gleich nach dem Kopieren, und nichts nennt Gesprächsminuten oder Sterne", () =>
    inTab({ ...LAPTOP, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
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
      await assertCardWalk(tab);
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
    }));
}

async function assertCardWalk(tab) {
  const names = (await ask(tab, "controls()", CARD)).map(({ name }) => name);
  for (const name of ["Claude", "ChatGPT"]) assert.ok(names.some((candidate) => candidate.startsWith(name)), `In der Karte fehlt „${name}“`);
  const focusedLook = new Map();
  const restingLook = new Map();
  for (let step = 0; step <= names.length + 1; step += 1) {
    const current = await ask(tab, "focused()", CARD);
    for (const { name, look } of await ask(tab, "controls()", CARD)) (name === current?.name ? focusedLook : restingLook).set(name, look);
    await tab.press("Tab");
  }
  assert.deepEqual(names.filter((name) => !focusedLook.has(name)), [], "Mit Tab in der Karte nicht erreichbar");
  assert.deepEqual(names.filter((name) => focusedLook.get(name) === restingLook.get(name)), [], "Zeigt in der Karte den Fokus nicht");
}

describe("Startseite /neu/ am Desktop: Schluss und Karte „Assistenten verbinden“", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-verbinden-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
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

  openAndCloseTests(inTab);
  choiceTests(inTab);
  copyTests(inTab);
  placeTests(inTab);
  sharedCriteriaTests(inTab);
});
