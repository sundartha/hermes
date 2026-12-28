import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { assertAmountsFit, assertReadable, inPage, inScope } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 844 });
const PHONES = [{ width: 320, height: 568 }, { width: 390, height: 664 }, { width: 430, height: 932 }];
const PLANS = "#preise";
const AMOUNTS = { "en-US": ["€4.99", "€19.99"], "de-DE": ["4,99 €", "19,99 €"] };

const CARDS = {
  "en-US": [
    "Starter For anyone who never wants to miss a call again. €4.99 a month + €2 one-time setup fee 30 minutes of calls a month A phone number of its own for your assistant Makes calls on your assistant’s behalf Answers your calls A summary of every call Choose Starter",
    "Pro RECOMMENDED For anyone who never wants to wait on hold again. €19.99 a month · that’s 67 cents a day + €2 one-time setup fee 120 minutes of calls a month Everything in Starter Choose Pro",
  ],
  "de-DE": [
    "Starter Für alle, die keinen Anruf mehr verpassen wollen. 4,99 € im Monat + 2 € einmalige Setup-Gebühr 30 Gesprächsminuten im Monat Eigene Telefonnummer für deinen Assistenten Ruft im Auftrag deines Assistenten an Nimmt deine Anrufe an Zusammenfassung zu jedem Anruf Starter wählen",
    "Pro EMPFOHLEN Für alle, die nie wieder in einer Warteschleife hängen wollen. 19,99 € im Monat · das sind 67 Cent am Tag + 2 € einmalige Setup-Gebühr 120 Gesprächsminuten im Monat Alles aus Starter Pro wählen",
  ],
};
const NOTES = {
  "en-US": ["All prices include VAT.", "Out of minutes? Hermes pauses until your next billing month. You never pay extra."],
  "de-DE": ["Alle Preise inklusive Mehrwertsteuer.", "Minuten aufgebraucht? Hermes pausiert bis zum nächsten Abrechnungsmonat. Extra kostet es nie."],
};
const TO_PRO = Object.freeze({ text: "Choose Pro", href: `${APP}/app/bezahlen?tarif=business` });
const TO_STARTER = Object.freeze({ text: "Choose Starter", href: `${APP}/app/bezahlen?tarif=starter` });

function plans() {
  return {
    cards: inScope("article").map(shownText),
    links: inScope("a").map((link) => ({ text: shownText(link), href: link.href })),
    notes: inScope("p").filter((note) => !note.closest("article")).map(shownText),
  };
}

const ask = (tab, call) => tab.evaluate(inPage(call, { scope: PLANS, functions: [plans] }));

describe("Startseite am Handy: Starter und Pro stehen wie am Computer auf zwei Karten", { skip: SKIP }, () => {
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
    test(`${browserLanguage}: Beide Karten nennen für wen, Preis, Setup-Gebühr, Minuten und was drin ist, darunter steht, was nach den Minuten passiert`, () =>
      onHome({ browserLanguage }, async (tab) => {
        const { cards, notes } = await ask(tab, "plans()");
        assert.deepEqual({ cards, notes }, { cards: CARDS[browserLanguage], notes: NOTES[browserLanguage] });
      }));
  }

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Jede Karte hat ihren eigenen Knopf, der mit ihrem Tarif zum Bezahlen führt`, () =>
      onHome(options, async (tab) => {
        const { links } = await ask(tab, "plans()");
        assert.deepEqual(links, [TO_STARTER, TO_PRO]);
      }));
  }

  for (const size of PHONES) {
    for (const browserLanguage of ["en-US", "de-DE"]) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Alle Texte der Tarife sind vollständig lesbar`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => assertReadable(await ask(tab, "whatIsShown()"), "Tarife")));
    }
  }

  for (const size of PHONES) {
    for (const browserLanguage of ["en-US", "de-DE"]) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Der Betrag jedes Tarifs steht auf einer Zeile innerhalb seiner Karte`, () =>
        onHome({ ...size, browserLanguage }, (tab) =>
          assertAmountsFit(tab, { cards: `${PLANS} article`, amounts: AMOUNTS[browserLanguage], where: `${size.width}×${size.height}, ${browserLanguage}` })));
    }
  }
});
