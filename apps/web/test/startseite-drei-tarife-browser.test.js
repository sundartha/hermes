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
const AMOUNTS = { "en-US": ["€9.99", "€19.99", "€36.99"], "de-DE": ["9,99 €", "19,99 €", "36,99 €"] };

const IN_EVERY_PLAN = {
  "en-US": ["A phone number of its own, usually US (+1)", "Makes calls for you and answers yours", "A summary of every call", "For Claude, ChatGPT and other AI assistants"],
  "de-DE": ["Eigene Telefonnummer, zurzeit meist US (+1)", "Ruft für dich an und nimmt deine Anrufe an", "Zusammenfassung zu jedem Anruf", "Für Claude, ChatGPT und andere KI-Assistenten"],
};
const DEVICES = [
  ["Computer", {}],
  ["Handy", PHONE],
];
const SMALL_PRINT = {
  "en-US": ["With any plan: + €2 one-time setup fee", "Out of minutes? Hermes pauses until your next billing month. You only pay extra if you add minutes yourself.", "Minutes count for incoming and outgoing calls. All prices include VAT. Some destinations use several minutes per minute of talk time."],
  "de-DE": [
    "Bei jedem Tarif: + 2 € einmalige Setup-Gebühr",
    "Minuten aufgebraucht? Hermes pausiert bis zum nächsten Abrechnungsmonat. Extra kostet es nur, wenn du Minuten dazubuchst.",
    "Die Minuten zählen für ein- und ausgehende Anrufe. Alle Preise inklusive Mehrwertsteuer. Manche Ziele verbrauchen mehrere Minuten je Gesprächsminute.",
  ],
};
const HOURGLASS = {
  "en-US": { starter: "25 minutes STARTER €9.99 a month", plus: "60 minutes PLUS RECOMMENDED €19.99 a month", pro: "120 minutes PRO €36.99 a month" },
  "de-DE": { starter: "25 Minuten STARTER 9,99 € im Monat", plus: "60 Minuten PLUS EMPFOHLEN 19,99 € im Monat", pro: "120 Minuten PRO 36,99 € im Monat" },
};
const BUYING = {
  "en-US": {
    starter: "Choose Starter",
    plus: "Choose Plus",
    pro: "Choose Pro",
  },
  "de-DE": {
    starter: "Starter wählen",
    plus: "Plus wählen",
    pro: "Pro wählen",
  },
};
const withButton = (lang, plan) => `${HOURGLASS[lang][plan]} ${BUYING[lang][plan]}`;
const ALL_WITH_BUTTON = {
  "en-US": [withButton("en-US", "starter"), withButton("en-US", "plus"), withButton("en-US", "pro")],
  "de-DE": [withButton("de-DE", "starter"), withButton("de-DE", "plus"), withButton("de-DE", "pro")],
};
const TO_STARTER = Object.freeze({ text: "Choose Starter", href: `${APP}/app/bezahlen?tarif=starter` });
const TO_PLUS = Object.freeze({ text: "Choose Plus", href: `${APP}/app/bezahlen?tarif=plus` });
const TO_PRO = Object.freeze({ text: "Choose Pro", href: `${APP}/app/bezahlen?tarif=business` });

const PLUS_CHOSEN = {
  "en-US": [HOURGLASS["en-US"].starter, withButton("en-US", "plus"), HOURGLASS["en-US"].pro],
  "de-DE": [HOURGLASS["de-DE"].starter, withButton("de-DE", "plus"), HOURGLASS["de-DE"].pro],
};
const STARTER_CHOSEN = [withButton("en-US", "starter"), HOURGLASS["en-US"].plus, HOURGLASS["en-US"].pro];
const PRO_CHOSEN = [HOURGLASS["en-US"].starter, HOURGLASS["en-US"].plus, withButton("en-US", "pro")];
const MAIN_BUTTON = { "en-US": "Get a number, from €9.99", "de-DE": "Nummer holen, ab 9,99 €" };

function plans() {
  return {
    hourglasses: inScope("label").map((label) => `${shownText(label)} ${shownText(label.nextElementSibling)}`.trim()),
    inEveryPlan: inScope("li").map(shownText),
    smallPrint: inScope("p")
      .filter((line) => line.matches(".uhr-setup, .tarif-aufgebraucht, .sub"))
      .map(shownText),
    links: inScope(`a:not([href="/minutenverbrauch"])`).map((link) => ({ text: shownText(link), href: link.href })),
  };
}

function reachableLinks() {
  return inScope(`a:not([href="/minutenverbrauch"])`)
    .filter((link) => !isCovered(link, link.getBoundingClientRect()))
    .map((link) => ({ text: shownText(link), href: link.href }));
}

function tapHourglass(name) {
  const hourglass = inScope("label").find((label) => shownText(label).includes(name));
  const box = hourglass.getBoundingClientRect();
  document.elementFromPoint(box.left + box.width / HALF, box.top + box.height / HALF).dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

const ask = (tab, call, scope = PLANS) => tab.evaluate(inPage(call, { scope, functions: [plans, reachableLinks, tapHourglass] }));

async function afterTapping(tab, names) {
  for (const name of names) {
    await ask(tab, `tapHourglass(${JSON.stringify(name)})`);
    await tab.settle();
  }
  return { hourglasses: (await ask(tab, "plans()")).hourglasses, links: await ask(tab, "reachableLinks()") };
}

describe("Startseite mit drei Tarifen: Starter, Plus und Pro", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP };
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
    test(`Computer, ${browserLanguage}: Unter jeder der drei Sanduhren stehen Minuten, Name, Preis, Knopf und Setup-Gebühr`, () =>
      onHome({ browserLanguage }, async (tab) => {
        const { hourglasses } = await ask(tab, "plans()");
        assert.deepEqual(hourglasses, ALL_WITH_BUTTON[browserLanguage]);
      }));

    for (const [device, screen] of DEVICES)
      test(`${device}, ${browserLanguage}: Was in allen drei Tarifen steckt, steht genau einmal da`, () =>
        onHome({ ...screen, browserLanguage }, async (tab) => {
          const { inEveryPlan } = await ask(tab, "plans()");
          assert.deepEqual(inEveryPlan, IN_EVERY_PLAN[browserLanguage]);
        }));

    test(`Computer, ${browserLanguage}: Unter den Tarifen steht, dass Minuten ein- und ausgehend zählen, extra nur kostet, was man selbst dazubucht, und die Preise die Mehrwertsteuer enthalten`, () =>
      onHome({ browserLanguage }, async (tab) => {
        const { smallPrint } = await ask(tab, "plans()");
        assert.deepEqual(smallPrint, SMALL_PRINT[browserLanguage]);
      }));
  }

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Computer: Jede Sanduhr hat ihren eigenen Knopf, der mit ihrem Tarif zum Bezahlen führt`, () =>
      onHome(options, async (tab) => {
        const { links } = await ask(tab, "plans()");
        assert.deepEqual(links, [TO_STARTER, TO_PLUS, TO_PRO]);
      }));
  }

  test("Handy: Gewählt ist Plus, und nur sein Knopf zum Bezahlen ist zu erreichen", () =>
    onPlansOnPhone({}, async (tab) => {
      assert.deepEqual(await ask(tab, "reachableLinks()"), [TO_PLUS]);
    }));

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    test(`${visitor}Handy: Wer die Sanduhr von Starter antippt, bekommt den Knopf für Starter`, () =>
      onPlansOnPhone(options, async (tab) => {
        assert.deepEqual(await afterTapping(tab, ["STARTER"]), { hourglasses: STARTER_CHOSEN, links: [TO_STARTER] });
      }));
  }

  test("Handy: Wer die Sanduhr von Pro antippt, bekommt den Knopf für Pro", () =>
    onPlansOnPhone({}, async (tab) => {
      assert.deepEqual(await afterTapping(tab, ["PRO"]), { hourglasses: PRO_CHOSEN, links: [TO_PRO] });
    }));

  test("Handy: Wer nach Starter wieder Plus antippt, bekommt wieder den Knopf für Plus", () =>
    onPlansOnPhone({}, async (tab) => {
      assert.deepEqual(await afterTapping(tab, ["STARTER", "PLUS"]), { hourglasses: PLUS_CHOSEN["en-US"], links: [TO_PLUS] });
    }));

  for (const browserLanguage of ["en-US", "de-DE"]) {
    test(`Handy, ${browserLanguage}: Der empfohlene Tarif Plus ist gewählt und zeigt seinen Knopf, bei Starter und Pro stehen Minuten, Name und Preis`, () =>
      onHome({ ...PHONE, browserLanguage }, async (tab) => {
        const { hourglasses } = await ask(tab, "plans()");
        assert.deepEqual(hourglasses, PLUS_CHOSEN[browserLanguage]);
      }));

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

      test(`${size.width}×${size.height}, ${browserLanguage}: Der Betrag jedes Tarifs steht auf einer Zeile unter seiner Sanduhr`, () =>
        onHome({ ...size, browserLanguage }, (tab) =>
          assertAmountsFit(tab, { cards: `${PLANS} label`, amounts: AMOUNTS[browserLanguage], where: `${size.width}×${size.height}, ${browserLanguage}` })));
    }
  }
});
