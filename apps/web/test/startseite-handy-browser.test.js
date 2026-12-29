import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { assertAmountsFit } from "./startseite-im-browser.js";

const GATEWAY = "https://app.sundartha.com";
const CONSENT_LOG = `${GATEWAY}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const LARGE_PHONE = Object.freeze({ width: 430, height: 740 });
const SMALL_PHONE = Object.freeze({ width: 375, height: 553 });
const NARROW_PHONE = Object.freeze({ width: 320, height: 568 });

const PLANS = "document.getElementById(\"preise\")";
const PLAN_CARDS = "#preise label";
const ROUNDING_PX = 1;
const COOKIE_BUTTONS = '[role="dialog"] button';
const PLAN_NAMES = Object.freeze(["Starter", "Pro"]);
const NAMES_IN_BOTH_LANGUAGES = new Set(PLAN_NAMES);

const OFFER = {
  en: {
    starter: { price: "€4.99", button: "Choose Starter", href: `${GATEWAY}/app/bezahlen?tarif=starter` },
    pro: { price: "€19.99", button: "Choose Pro", href: `${GATEWAY}/app/bezahlen?tarif=business` },
    setupFee: "+ €2 one-time setup fee",
    perDay: "67 cents a day",
    vat: "VAT",
    abroad: "Some international destinations use several minutes per minute of talk time.",
    necessaryOnly: "Necessary only",
    title: /AI assistant/,
    fromPrice: "from €4.99 a month",
  },
  de: {
    starter: { price: "4,99 €", button: "Starter wählen", href: `${GATEWAY}/app/bezahlen?tarif=starter` },
    pro: { price: "19,99 €", button: "Pro wählen", href: `${GATEWAY}/app/bezahlen?tarif=business` },
    setupFee: "+ 2 € einmalige Setup-Gebühr",
    perDay: "67 Cent am Tag",
    vat: "Mehrwertsteuer",
    abroad: "Manche Auslandsziele verbrauchen mehrere Minuten je Gesprächsminute.",
    necessaryOnly: "Nur notwendige",
    title: /KI-Assistent/,
    fromPrice: "ab 4,99 € im Monat",
  },
};

const FORBIDDEN = Object.freeze({
  "eine Minutenzahl": /\d+\s*(\p{L}+\s+)?(\p{L}*minut|min\b)/iu,
  "eine Bewertungsnote": /\d([.,]\d)?\s*(\/|von|of|out of)\s*5\b/i,
  Sterne: /[★☆⭐]|\bstars?\b|\bsterne?n?\b/i,
});

function describePlans(section, tolerance) {
  const words = (text) => text.replace(/\s+/g, " ").trim();
  const shown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const place = (element) => {
    const box = element.getBoundingClientRect();
    const middle = (start, end) => (start + end) / [start, end].length;
    const [firstLine] = element.getClientRects();
    const center = [middle(firstLine.left, firstLine.right), middle(firstLine.top, firstLine.bottom)];
    const hit = document.elementFromPoint(...center);
    const inWindow = box.width > 0 && box.top >= -tolerance && box.left >= -tolerance && box.bottom <= innerHeight + tolerance && box.right <= innerWidth + tolerance;
    return { center, seen: inWindow && element.contains(hit), box: `${Math.round(box.top)} bis ${Math.round(box.bottom)}`, covering: hit?.cloneNode().outerHTML };
  };
  const pieces = [];
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const element = walker.currentNode.parentElement;
    const text = words(walker.currentNode.data);
    if (text && shown(element)) pieces.push({ text, ...place(element) });
  }
  return {
    text: words(section.innerText),
    pieces,
    cards: [...section.querySelectorAll('input[type="radio"]')].map((radio) => ({
      text: words(radio.labels[0].innerText),
      checked: radio.checked,
      ...place(radio.labels[0]),
    })),
    planButtons: [...section.querySelectorAll('a[href*="/app/bezahlen"]')].filter(shown).map((link) => ({ text: words(link.innerText), href: link.href, ...place(link) })),
  };
}

async function look(tab) {
  await tab.settle();
  return tab.evaluate(`(${describePlans})(${PLANS}, ${ROUNDING_PX})`);
}

async function goToPlans(tab) {
  assert.ok(await tab.evaluate(`Boolean(${PLANS}?.checkVisibility())`), "Auf dem Handy hat die Startseite keinen sichtbaren Abschnitt mit den Tarifen (Sprungziel #preise)");
  await tab.evaluate(`${PLANS}.scrollIntoView({ behavior: "instant", block: "start" })`);
  return look(tab);
}

async function clickButton(tab, scope, label) {
  const clicked = await tab.evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(scope)})].find((each) => each.checkVisibility() && each.innerText.trim() === ${JSON.stringify(label)});
    button?.click();
    return Boolean(button);
  })()`);
  assert.ok(clicked, `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
}

async function switchLanguage(tab, lang) {
  await clickButton(tab, "footer button", lang.toUpperCase());
  return goToPlans(tab);
}

function cardOf(plans, name) {
  const card = plans.cards.find(({ text }) => text.startsWith(name));
  assert.ok(card, `Keine Tarifkarte „${name}“ (gesehen: ${plans.cards.map(({ text }) => text).join(" | ")})`);
  return card;
}

function assertPrices(plans, lang) {
  const offer = OFFER[lang];
  assert.equal(plans.cards.length, PLAN_NAMES.length, "Es gibt nicht genau zwei Tarifkarten");
  for (const [name, { price }] of [["Starter", offer.starter], ["Pro", offer.pro]]) {
    const { text } = cardOf(plans, name);
    assert.ok(text.includes(price), `${name} nennt nicht den Preis „${price}“: ${text}`);
    assert.ok(text.includes(offer.setupFee), `${name} nennt nicht die Gebühr „${offer.setupFee}“: ${text}`);
  }
}

function assertChosen(plans, name, lang = "en") {
  const { button, href } = OFFER[lang][name];
  const cards = { starter: cardOf(plans, "Starter").checked, pro: cardOf(plans, "Pro").checked };
  assert.deepEqual(cards, { starter: name === "starter", pro: name === "pro" }, "Die falsche Karte ist gewählt");
  assert.deepEqual(plans.planButtons.map(({ text, href: target }) => ({ text, href: target })), [{ text: button, href }], "Der eine sichtbare Knopf passt nicht zum gewählten Tarif");
  assert.equal(plans.text.includes(OFFER[lang].perDay), name === "pro", `Der Satz „${OFFER[lang].perDay}“ gehört nur zu Pro`);
}

function assertSentenceChanged(earlier, later) {
  const known = new Set(earlier.pieces.map(({ text }) => text));
  const added = later.pieces.map(({ text }) => text).filter((text) => !known.has(text) && text !== later.planButtons[0].text);
  assert.ok(added.length > 0, "Nach der Wahl von Starter steht über dem Knopf kein eigener Satz zu Starter");
}

async function assertOnlyChosenLinkInTabOrder(tab, name) {
  await tab.evaluate(`${PLANS}.querySelector("input:checked").focus()`);
  const visited = [];
  for (const step of ["Knopf", "danach"]) {
    await tab.press("Tab");
    visited.push(await tab.evaluate(`document.activeElement.href ?? ""`));
    if (step === "Knopf") assert.equal(visited[0], OFFER.en[name].href, "Tab führt von den Karten nicht auf den Knopf des gewählten Tarifs");
  }
  assert.ok(!visited[1].includes("/app/bezahlen"), `Mit Tab ist auch der Knopf des anderen Tarifs erreichbar: ${visited[1]}`);
}

async function chooseStarterByClick(tab, plans) {
  await tab.clickAt(...cardOf(plans, "Starter").center);
  return look(tab);
}

function assertSeen(element, what) {
  assert.ok(element, `${what} fehlt`);
  assert.ok(element.seen, `${what} ist nicht ganz zu sehen (Höhe ${element.box} px, in der Mitte liegt ${element.covering})`);
}

function assertFitsWindow(plans, { lang, withVat }) {
  assertSeen(cardOf(plans, "Starter"), "Karte Starter");
  assertSeen(cardOf(plans, "Pro"), "Karte Pro");
  assertSeen(plans.planButtons[0], "Der Knopf");
  if (withVat) assertSeen(plans.pieces.find(({ text }) => text.includes(OFFER[lang].vat)), "Der Mehrwertsteuer-Satz");
  if (withVat) assertSeen(plans.pieces.find(({ text }) => text === OFFER[lang].abroad), "Der Satz zu den Auslandszielen");
}

async function assertFillsWindow(tab) {
  const outside = await tab.evaluate(`[0, innerHeight - 1].flatMap((y) => [1, innerWidth / 2, innerWidth - 2].map((x) => ({ x, y })))
    .filter(({ x, y }) => !${PLANS}.contains(document.elementFromPoint(x, y)))`);
  assert.deepEqual(outside, [], "An diesen Punkten am Fensterrand ist etwas anderes als der Tarif-Abschnitt zu sehen");
}

function assertNothingForbidden(plans, spoken) {
  const texts = [plans.text, ...spoken.map(({ name }) => name)];
  for (const [what, pattern] of Object.entries(FORBIDDEN)) {
    assert.deepEqual(texts.filter((text) => pattern.test(text)), [], `Der Tarif-Abschnitt nennt ${what}`);
  }
}

function assertSpokenOnce(spoken, lang) {
  const offer = OFFER[lang];
  const named = (role) => spoken.filter((node) => node.role === role).map(({ name }) => name);
  const radios = named("radio");
  assert.equal(radios.length, PLAN_NAMES.length, `Vorgelesen werden nicht genau zwei Tarife: ${radios.join(" | ")}`);
  for (const name of PLAN_NAMES) {
    assert.equal(radios.filter((radio) => radio.includes(name)).length, 1, `Tarif „${name}“ wird nicht genau einmal vorgelesen: ${radios.join(" | ")}`);
  }
  assert.deepEqual(named("link"), [offer.pro.button, offer.abroad], "Vorgelesen werden nicht genau der Knopf des gewählten Tarifs und der Verweis auf die Übersicht je Land");
  const texts = named("StaticText");
  for (const phrase of [offer.vat, offer.perDay]) {
    assert.equal(texts.filter((text) => text.includes(phrase)).length, 1, `„${phrase}“ wird nicht genau einmal vorgelesen`);
  }
}

function wordsIn(plans, spoken) {
  const named = spoken.filter(({ role, name }) => name && role !== "StaticText" && role !== "InlineTextBox").map(({ name }) => name);
  return [...plans.pieces.map(({ text }) => text), ...named];
}

function assertTranslated(before, now) {
  const same = now.filter((text) => before.includes(text) && !NAMES_IN_BOTH_LANGUAGES.has(text));
  assert.deepEqual(same, [], "Diese Texte sind nach dem Umschalten in der alten Sprache geblieben");
}

async function assertPageDescription(tab, lang) {
  const page = await tab.evaluate(`({ title: document.title, description: document.querySelector('meta[name="description"]').content })`);
  assert.match(page.title, OFFER[lang].title, "Der Seitentitel sagt nicht, worum es geht");
  assert.ok(page.description.includes(OFFER[lang].fromPrice), `Die Seitenbeschreibung nennt nicht „${OFFER[lang].fromPrice}“: ${page.description}`);
}

function windowSizeTests(onPhone) {
  for (const { size, withVat } of [
    { size: LARGE_PHONE, withVat: true },
    { size: PHONE, withVat: true },
    { size: SMALL_PHONE, withVat: true },
    { size: NARROW_PHONE, withVat: false },
  ]) {
    test(`${size.width}×${size.height}: Beide Karten und der Knopf sind zugleich zu sehen, in beiden Sprachen, nichts läuft seitlich über`, () =>
      onPhone(size, async (tab, plans) => {
        assertFitsWindow(plans, { lang: "en", withVat });
        if (withVat) await assertFillsWindow(tab);
        await assertClean(tab, { erlaubt: [CONSENT_LOG] });
        assertFitsWindow(await switchLanguage(tab, "de"), { lang: "de", withVat });
        if (withVat) await assertFillsWindow(tab);
        await assertClean(tab, { erlaubt: [CONSENT_LOG] });
      }));
  }
}

function amountTests(onPhone) {
  for (const size of [LARGE_PHONE, PHONE, SMALL_PHONE, NARROW_PHONE]) {
    test(`${size.width}×${size.height}: Der Betrag jedes Tarifs steht auf einer Zeile innerhalb seiner Karte, in beiden Sprachen`, () =>
      onPhone(size, async (tab) => {
        for (const lang of ["en", "de"]) {
          await switchLanguage(tab, lang);
          const { starter, pro } = OFFER[lang];
          await assertAmountsFit(tab, { cards: PLAN_CARDS, amounts: [starter.price, pro.price], where: `${size.width}×${size.height}, ${lang}` });
        }
      }));
  }
}

describe("Startseite auf dem Handy: Tarife", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-browser-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: GATEWAY } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone({ scripts = true, ...size }, check) {
    const tab = await browser.openTab({ ...PHONE, touch: true, ...size });
    try {
      assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      if (scripts) await clickButton(tab, COOKIE_BUTTONS, OFFER.en.necessaryOnly);
      await check(tab, await goToPlans(tab));
    } finally {
      await tab.close();
    }
  }

  test("Starter und Pro stehen mit Preis und Setup-Gebühr da, Pro ist vorgewählt, auf Deutsch mit deutschen Preisen", () =>
    onPhone({}, async (tab, plans) => {
      assertPrices(plans, "en");
      assertChosen(plans, "pro");
      const german = await switchLanguage(tab, "de");
      assertPrices(german, "de");
      assertChosen(german, "pro", "de");
    }));

  test("Antippen von Starter: Der eine Knopf führt mit Starter zum Bezahlen, der Knopf für Pro ist weg, auch für die Tabulatortaste", () =>
    onPhone({}, async (tab, plans) => {
      assertChosen(plans, "pro");
      await assertOnlyChosenLinkInTabOrder(tab, "pro");
      const starter = await chooseStarterByClick(tab, await goToPlans(tab));
      assertChosen(starter, "starter");
      assertSentenceChanged(plans, starter);
      await assertOnlyChosenLinkInTabOrder(tab, "starter");
    }));

  test("Pfeiltaste auf den Karten: Der Knopf führt mit Starter zum Bezahlen", () =>
    onPhone({}, async (tab) => {
      await tab.evaluate(`${PLANS}.querySelector("input:checked").focus()`);
      await tab.press("ArrowLeft");
      assertChosen(await look(tab), "starter");
    }));

  test("Ohne JavaScript stehen alle Texte auf Englisch da, und die Wahl des Tarifs ändert den Knopf", async () => {
    let withScript;
    await onPhone({}, async (tab, plans) => {
      withScript = plans.text;
    });
    await onPhone({ scripts: false }, async (tab, plans) => {
      assert.equal(await tab.evaluate(`[...document.querySelectorAll(${JSON.stringify(COOKIE_BUTTONS)})].some((each) => each.checkVisibility())`), false, "Die Cookie-Karte ist offen, also liefen die Skripte der Seite doch");
      assertPrices(plans, "en");
      assert.equal(plans.text, withScript, "Ohne JavaScript steht im Tarif-Abschnitt ein anderer Text");
      assertChosen(plans, "pro");
      const starter = await chooseStarterByClick(tab, plans);
      assertChosen(starter, "starter");
      assertSentenceChanged(plans, starter);
      await assertOnlyChosenLinkInTabOrder(tab, "starter");
    });
  });

  windowSizeTests(onPhone);
  amountTests(onPhone);

  test("„DE“ übersetzt jeden sichtbaren und vorgelesenen Text der Tarife ohne Neuladen, „EN“ stellt ihn wieder her", () =>
    onPhone({}, async (tab, plans) => {
      const english = wordsIn(plans, await tab.readAloud(PLANS));
      await assertPageDescription(tab, "en");
      const german = wordsIn(await switchLanguage(tab, "de"), await tab.readAloud(PLANS));
      assertTranslated(english, german);
      await assertPageDescription(tab, "de");
      const again = wordsIn(await switchLanguage(tab, "en"), await tab.readAloud(PLANS));
      assert.deepEqual(again, english, "Nach „EN“ steht nicht wieder der englische Text da");
    }));

  test("Ein Vorleseprogramm liest jeden Tarif einmal; nirgends stehen Minutenzahlen, Bewertungsnoten oder Sterne", () =>
    onPhone({}, async (tab, plans) => {
      const english = await tab.readAloud(PLANS);
      assertSpokenOnce(english, "en");
      assertNothingForbidden(plans, english);
      const german = await switchLanguage(tab, "de");
      const spoken = await tab.readAloud(PLANS);
      assertSpokenOnce(spoken, "de");
      assertNothingForbidden(german, spoken);
    }));

  test("Zieht man das Fenster von 390 auf 1280 px, sind die Tarife des Handys weder zu sehen noch zu hören", () =>
    onPhone({}, async (tab) => {
      await tab.evaluate(`void (window.phonePlans = ${PLANS})`);
      assertSpokenOnce(await tab.readAloud("window.phonePlans"), "en");
      await tab.resize(DESKTOP);
      assert.equal(await tab.evaluate("window.phonePlans.checkVisibility()"), false, "Bei 1280 px sind die Tarife des Handys noch zu sehen");
      assert.deepEqual(await tab.readAloud("window.phonePlans"), [], "Bei 1280 px liest ein Vorleseprogramm noch die Tarife des Handys");
    }));
});
