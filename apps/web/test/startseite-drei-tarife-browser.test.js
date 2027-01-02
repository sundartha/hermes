import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sharedPages } from "./gemeinsame-seite.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { HALF, assertAmountsFit, assertReadable, inPage, inScope, isCovered, isOnlyForScreenReaders, scrollToSection } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const COMPUTER = Object.freeze({ width: 1440, height: 900 });
const PHONE = Object.freeze({ width: 390, height: 764 });
const PLANS = "#preise";
const ON_COMPUTER = Object.freeze({ ...COMPUTER, browserLanguage: "en-US" });
const ON_PHONE = Object.freeze({ ...PHONE, browserLanguage: "en-US" });
const ON_SMALL_PHONE = Object.freeze({ width: 360, height: 640, browserLanguage: "de-DE" });
const ON_LARGE_PHONE = Object.freeze({ width: 430, height: 932, browserLanguage: "de-DE" });
const ON_TABLET = Object.freeze({ width: 1200, height: 945, browserLanguage: "de-DE" });
const AMOUNTS = { "en-US": ["€7.99", "€14.99", "€27.99"], "de-DE": ["7,99 €", "14,99 €", "27,99 €"] };

const NOTE_HEAD = { "en-US": "IN ALL THREE PLANS", "de-DE": "IN ALLEN DREI TARIFEN" };
const IN_EVERY_PLAN = {
  "en-US": ["Makes and takes calls", "Own number, usually US", "Sums up every call", "Claude, ChatGPT & more"],
  "de-DE": ["Ruft an und nimmt ab", "Eigene Nummer, meist US", "Fasst alles zusammen", "Claude, ChatGPT & mehr"],
};
const DEVICES = [
  ["Computer", COMPUTER],
  ["Handy", PHONE],
];
const SMALL_PRINT = {
  "en-US": ["Prices include VAT. One-time setup fee: €2 Some destinations use more minutes."],
  "de-DE": ["Inkl. MwSt. Einmalige Setup-Gebühr: 2 € Manche Ziele verbrauchen mehr Minuten."],
};
const HOURGLASS = {
  "en-US": { starter: "STARTER €7.99 a month", plus: "PLUS RECOMMENDED €14.99 a month", pro: "PRO €27.99 a month" },
  "de-DE": { starter: "STARTER 7,99 € im Monat", plus: "PLUS EMPFOHLEN 14,99 € im Monat", pro: "PRO 27,99 € im Monat" },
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
const TO_STARTER = Object.freeze({ text: "Choose Starter", href: `${APP}/app/bezahlen?tarif=starter&sprache=en` });
const TO_PLUS = Object.freeze({ text: "Choose Plus", href: `${APP}/app/bezahlen?tarif=plus&sprache=en` });
const TO_PRO = Object.freeze({ text: "Choose Pro", href: `${APP}/app/bezahlen?tarif=business&sprache=en` });

const PLUS_CHOSEN = {
  "en-US": [HOURGLASS["en-US"].starter, withButton("en-US", "plus"), HOURGLASS["en-US"].pro],
  "de-DE": [HOURGLASS["de-DE"].starter, withButton("de-DE", "plus"), HOURGLASS["de-DE"].pro],
};
const STARTER_CHOSEN = [withButton("en-US", "starter"), HOURGLASS["en-US"].plus, HOURGLASS["en-US"].pro];
const PRO_CHOSEN = [HOURGLASS["en-US"].starter, HOURGLASS["en-US"].plus, withButton("en-US", "pro")];

const TAGS = {
  Computer: { "en-US": ["2.5×", "as much", "5×", "as much"], "de-DE": ["2,5×", "so viel", "5×", "so viel"] },
  Handy: { "en-US": ["2.5×", "5×"], "de-DE": ["2,5×", "5×"] },
};
const READ_ALOUD = {
  "en-US": ["2.5 times as much talk time as Starter", "5 times as much talk time as Starter"],
  "de-DE": ["2,5-mal so viel Gesprächszeit wie Starter", "5-mal so viel Gesprächszeit wie Starter"],
};

const COMPARISON = {
  "en-US": "Talk time compared to Starter, per month",
  "de-DE": "Gesprächszeit im Vergleich zu Starter, je Monat",
};

function linesUnder(label) {
  const lines = [...label.children].filter((line) => isShown(line) && !isOnlyForScreenReaders(line) && !line.querySelector("svg"));
  return lines.map(shownText).join(" ");
}

function plans() {
  return {
    hourglasses: inScope("label").map((label) => `${linesUnder(label)} ${shownText(label.nextElementSibling)}`.trim()),
    tags: inScope("label svg text").map(shownText),
    readAloud: inScope("label > span").filter(isOnlyForScreenReaders).map(shownText),
    noteHead: inScope("h3").filter(isShown).map(shownText),
    inEveryPlan: inScope("li").map(shownText),
    smallPrint: inScope(".uhr-klein").map(shownText),
    links: inScope(`a:not([href="/minutenverbrauch/"])`).map((link) => ({ text: shownText(link), href: link.href })),
  };
}

function reachableLinks() {
  return inScope(`a:not([href="/minutenverbrauch/"])`)
    .filter((link) => !isCovered(link, link.getBoundingClientRect()))
    .map((link) => ({ text: shownText(link), href: link.href }));
}

function tagsOnShelf() {
  const INSIDE_PX = 6;
  const PROBES = 15;
  const drawnAt = (left, top) => document.elementsFromPoint(left, top).find((element) => element instanceof SVGGeometryElement);
  return inScope("label").filter((label) => label.querySelector("svg text")).map((label) => {
    const [tag] = [...label.querySelectorAll("svg g")].filter((group) => group.querySelector(":scope > text"));
    const paper = tag.getBoundingClientRect();
    const [name] = [...label.children].filter((line) => isShown(line) && !line.querySelector("svg") && !isOnlyForScreenReaders(line));
    const across = Array.from({ length: PROBES }, (_nothing, index) => paper.left + INSIDE_PX + (index * (paper.width - HALF * INSIDE_PX)) / (PROBES - 1));
    const uncovered = across.every((left) => label.contains(drawnAt(left, (paper.top + paper.bottom) / HALF)));
    return { uncovered, insideWindow: paper.left >= 0 && paper.right <= innerWidth, aboveName: paper.bottom <= name.getBoundingClientRect().top };
  });
}

function linesOfEach(sentence) {
  const says = (element) => shownText(element) === sentence;
  const holders = inScope("*").filter((element) => says(element) && !isOnlyForScreenReaders(element) && ![...element.children].some(says));
  return holders.map((holder) => {
    const range = document.createRange();
    range.selectNodeContents(holder);
    const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
    return new Set(boxes.map((box) => Math.round(box.top))).size;
  });
}

function tapHourglass(name) {
  const hourglass = inScope("label").find((label) => linesUnder(label).includes(name));
  const box = hourglass.getBoundingClientRect();
  document.elementFromPoint(box.left + box.width / HALF, box.top + box.height / HALF).dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

const ask = (tab, call, scope = PLANS) => tab.evaluate(inPage(call, { scope, functions: [linesUnder, plans, reachableLinks, tagsOnShelf, linesOfEach, tapHourglass] }));

async function afterTapping(tab, names) {
  for (const name of names) {
    await ask(tab, `tapHourglass(${JSON.stringify(name)})`);
    await tab.settle();
  }
  return { hourglasses: (await ask(tab, "plans()")).hourglasses, links: await ask(tab, "reachableLinks()") };
}

function tagTests(onShared) {
  for (const browserLanguage of ["en-US", "de-DE"]) {
    for (const [device, screen] of DEVICES)
      onShared(`${device}, ${browserLanguage}: An den Sanduhren von Plus und Pro hängt ein Schild, das sagt, wie viel mehr Gesprächszeit sie fassen als Starter`, { ...screen, browserLanguage }, async (tab) => {
        const { tags } = await ask(tab, "plans()");
        assert.deepEqual(tags, TAGS[device][browserLanguage]);
      });

    onShared(`Computer, ${browserLanguage}: Ein Vorleseprogramm nennt bei Plus und Pro, wie viel mehr Gesprächszeit sie haben als Starter`, { ...COMPUTER, browserLanguage }, async (tab) => {
      const { readAloud } = await ask(tab, "plans()");
      assert.deepEqual(readAloud, READ_ALOUD[browserLanguage]);
    });
  }

  for (const visit of [ON_COMPUTER, ON_PHONE, ON_SMALL_PHONE, ON_LARGE_PHONE]) {
    onShared(`${visit.width}×${visit.height}, ${visit.browserLanguage}: Die Schilder von Plus und Pro sind ganz zu sehen: im Fenster, über dem Namen ihres Tarifs und von keiner anderen Sanduhr verdeckt`, visit, async (tab) => {
      await scrollToSection(tab, "preise");
      const inPlace = { uncovered: true, insideWindow: true, aboveName: true };
      assert.deepEqual(await ask(tab, "tagsOnShelf()"), [inPlace, inPlace]);
    });
  }

  for (const visit of [ON_COMPUTER, ON_PHONE, ON_SMALL_PHONE]) {
    onShared(`${visit.width}×${visit.height}, ${visit.browserLanguage}: Bei den Tarifen steht genau einmal und in einer Zeile „${COMPARISON[visit.browserLanguage]}“`, visit, async (tab) => {
      const linesOfEach = await ask(tab, `linesOfEach(${JSON.stringify(COMPARISON[visit.browserLanguage])})`);
      assert.deepEqual(linesOfEach, [1], "Zeilen je Stelle, an der der Satz zu sehen ist (eine leere Liste heißt: Er fehlt)");
    });
  }
}

describe("Startseite mit drei Tarifen: Starter, Plus und Pro", { skip: SKIP }, () => {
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

  async function openHome({ scripts = true, ...options }) {
    const tab = await browser.openTab({ ...COMPUTER, reducedMotion: true, ...options });
    assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, "Die gebaute Website hat keine Startseite");
    if (!scripts) return tab;
    const necessary = options.browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
    assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
    await tab.settle();
    return tab;
  }

  async function onHome(options, visit) {
    const tab = await openHome(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  const { onShared, describePages } = sharedPages(openHome);

  tagTests(onShared);

  const onPlansOnPhone = (options, visit) =>
    onHome({ ...PHONE, ...options }, async (tab) => {
      await scrollToSection(tab, "preise");
      await visit(tab);
    });

  for (const browserLanguage of ["en-US", "de-DE"]) {
    onShared(`Computer, ${browserLanguage}: Unter jeder der drei Sanduhren stehen nur Name, Preis und Knopf, keine Minuten`, { ...COMPUTER, browserLanguage }, async (tab) => {
      const { hourglasses } = await ask(tab, "plans()");
      assert.deepEqual(hourglasses, ALL_WITH_BUTTON[browserLanguage]);
    });

    for (const [device, screen] of DEVICES)
      onShared(`${device}, ${browserLanguage}: Der Zettel trägt nur die Überschrift „${NOTE_HEAD[browserLanguage]}“, und die vier Punkte stehen genau einmal da`, { ...screen, browserLanguage }, async (tab) => {
        const { noteHead, inEveryPlan } = await ask(tab, "plans()");
        assert.deepEqual({ noteHead, inEveryPlan }, { noteHead: [NOTE_HEAD[browserLanguage]], inEveryPlan: IN_EVERY_PLAN[browserLanguage] });
      });

    onShared(`Computer, ${browserLanguage}: Das Kleingedruckte nennt nur Mehrwertsteuer, Setup-Gebühr und den Mehrverbrauch mancher Ziele`, { ...COMPUTER, browserLanguage }, async (tab) => {
      const { smallPrint } = await ask(tab, "plans()");
      assert.deepEqual(smallPrint, SMALL_PRINT[browserLanguage]);
    });
  }

  for (const [visitor, options] of Object.entries({ "": {}, "Ohne JavaScript: ": { scripts: false } })) {
    onShared(`${visitor}Computer: Jede Sanduhr hat ihren eigenen Knopf, der mit ihrem Tarif zum Bezahlen führt`, { ...COMPUTER, browserLanguage: "en-US", ...options }, async (tab) => {
      const { links } = await ask(tab, "plans()");
      assert.deepEqual(links, [TO_STARTER, TO_PLUS, TO_PRO]);
    });
  }

  onShared("Handy: Gewählt ist Plus, und nur sein Knopf zum Bezahlen ist zu erreichen", { ...PHONE, browserLanguage: "en-US" }, async (tab) => {
    await scrollToSection(tab, "preise");
    assert.deepEqual(await ask(tab, "reachableLinks()"), [TO_PLUS]);
  });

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
    onShared(`Handy, ${browserLanguage}: Der empfohlene Tarif Plus ist gewählt und zeigt seinen Knopf, bei Starter und Pro stehen nur Name und Preis`, { ...PHONE, browserLanguage }, async (tab) => {
      const { hourglasses } = await ask(tab, "plans()");
      assert.deepEqual(hourglasses, PLUS_CHOSEN[browserLanguage]);
    });
  }

  for (const visit of [ON_COMPUTER, ON_PHONE, ON_SMALL_PHONE]) {
    onShared(`${visit.width}×${visit.height}, ${visit.browserLanguage}: Alle Texte der drei Tarife sind vollständig lesbar`, visit, async (tab) => assertReadable(await ask(tab, "whatIsShown()"), "Tarife"));
  }

  for (const visit of [ON_COMPUTER, ON_PHONE, ON_SMALL_PHONE, ON_TABLET]) {
    const where = `${visit.width}×${visit.height}, ${visit.browserLanguage}`;
    onShared(`${where}: Der Betrag jedes Tarifs steht auf einer Zeile unter seiner Sanduhr`, visit, (tab) =>
      assertAmountsFit(tab, { cards: `${PLANS} label`, amounts: AMOUNTS[visit.browserLanguage], where }));
  }

  describePages();
});
