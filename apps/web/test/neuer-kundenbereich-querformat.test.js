import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import {
  ACCOUNT_PAGE, HTTP, OWN_SUBSCRIPTION, SKIP,
  accountMatching, json, paymentPage, runningSubscription, shownOrder, upgradePreview,
} from "./bezahlseite.js";
import { WINDOW_OPEN, windowSays } from "./neuer-kundenbereich-blatt.js";
import { clickByText } from "./neue-seite-im-browser.js";

const CUTOUT_PX = 62;
const SAFE_AREA = Object.freeze({ left: 62, right: 812 });
const PHONE_SIDEWAYS = Object.freeze({ width: 874, height: 292 });
const PHONE = Object.freeze({ width: 402, height: 714 });
const PHONE_SIZES = Object.freeze([{ width: 390, height: 844 }, PHONE_SIDEWAYS, PHONE, { width: 360, height: 640 }]);
const LANGUAGES = Object.freeze([
  { lang: "de", browserLanguage: "de-DE", addMinutes: "Minuten dazubuchen", planOffer: "/^Jetzt für .* wechseln$/" },
  { lang: "en", browserLanguage: "en-US", addMinutes: "Add minutes", planOffer: "/^Switch to .* now/" },
]);

const STARTER = runningSubscription({ planSlug: "starter", priceCents: 799, nextCharge: { amountCents: 799, currency: "eur", at: 1_800_000_000 } });
const PLANS = json(HTTP.ok, [
  { slug: "starter", name: "Starter", amountCents: 799, currency: "eur", cadence: "month", talkTimeRatio: 1, numberCount: 1, featured: false },
  { slug: "plus", name: "Plus", amountCents: 1499, currency: "eur", cadence: "month", talkTimeRatio: 2.5, numberCount: 1, featured: true },
  { slug: "business", name: "Pro", amountCents: 2799, currency: "eur", cadence: "month", talkTimeRatio: 5, numberCount: 1, featured: false },
]);
const PRORATION_DATE = 1_799_000_123;
const DUE_TODAY_CENTS = Object.freeze({ plus: 1099, business: 2399 });
const PACKS = [
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
];

const visit = paymentPage();
const visitAccount = (given, check) =>
  visit({
    page: ACCOUNT_PAGE,
    subscription: STARTER,
    state: (language) => accountMatching(STARTER, language, { minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung(language) } }),
    plans: PLANS,
    preview: (plan) => upgradePreview(DUE_TODAY_CENTS[plan], PRORATION_DATE),
    ...given,
  }, check);

const TEXT_SIZE_ADJUST = "getComputedStyle(document.documentElement).webkitTextSizeAdjust";

function windowSides(selector) {
  return [...document.querySelectorAll(selector)].map((sheet) => {
    sheet.showModal();
    const { left, right } = sheet.getBoundingClientRect();
    sheet.close();
    return { id: sheet.id, left, right };
  });
}
const sidesOf = (selector) => `(${windowSides})(${JSON.stringify(selector)})`;

function pricesInWindow() {
  const topOf = (node, at) => {
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    return range.getBoundingClientRect().top;
  };
  const sheet = document.querySelector("dialog[open]");
  const walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
  const prices = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.checkVisibility({ visibilityProperty: true })) continue;
    for (const { 0: price, index } of node.data.matchAll(/\d+(?:[.,]\d+)?\s*€|€\s*\d+(?:[.,]\d+)?/g)) {
      const together = topOf(node, index) === topOf(node, index + price.length - 1);
      prices.push({ price: price.replace(/\s/g, " "), together, text: node.parentElement.innerText });
    }
  }
  return prices;
}

async function assertPricesStayTogether(tab, expectedPrice) {
  const torn = [];
  for (const size of PHONE_SIZES) {
    await tab.resize(size);
    const prices = await tab.evaluate(`(${pricesInWindow})()`);
    assert.ok(prices.some(({ price }) => price === expectedPrice), `Bei ${size.width} × ${size.height} px fehlt der Preis „${expectedPrice}“, da stehen: ${JSON.stringify(prices)}`);
    torn.push(...prices.filter(({ together }) => !together).map(({ price, text }) => `${size.width} × ${size.height} px: „${price}“ in „${text}“`));
  }
  assert.deepEqual(torn, [], "Bei diesen Preisen steht das „€“ in einer anderen Zeile als der Betrag");
}

describe("Kundenbereich auf dem quer gehaltenen Handy", { skip: SKIP }, () => {
  test("Auf /app vergrößert Safari beim Drehen keine einzelnen Texte", async () => {
    await visitAccount({ size: PHONE_SIDEWAYS }, async ({ tab }) => {
      assert.equal(await tab.evaluate(TEXT_SIZE_ADJUST), "100%", "-webkit-text-size-adjust am html-Element");
    });
  });

  test("Auf der Bezahlseite vergrößert Safari beim Drehen keine einzelnen Texte", async () => {
    await visit({ size: PHONE_SIDEWAYS }, async ({ tab }) => {
      await shownOrder(tab);
      assert.equal(await tab.evaluate(TEXT_SIZE_ADJUST), "100%", "-webkit-text-size-adjust am html-Element");
    });
  });

  test("Kein Fenster liegt links oder rechts unter der Kamera-Aussparung", async () => {
    await visitAccount({ size: PHONE_SIDEWAYS, cutout: CUTOUT_PX }, async ({ tab }) => {
      const windows = await tab.evaluate(sidesOf("dialog"));
      assert.ok(windows.length > 0, "Auf /app gibt es kein Fenster zum Messen");
      const covered = windows.filter(({ left, right }) => left < SAFE_AREA.left || right > SAFE_AREA.right);
      assert.deepEqual(covered, [], "Diese Fenster ragen aus dem sicheren Bereich von 62 bis 812 px");
    });
  });

  for (const { where, size, left, right } of [
    { where: "am Rechner mittig", size: { width: 1280, height: 800 }, left: 250, right: 1030 },
    { where: "auf dem iPad mittig", size: { width: 820, height: 1106 }, left: 20, right: 800 },
    { where: "auf dem hochkant gehaltenen Handy über die ganze Breite", size: PHONE, left: 0, right: 402 },
  ]) {
    test(`Ohne Aussparung steht „Dein Handy“ ${where}, von ${left} bis ${right} px`, async () => {
      await visitAccount({ size }, async ({ tab }) => {
        assert.deepEqual(await tab.evaluate(sidesOf("#kb-handy")), [{ id: "kb-handy", left, right }]);
      });
    });
  }
});

describe("Preis und „€“ bleiben im Kundenbereich am Handy in einer Zeile", { skip: SKIP }, () => {
  for (const { lang, browserLanguage, addMinutes, planOffer } of LANGUAGES) {
    test(`Im Minuten-Fenster (${lang}), auch im Hinweis auf den größeren Tarif`, async () => {
      await visitAccount({ size: PHONE, browserLanguage }, async ({ tab }) => {
        await tab.until(`Der Knopf „${addMinutes}“ öffnet das Fenster`, `${WINDOW_OPEN} || (${clickByText("aside button", addMinutes)}, false)`);
        await tab.until("Der Hinweis auf den größeren Tarif steht da", windowSays("Hermes Plus"));
        await assertPricesStayTogether(tab, { de: "14,99 €", en: "€14.99" }[lang]);
      });
    });

    test(`Im Abo-Fenster (${lang}), auch in den Angeboten für Plus und Pro`, async () => {
      await visitAccount({ size: PHONE, search: OWN_SUBSCRIPTION, browserLanguage }, async ({ tab }) => {
        await tab.until("Die Angebote für Plus und Pro stehen da", `[...document.querySelectorAll("dialog[open] button")].filter((button) => button.checkVisibility() && ${planOffer}.test(button.innerText.replace(/\\s+/g, " ").trim())).length === 2`);
        await assertPricesStayTogether(tab, { de: "27,99 €", en: "€27.99" }[lang]);
      });
    });
  }
});
