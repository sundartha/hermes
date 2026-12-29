import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import { nextPlan } from "../src/lib/minute-packs.js";
import { WINDOW_OPEN, WINDOW_TEXTS, tapInto, windowSays } from "./neuer-kundenbereich-blatt.js";
import {
  CARD_TEXT, IN_PAGE, PHONE, SKIP,
  account, assertTranslated, cardSays, clickLanguage, lookWhen, openPage, startAccountSite, stopAccountSite, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const OPENER = "Minuten dazubuchen";
const RECOMMENDED = "Empfohlen";
const TALK_TIME = "Gesprächszeit übrig";
const PACKS = [
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
];
const SMALL = "10 Minuten";
const MEDIUM = "30 Minuten";
const LARGE = "60 Minuten";
const PACK_FIGURES = ["10", "30", "60"];

const customer = (options) => ({ language }) =>
  account({ language, planSlug: "starter", minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung(language) }, ...options });
const inPage = (expression) => `(() => { ${IN_PAGE};
  const sheet = document.querySelector("dialog[open]");
  const pack = (name) => [...sheet.querySelectorAll("label")].find((label) => isShown(label) && oneLine(label.innerText).includes(name));
  return ${expression};
})()`;
const packText = (name) => inPage(`oneLine(pack(${JSON.stringify(name)}).innerText)`);
const packBox = (name) => inPage(`boxOf(pack(${JSON.stringify(name)}))`);
const button = (name) => inPage(`boxOf(shownButton(${JSON.stringify(name)}))`);
const canBuy = (text) => inPage(`Boolean(shownButton(${JSON.stringify(text)}, { scope: sheet }))`);
const LARGER_PLAN = inPage(`oneLine([...sheet.querySelectorAll("p")].find((text) => isShown(text) && text.innerText.includes("Hermes ")).innerText)`);
const CONSENT_TICKED = inPage(`sheet.querySelector('input[type="checkbox"]').checked`);

async function tap(tab, name) {
  await tab.settle();
  await tapInto(tab, await tab.evaluate(button(name)));
}

async function openPacks(tab) {
  await openPage(tab);
  await tab.until(`Der Knopf „${OPENER}“ steht in der Karte`, cardSays(OPENER));
  await tab.evaluate(inPage(`shownButton(${JSON.stringify(OPENER)}).scrollIntoView({ block: "center" })`));
  await tap(tab, OPENER);
  await tab.until("Das Fenster mit den Paketen ist offen", WINDOW_OPEN);
  await tab.settle();
}

describe("Minuten dazubuchen im Kundenbereich", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  test("Der Kunde sieht zu jedem Paket Minuten, Preis, Preis je Minute und die Ersparnis", async () => {
    await withTab({ reply: customer() }, async (tab) => {
      await openPacks(tab);
      assert.equal(await tab.evaluate(packText(SMALL)), "10 Minuten 5,99 € 60 Cent je Minute");
      assert.equal(await tab.evaluate(packText(MEDIUM)), `${RECOMMENDED.toUpperCase()} 30 Minuten 12,99 € 43 Cent je Minute 27 % günstiger`);
      assert.equal(await tab.evaluate(packText(LARGE)), "60 Minuten 22,99 € 38 Cent je Minute 36 % günstiger");
    });
  });

  test("Vor dem Kauf steht da, bis wann die Minuten gelten, und die Zustimmung zum sofortigen Beginn im Wortlaut", async () => {
    await withTab({ reply: customer() }, async (tab) => {
      await openPacks(tab);
      const texts = (await tab.evaluate(WINDOW_TEXTS)).join(" ");
      assert.ok(texts.includes("Die Minuten gelten bis 14. Januar"), texts);
      assert.ok(texts.includes(widerrufZustimmung("de").text), texts);
      assert.equal(await tab.evaluate(CONSENT_TICKED), false, "Der Haken darf nicht vorausgewählt sein");
    });
  });

  test("Am Handy wechselt der Kaufknopf mit dem angetippten Paket", async () => {
    await withTab({ reply: customer(), size: PHONE }, async (tab) => {
      await openPacks(tab);
      await tab.until("Zuerst ist das empfohlene Paket gewählt", canBuy("30 Minuten für 12,99 € kaufen"));
      await tapInto(tab, await tab.evaluate(packBox(LARGE)));
      await tab.until("Der Knopf nennt das große Paket", canBuy("60 Minuten für 22,99 € kaufen"));
    });
  });

  test("Vom Hinweis auf den größeren Tarif geht es direkt zum Abo", async () => {
    await withTab({ reply: customer() }, async (tab) => {
      await openPacks(tab);
      await tap(tab, "Tarif ansehen");
      await tab.until("Statt der Pakete ist das Abo offen", `${WINDOW_OPEN} && !${windowSays("Cent je Minute")}`);
    });
  });

  for (const { planSlug, larger, german, english } of [
    {
      planSlug: "starter",
      larger: "Plus 2,5-mal",
      german: "Brauchst du jeden Monat mehr? Hermes Plus hat 2,5-mal so viel Gesprächszeit im Monat wie Starter, für 14,99 €.",
      english: "Need more every month? Hermes Plus gives you 2.5× as much talk time a month as Starter, for €14.99.",
    },
    {
      planSlug: "plus",
      larger: "Pro 5-mal",
      german: "Brauchst du jeden Monat mehr? Hermes Pro hat 5-mal so viel Gesprächszeit im Monat wie Starter, für 27,99 €.",
      english: "Need more every month? Hermes Pro gives you 5× as much talk time a month as Starter, for €27.99.",
    },
  ]) {
    test(`Ein Kunde mit dem Tarif ${planSlug} liest bei den Paketen auf Deutsch und Englisch, dass ${larger} so viel Gesprächszeit im Monat hat wie Starter`, async () => {
      await withTab({ reply: customer({ planSlug }) }, async (tab) => {
        await openPacks(tab);
        assert.equal(await tab.evaluate(LARGER_PLAN), german);
        await tab.evaluate(clickLanguage("EN"));
        await tab.until("Der Hinweis steht auf Englisch da", windowSays("Need more every month?"));
        assert.equal(await tab.evaluate(LARGER_PLAN), english);
      });
    });
  }

  test("Wer den größten Tarif hat, bekommt keinen größeren empfohlen", async () => {
    await withTab({ reply: customer({ planSlug: "business" }) }, async (tab) => {
      await openPacks(tab);
      assert.equal(await tab.evaluate(windowSays("Tarif ansehen")), false);
    });
  });

  for (const [who, options] of [
    ["Bietet der Server keine Pakete an", { minutePacks: null }],
    ["Ist das Abo gekündigt", { cancelAtPeriodEnd: true }],
    ["Ist eine Zahlung offen", { zustand: "zahlung_offen" }],
  ]) {
    test(`${who}, gibt es keinen Knopf zum Dazubuchen`, async () => {
      await withTab({ reply: customer(options) }, async (tab) => {
        await openPage(tab);
        await tab.until("Die Gesprächszeit steht in der Karte", cardSays(TALK_TIME));
        await tab.settle();
        assert.doesNotMatch(await tab.evaluate(CARD_TEXT), /dazubuchen/);
      });
    });
  }

  test("Das Fenster ist vollständig übersetzt", async () => {
    await withTab({ reply: customer() }, async (tab) => {
      await openPacks(tab);
      const german = await lookWhen(tab, "Das deutsche Fenster steht", windowSays("Cent je Minute"));
      await tab.evaluate(clickLanguage("EN"));
      const english = await lookWhen(tab, "Das englische Fenster steht", windowSays("cents a minute"));
      assertTranslated(english, german, [...PACK_FIGURES, `Hermes ${nextPlan("starter").name}`]);
    });
  });
});
