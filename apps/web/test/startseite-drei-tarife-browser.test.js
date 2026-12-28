import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { HALF, assertAmountsFit, assertReadable, inPage, inScope, isCovered, scrollToSection } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const COMPUTER = Object.freeze({ width: 1440, height: 900 });
const PHONE = Object.freeze({ width: 390, height: 764 });
const PLANS = "#preise";
const SIZES = [
  { width: 360, height: 640 },
  { width: 390, height: 764 },
  { width: 430, height: 932 },
  { width: 740, height: 990 },
  { width: 900, height: 1043 },
  { width: 1366, height: 600 },
  { width: 1440, height: 900 },
];
const AMOUNTS = { "en-US": ["€7.99", "€14.99", "€24.99"], "de-DE": ["7,99 €", "14,99 €", "24,99 €"] };

const IN_EVERY_PLAN = {
  "en-US": "A phone number of its own for your assistant Makes calls on your assistant’s behalf Answers your calls A summary of every call",
  "de-DE": "Eigene Telefonnummer für deinen Assistenten Ruft im Auftrag deines Assistenten an Nimmt deine Anrufe an Zusammenfassung zu jedem Anruf",
};
const CARDS = {
  "en-US": [
    `Starter For a few calls a month. €7.99 a month + €2 one-time setup fee 30 minutes OF CALLS A MONTH ${IN_EVERY_PLAN["en-US"]} Choose Starter`,
    `Plus RECOMMENDED For regular calls. €14.99 a month · that’s 50 cents a day + €2 one-time setup fee 60 minutes OF CALLS A MONTH ${IN_EVERY_PLAN["en-US"]} Choose Plus`,
    `Pro For people with a lot of calls to make. €24.99 a month + €2 one-time setup fee 120 minutes OF CALLS A MONTH ${IN_EVERY_PLAN["en-US"]} Choose Pro`,
  ],
  "de-DE": [
    `Starter Für ein paar Anrufe im Monat. 7,99 € im Monat + 2 € einmalige Setup-Gebühr 30 Minuten GESPRÄCHSZEIT IM MONAT ${IN_EVERY_PLAN["de-DE"]} Starter wählen`,
    `Plus EMPFOHLEN Für alle, die regelmäßig anrufen lassen. 14,99 € im Monat · das sind 50 Cent am Tag + 2 € einmalige Setup-Gebühr 60 Minuten GESPRÄCHSZEIT IM MONAT ${IN_EVERY_PLAN["de-DE"]} Plus wählen`,
    `Pro Für alle, die viel zu telefonieren haben. 24,99 € im Monat + 2 € einmalige Setup-Gebühr 120 Minuten GESPRÄCHSZEIT IM MONAT ${IN_EVERY_PLAN["de-DE"]} Pro wählen`,
  ],
};
const TO_STARTER = Object.freeze({ text: "Choose Starter", href: `${APP}/app/bezahlen?tarif=starter` });
const TO_PLUS = Object.freeze({ text: "Choose Plus", href: `${APP}/app/bezahlen?tarif=plus` });
const TO_PRO = Object.freeze({ text: "Choose Pro", href: `${APP}/app/bezahlen?tarif=business` });

const NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND = {
  "en-US": { starter: "Starter 30 minutes €7.99 a month", plus: "Plus RECOMMENDED 60 minutes €14.99 a month", pro: "Pro 120 minutes €24.99 a month" },
  "de-DE": { starter: "Starter 30 Minuten 7,99 € im Monat", plus: "Plus EMPFOHLEN 60 Minuten 14,99 € im Monat", pro: "Pro 120 Minuten 24,99 € im Monat" },
};
const PLUS_IN_FRONT = {
  "en-US": [
    NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["en-US"].starter,
    `Plus RECOMMENDED €14.99 a month 60 minutes OF CALLS A MONTH ${IN_EVERY_PLAN["en-US"]} + €2 one-time setup fee Choose Plus`,
    NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["en-US"].pro,
  ],
  "de-DE": [
    NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["de-DE"].starter,
    `Plus EMPFOHLEN 14,99 € im Monat 60 Minuten GESPRÄCHSZEIT IM MONAT ${IN_EVERY_PLAN["de-DE"]} + 2 € einmalige Setup-Gebühr Plus wählen`,
    NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["de-DE"].pro,
  ],
};
const STARTER_IN_FRONT = [
  `Starter €7.99 a month 30 minutes OF CALLS A MONTH ${IN_EVERY_PLAN["en-US"]} + €2 one-time setup fee Choose Starter`,
  NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["en-US"].plus,
  NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["en-US"].pro,
];
const PRO_IN_FRONT = [
  NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["en-US"].starter,
  NAME_MINUTES_AND_PRICE_OF_A_CARD_BEHIND["en-US"].plus,
  `Pro €24.99 a month 120 minutes OF CALLS A MONTH ${IN_EVERY_PLAN["en-US"]} + €2 one-time setup fee Choose Pro`,
];
const MAIN_BUTTON = { "en-US": "Get a number, from €7.99", "de-DE": "Nummer holen, ab 7,99 €" };

function plans() {
  return {
    cards: inScope("article").map(shownText),
    links: inScope("a").map((link) => ({ text: shownText(link), href: link.href })),
  };
}

function reachableLinks() {
  return inScope("a")
    .filter((link) => !isCovered(link, link.getBoundingClientRect()))
    .map((link) => ({ text: shownText(link), href: link.href }));
}

function tapPlan(name) {
  const strip = inScope("label").find((label) => shownText(label).startsWith(name));
  const box = strip.getBoundingClientRect();
  const fromTop = 14;
  document.elementFromPoint(box.left + box.width / HALF, box.top + fromTop).click();
}

const ask = (tab, call, scope = PLANS) => tab.evaluate(inPage(call, { scope, functions: [plans, reachableLinks, tapPlan] }));

describe("Startseite mit drei Tarifen: Starter, Plus und Pro", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP, PUBLIC_TARIFE_VORSCHAU: "1" };
    site = buildSite("startseite-drei-tarife-", "dist", { env });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onHome({ scripts = true, ...options }, visit) {
    const tab = await browser.openTab({ ...COMPUTER, reducedMotion: true, ...options });
    try {
      assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, "Die gebaute Website hat keine Startseite");
      if (scripts) {
        const necessary = options.browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
        assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
        await tab.settle();
      }
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  const onPlansOnPhone = (options, visit) =>
    onHome({ ...PHONE, ...options }, async (tab) => {
      await scrollToSection(tab, "preise");
      await visit(tab);
    });

  for (const browserLanguage of ["en-US", "de-DE"]) {
    test(`Computer, ${browserLanguage}: Jede der drei Karten nennt für wen, Preis, Setup-Gebühr, Minuten und was drin ist`, () =>
      onHome({ browserLanguage }, async (tab) => {
        const { cards } = await ask(tab, "plans()");
        assert.deepEqual(cards, CARDS[browserLanguage]);
      }));
  }

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Computer: Jede Karte hat ihren eigenen Knopf, der mit ihrem Tarif zum Bezahlen führt`, () =>
      onHome(options, async (tab) => {
        const { links } = await ask(tab, "plans()");
        assert.deepEqual(links, [TO_STARTER, TO_PLUS, TO_PRO]);
      }));
  }

  for (const browserLanguage of ["en-US", "de-DE"]) {
    test(`Handy, ${browserLanguage}: Der empfohlene Tarif Plus liegt vorn und zeigt alles, von Starter und Pro sieht man Name und Preis`, () =>
      onHome({ ...PHONE, browserLanguage }, async (tab) => {
        const { cards } = await ask(tab, "plans()");
        assert.deepEqual(cards, PLUS_IN_FRONT[browserLanguage]);
      }));
  }

  test("Handy: Vorn liegt Plus, und nur sein Knopf zum Bezahlen ist zu erreichen", () =>
    onPlansOnPhone({}, async (tab) => {
      assert.deepEqual(await ask(tab, "reachableLinks()"), [TO_PLUS]);
    }));

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Handy: Wer Starter antippt, holt Starter nach vorn und kann ihn wählen`, () =>
      onPlansOnPhone(options, async (tab) => {
        await ask(tab, 'tapPlan("Starter")');
        await tab.settle();
        assert.deepEqual({ cards: (await ask(tab, "plans()")).cards, links: await ask(tab, "reachableLinks()") }, { cards: STARTER_IN_FRONT, links: [TO_STARTER] });
      }));
  }

  test("Handy: Wer Pro antippt, holt Pro nach vorn und kann ihn wählen", () =>
    onPlansOnPhone({}, async (tab) => {
      await ask(tab, 'tapPlan("Pro")');
      await tab.settle();
      assert.deepEqual({ cards: (await ask(tab, "plans()")).cards, links: await ask(tab, "reachableLinks()") }, { cards: PRO_IN_FRONT, links: [TO_PRO] });
    }));

  test("Handy: Wer nach Starter wieder Plus antippt, hat Plus wieder vorn", () =>
    onPlansOnPhone({}, async (tab) => {
      await ask(tab, 'tapPlan("Starter")');
      await tab.settle();
      await ask(tab, 'tapPlan("Plus")');
      await tab.settle();
      assert.deepEqual({ cards: (await ask(tab, "plans()")).cards, links: await ask(tab, "reachableLinks()") }, { cards: PLUS_IN_FRONT["en-US"], links: [TO_PLUS] });
    }));

  for (const browserLanguage of ["en-US", "de-DE"]) {
    test(`${browserLanguage}: Der Hauptknopf oben nennt den kleinsten der drei Preise`, () =>
      onHome({ browserLanguage }, async (tab) => {
        const buttons = (await ask(tab, "plans()", "#top")).links.map((link) => link.text);
        assert.ok(buttons.includes(MAIN_BUTTON[browserLanguage]), `Erwartet „${MAIN_BUTTON[browserLanguage]}“, oben stehen: ${buttons.join(" | ")}`);
      }));
  }

  for (const size of SIZES) {
    for (const browserLanguage of ["en-US", "de-DE"]) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Alle Texte der drei Tarife sind vollständig lesbar`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => assertReadable(await ask(tab, "whatIsShown()"), "Tarife")));

      test(`${size.width}×${size.height}, ${browserLanguage}: Der Betrag jedes Tarifs steht auf einer Zeile innerhalb seiner Karte`, () =>
        onHome({ ...size, browserLanguage }, (tab) =>
          assertAmountsFit(tab, { cards: `${PLANS} article`, amounts: AMOUNTS[browserLanguage], where: `${size.width}×${size.height}, ${browserLanguage}` })));
    }
  }
});
