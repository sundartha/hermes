import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { assertAmountsFit, assertReadable, inPage, inScope } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const HALF = 2;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 844 });
const PHONES = [{ width: 320, height: 568 }, { width: 390, height: 664 }, { width: 430, height: 932 }];
const NARROW_WINDOW = Object.freeze({ width: 560, height: 800 });
const PLANS = "#preise";
const AMOUNTS = { "en-US": ["€4.99", "€19.99"], "de-DE": ["4,99 €", "19,99 €"] };

const CARDS = {
  "en-US": [
    { text: "Starter €4.99 a month + €2 one-time setup fee 30 minutes of calls a month", chosen: false },
    { text: "Pro RECOMMENDED €19.99 a month + €2 one-time setup fee 120 minutes of calls a month", chosen: true },
  ],
  "de-DE": [
    { text: "Starter 4,99 € im Monat + 2 € einmalige Setup-Gebühr 30 Gesprächsminuten im Monat", chosen: false },
    { text: "Pro EMPFOHLEN 19,99 € im Monat + 2 € einmalige Setup-Gebühr 120 Gesprächsminuten im Monat", chosen: true },
  ],
};
const NOTES = {
  "en-US": ["Out of minutes? Hermes pauses until your next billing month. You never pay extra.", "All prices include VAT."],
  "de-DE": ["Minuten aufgebraucht? Hermes pausiert bis zum nächsten Abrechnungsmonat. Extra kostet es nie.", "Alle Preise inklusive Mehrwertsteuer."],
};
const TO_PRO = Object.freeze({ text: "Choose Pro", href: `${APP}/app/bezahlen?tarif=business` });
const TO_STARTER = Object.freeze({ text: "Choose Starter", href: `${APP}/app/bezahlen?tarif=starter` });
const ABOUT_PRO = "For anyone who never wants to wait on hold again. That’s 67 cents a day.";
const ABOUT_STARTER = "For anyone who never wants to miss a call again.";

function planChoice() {
  return {
    cards: inScope("label").map((card) => ({ text: shownText(card), chosen: card.control.checked })),
    links: inScope("a").map((link) => ({ text: shownText(link), href: link.href })),
    sentences: inScope("p").map(shownText),
  };
}

function middleOfCard(index) {
  const card = inScope("label")[index];
  card.scrollIntoView({ block: "center", behavior: "instant" });
  const box = card.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

const ask = (tab, call) => tab.evaluate(inPage(call, { scope: PLANS, functions: [planChoice, middleOfCard] }));

async function tapStarter(tab) {
  const { left, top } = await ask(tab, "middleOfCard(0)");
  await tab.clickAt(left, top);
}

async function assertOffers(tab, { link, sentence }) {
  const { links, sentences } = await ask(tab, "planChoice()");
  assert.deepEqual({ links, sentence: sentences[0] }, { links: [link], sentence });
}

describe("Startseite am Handy: Man wählt zwischen Starter und Pro", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-tarife-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onHome({ scripts = true, ...options }, visit) {
    const tab = await browser.openTab({ ...PHONE, reducedMotion: true, ...options });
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

  for (const browserLanguage of ["en-US", "de-DE"]) {
    test(`${browserLanguage}: Beide Karten nennen Preis, Setup-Gebühr und Minuten, Pro ist vorgewählt, darunter steht, was nach den Minuten passiert`, () =>
      onHome({ browserLanguage }, async (tab) => {
        const { cards, sentences } = await ask(tab, "planChoice()");
        assert.deepEqual({ cards, notes: sentences.slice(1) }, { cards: CARDS[browserLanguage], notes: NOTES[browserLanguage] });
      }));
  }

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Tippt man auf Starter, führt der eine Knopf mit Starter statt mit Pro zum Bezahlen`, () =>
      onHome(options, async (tab) => {
        await assertOffers(tab, { link: TO_PRO, sentence: ABOUT_PRO });
        await tapStarter(tab);
        await assertOffers(tab, { link: TO_STARTER, sentence: ABOUT_STARTER });
      }));
  }

  test("Mit der Pfeiltaste wählt man Starter, und Tab führt danach auf dessen Knopf", () =>
    onHome({}, async (tab) => {
      await ask(tab, `document.querySelector("${PLANS} input:checked").focus()`);
      await tab.press("ArrowLeft");
      await tab.press("Tab");
      assert.equal(await tab.evaluate("document.activeElement.href"), TO_STARTER.href);
    }));

  test("Ein Vorleseprogramm liest jeden Tarif einmal und nur den Knopf des gewählten", () =>
    onHome({}, async (tab) => {
      const spoken = await tab.readAloud(`document.querySelector("${PLANS}")`);
      const named = (role) => spoken.filter((node) => node.role === role).map(({ name }) => name.split(" ")[0]);
      assert.deepEqual({ plans: named("radio"), links: named("link").length }, { plans: ["Starter", "Pro"], links: 1 });
    }));

  for (const size of PHONES) {
    for (const browserLanguage of ["en-US", "de-DE"]) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Alle Texte der Tarife sind vollständig lesbar, mit Pro und mit Starter`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assertReadable(await ask(tab, "whatIsShown()"), "Pro gewählt");
          await tapStarter(tab);
          assertReadable(await ask(tab, "whatIsShown()"), "Starter gewählt");
        }));
    }
  }

  for (const size of PHONES) {
    for (const browserLanguage of ["en-US", "de-DE"]) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Der Betrag jedes Tarifs steht auf einer Zeile innerhalb seiner Karte`, () =>
        onHome({ ...size, browserLanguage }, (tab) =>
          assertAmountsFit(tab, { cards: `${PLANS} label`, amounts: AMOUNTS[browserLanguage], where: `${size.width}×${size.height}, ${browserLanguage}` })));
    }
  }

  test("In einem 560 px breiten Fenster haben Starter und Pro wie am Computer je einen eigenen Knopf, alles ist lesbar", () =>
    onHome(NARROW_WINDOW, async (tab) => {
      const { cards, links } = await ask(tab, "planChoice()");
      assert.deepEqual({ cards, links }, { cards: [], links: [TO_STARTER, TO_PRO] });
      assertReadable(await ask(tab, "whatIsShown()"), "560 px breit");
    }));
});
