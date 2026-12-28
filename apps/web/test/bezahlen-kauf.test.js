import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  BUY,
  CONSENT,
  DESKTOP,
  EMAIL,
  HTTP,
  KASSE,
  NAME,
  OTHERS_GET_US_NUMBER,
  PHONE,
  PRO,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
  WITHOUT_SUBSCRIPTION,
  assertAmounts,
  assertNothingSent,
  buy,
  buyButton,
  checkoutReady,
  confirmedPurchases,
  field,
  fill,
  inOneLine,
  json,
  paymentPage,
  sessionOf,
  shownOrder,
  wordsAtField,
} from "./bezahlseite.js";
import { LEGAL_DOCUMENTS } from "../src/lib/legal.js";
import { CARD_INCOMPLETE, TAX_NEEDS_ADDRESS, TAX_READY, amount, cardAtStripe, changeAtStripe, seenByStripe } from "./stripe-attrappe.js";

const ACCOUNT_EMAIL = "konto@kunde.example";
const LONGEST_NAME = 150;
const MOST_TAB_STOPS = 40;
const STARTER_SEARCH = { search: "?tarif=starter" };

const visit = paymentPage("bezahlen-kauf-");

function nearestToPaymentField(message) {
  const shown = (selector) => [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility());
  const holding = shown("main *").filter((element) => element.innerText?.includes(message));
  const hint = holding.at(-1)?.getBoundingClientRect();
  if (!hint) return null;
  const gapTo = (element) => {
    const box = element.getBoundingClientRect();
    return Math.max(box.top - hint.bottom, hint.top - box.bottom, 0);
  };
  const [nearest] = shown("main iframe, main input, main button").sort((one, other) => gapTo(one) - gapTo(other));
  return nearest.tagName;
}

function textsBeforeBuying(label) {
  const main = document.querySelector("main");
  const shown = [...main.querySelectorAll("*")].filter((element) => element.checkVisibility());
  const button = shown.find((element) => element.matches("button") && element.innerText.trim() === label);
  const title = main.querySelector("h1");
  return shown
    .filter((element) => !element.contains(button) && !element.contains(title) && element.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
    .map((element) => ({ text: element.innerText.replace(/\s+/g, " ").trim(), links: [...element.querySelectorAll("a")].map(({ href }) => href) }));
}

const TERMS = {
  de: { renews: /verlängert sich/i, cancel: /kündbar|kündigen/i, account: /Konto/i, haveAccount: /schon ein Konto/i, signIn: "Anmelden" },
  en: { renews: /renews/i, cancel: /cancel/i, account: /account/i, haveAccount: /already have an account/i, signIn: "Sign in" },
};
const PRIVACY_PATHS = Object.values(LEGAL_DOCUMENTS.find(({ slug }) => slug === "privacy").paths);

async function bookingSummary(tab, lang) {
  const { renews, cancel } = TERMS[lang];
  const texts = await tab.evaluate(`(${textsBeforeBuying})(${JSON.stringify(BUY[lang])})`);
  const summary = texts.findLast(({ text }) => renews.test(text) && cancel.test(text));
  assert.ok(summary, "Vor dem Kaufknopf steht nicht, dass sich das Abo verlängert und kündbar ist");
  return summary;
}

function assertSummary({ text, links }, { plan, amounts }) {
  const missing = [plan, ...Object.values(amounts).map(inOneLine)].filter((part) => !text.includes(part));
  assert.deepEqual(missing, [], `Im Satz vor dem Kaufknopf fehlen Tarif oder Beträge: „${text}“`);
  assert.ok(links.some((href) => PRIVACY_PATHS.includes(new URL(href).pathname)), "Der Satz verweist nicht auf die Datenschutzerklärung");
}

const TAX_WORDS = {
  de: { any: /steuer|MwSt/i, included: /(?:inklusive|inkl\.|einschließlich)[^.,]*(?:steuer|MwSt)|(?:steuer|MwSt\.?) (?:ist )?(?:schon |bereits )?enthalten/i, country: /\bLand/ },
  en: { any: /\bVAT\b|\btax/i, included: /(?:\bVAT|\btax(?:es)?)(?: is| are)?(?: already)? included|(?:including|incl\.|includes)[^.,]*(?:\bVAT\b|\btax)/i, country: /\bcountry\b/i },
};

const TAX_CLAIMS = {
  mayBeAdded({ page, summary }, { any, included, country }) {
    assert.doesNotMatch(page, included, "Die Seite nennt die Steuer enthalten, obwohl Stripe sie noch gar nicht berechnet hat");
    assert.match(summary, any, "Vor dem Kaufknopf steht nicht, dass noch Steuer dazukommen kann");
    assert.match(summary, country, "Vor dem Kaufknopf steht nicht, dass die Steuer vom Land abhängt");
  },
  included({ summary }, { included }) {
    assert.match(summary, included, "Vor dem Kaufknopf steht nicht, dass die Steuer im Betrag enthalten ist");
  },
  none({ page }, { any }) {
    assert.doesNotMatch(page, any, "Die Seite spricht von Steuer, obwohl Stripe keine berechnet");
  },
};

async function assertTaxClaim(tab, claim, lang) {
  const { text: summary } = await bookingSummary(tab, lang);
  const { text: page } = await tab.evaluate(SHOWN);
  TAX_CLAIMS[claim]({ page, summary }, TAX_WORDS[lang]);
}

const COUNTRY_NAMES = {
  de: { US: "USA", CA: "Kanada", GB: "UK" },
  en: { US: "US", CA: "Canada", GB: "UK" },
};
const NO_NUMBER_FREE = {
  de: /\bkeine\b[^.]*(?:frei|verfügbar)/i,
  en: /\b(?:no number|none)\b[^.]*(?:free|available)/i,
};

async function assertNumberCountries(tab, lang, countries) {
  const texts = await tab.evaluate(`(${textsBeforeBuying})(${JSON.stringify(BUY[lang])})`);
  const before = texts.map(({ text }) => text).join("\n");
  assert.match(before, OTHERS_GET_US_NUMBER[lang], "Vor dem Kaufknopf steht nicht, dass alle anderen Kunden eine US-Nummer bekommen");
  assert.match(before, NO_NUMBER_FREE[lang], "Vor dem Kaufknopf steht nicht, dass es auch dann eine US-Nummer gibt, wenn im eigenen Land keine frei ist");
  const withoutUsNumber = before.replace(/US-Nummer|US number/gi, "");
  const named = Object.entries(COUNTRY_NAMES[lang]).filter(([, name]) => new RegExp(`\\b${name}\\b`).test(withoutUsNumber));
  assert.deepEqual(named.map(([code]) => code), countries, "Vor dem Kaufknopf stehen andere Länder als die, für die der Server eine eigene Landesnummer nennt");
}

const readyRequest = (sprache) => ({ method: "POST", body: { kasse: KASSE, email: EMAIL, sprache, zustimmung: { fassung: CONSENT.fassung } } });
const purchase = (more) => ({ email: EMAIL, name: NAME, billingAddress: null, total: STARTER.today.amount, serverUpdates: ["success"], ...more });

describe("/app/bezahlen: Kaufen ohne Anmeldung", { skip: SKIP }, () => {
  test("Der Haken ist nicht vorausgewählt, daneben steht der Zustimmungstext vom Server und der Verweis auf die AGB", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      const { footerLinks } = await shownOrder(tab);
      const consent = await tab.evaluate(`(() => {
        const box = ${field("consent")};
        return box && { checked: box.checked, words: ${wordsAtField("consent")}, links: [...box.labels].flatMap((label) => [...label.querySelectorAll("a")]).map(({ href }) => href) };
      })()`);
      assert.ok(consent, "Es gibt keinen Haken für die Zustimmung");
      assert.equal(consent.checked, false, "Der Haken ist vorausgewählt");
      assert.ok(consent.words.includes(CONSENT.text), `Der Zustimmungstext des Servers fehlt am Haken (gesehen: „${consent.words}“)`);
      const terms = footerLinks.find(({ text }) => text === "AGB");
      assert.ok(consent.links.includes(terms.href), "Am Haken fehlt der Verweis auf die AGB");
    });
  });

  for (const { what, size, browserLanguage, lang, amounts } of [
    { what: "Deutsch am Rechner", lang: "de", browserLanguage: "de-DE", amounts: STARTER },
    { what: "Englisch auf dem Handy (320 px)", lang: "en", browserLanguage: "en-US", size: PHONE, amounts: STARTER_EN },
  ]) {
    test(`${what}: Der Server hält die Zustimmung fest, dann bezahlt der Käufer bei Stripe mit seinem Namen, seiner E-Mail und dem gezeigten Betrag`, async () => {
      await visit({ ...STARTER_SEARCH, browserLanguage, session: sessionOf(amounts), ...(size && { size }) }, async ({ tab, readyRequests }) => {
        assertAmounts(await shownOrder(tab), amounts, lang);
        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        await buy(tab, lang);
        assert.deepEqual(await confirmedPurchases(tab), [purchase({ total: amounts.today.amount })]);
        assert.deepEqual(readyRequests, [readyRequest(lang)]);
        assert.ok((await tab.evaluate(SHOWN)).overflow <= 0, "Das Formular ragt über den Rand");
      });
    });
  }

  for (const { what, size } of [
    { what: "Am Rechner", size: DESKTOP },
    { what: "Auf dem Handy", size: PHONE },
  ]) {
    test(`${what}: Vom Öffnen über jedes Feld bis zur Zahlung bricht kein Skript ab`, async () => {
      await visit({ ...STARTER_SEARCH, size }, async ({ tab }) => {
        await shownOrder(tab);
        await tab.clickOn("Zahlungsfeld", `document.querySelector("main iframe")`);
        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        await buy(tab);
        await confirmedPurchases(tab);
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      });
    });
  }

  test("Ein Doppelklick auf den Kaufknopf bezahlt nur einmal, ein weiterer Klick danach auch nicht noch einmal", async () => {
    await visit(STARTER_SEARCH, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await tab.evaluate(`(() => { const button = ${buyButton("de")}; button?.click(); button?.click(); })()`);
      await confirmedPurchases(tab);
      await tab.evaluate(`(${buyButton("de")})?.click()`);
      assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
      assert.equal(readyRequests.length, 1, "Der Server bekommt checkout-bereit genau einmal");
    });
  });

  test("Der ganze Kauf geht nur mit der Tastatur: Tabulator, Tippen, Leertaste, Eingabetaste", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      const tabTo = async (what, target) => {
        const reached = `(() => { const target = ${target}; return Boolean(target) && target === document.activeElement; })()`;
        for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(reached)); stops += 1) await tab.press("Tab");
        assert.ok(await tab.evaluate(reached), `Mit der Tabulatortaste nicht erreichbar: ${what}`);
      };
      await tabTo("Name", field("name"));
      await tab.type(NAME);
      await tabTo("E-Mail", field("email"));
      await tab.type(EMAIL);
      await tabTo("Haken", field("consent"));
      await tab.press("Space");
      await tabTo("Kaufknopf", buyButton("de"));
      await tab.press("Enter");
      assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
    });
  });

  test(`Ein Name mit mehr als ${LONGEST_NAME} Zeichen lässt sich nicht eingeben, weil Stripe ihn ablehnt`, async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      await fill(tab, { name: "x".repeat(LONGEST_NAME + 1) });
      assert.equal(await tab.evaluate(`${field("name")}.value.length`), LONGEST_NAME);
    });
  });
});

describe("/app/bezahlen: Was der Käufer vor dem Klick weiß", { skip: SKIP }, () => {
  for (const { what, search, browserLanguage, lang, size, plan, amounts } of [
    { what: "Starter, Deutsch am Rechner", search: "?tarif=starter", lang: "de", browserLanguage: "de-DE", size: DESKTOP, plan: "Starter", amounts: STARTER },
    { what: "Pro, Deutsch auf dem Handy", search: "?tarif=business", lang: "de", browserLanguage: "de-DE", size: PHONE, plan: "Pro", amounts: PRO },
    { what: "Starter, Englisch auf dem Handy", search: "?tarif=starter", lang: "en", browserLanguage: "en-US", size: PHONE, plan: "Starter", amounts: STARTER_EN },
  ]) {
    test(`${what}: Vor dem Kaufknopf stehen Tarif, alle Beträge, Verlängerung, Kündbarkeit, das neue Konto und die Datenschutzerklärung`, async () => {
      await visit({ search, browserLanguage, size, session: sessionOf(amounts) }, async ({ tab }) => {
        await shownOrder(tab);
        const summary = await bookingSummary(tab, lang);
        assertSummary(summary, { plan, amounts });
        assert.match(summary.text, TERMS[lang].account, "Der Satz sagt nicht, dass die Buchung ein Konto anlegt");
      });
    });
  }

  for (const { who, given, email } of [
    { who: "Besucher ohne Konto", given: {}, email: null },
    { who: "Angemeldeter Kunde ohne Abo", given: { subscription: WITHOUT_SUBSCRIPTION }, email: ACCOUNT_EMAIL },
  ]) {
    for (const { lang, browserLanguage } of [
      { lang: "de", browserLanguage: "de-DE" },
      { lang: "en", browserLanguage: "en-US" },
    ]) {
      for (const countries of [["US", "CA"], ["US", "CA", "GB"]]) {
        const names = countries.map((code) => COUNTRY_NAMES[lang][code]).join(", ");
        test(`${who}, ${lang}: Vor dem Kaufknopf stehen als Länder mit eigener Landesnummer genau ${names}, und dass alle anderen eine US-Nummer bekommen`, async () => {
          await visit({ ...STARTER_SEARCH, browserLanguage, ...given, checkout: checkoutReady(email, { nummernlaender: countries }) }, async ({ tab }) => {
            await shownOrder(tab);
            await assertNumberCountries(tab, lang, countries);
          });
        });
      }
    }
  }

  test("Ändert Stripe die Beträge bei offener Seite, stehen auch vor dem Kaufknopf die neuen", async () => {
    const changed = { month: amount("5,15 €"), setup: amount("2,24 €"), today: amount("7,39 €") };
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      assertSummary(await bookingSummary(tab, "de"), { plan: "Starter", amounts: STARTER });
      await changeAtStripe(tab, sessionOf(changed));
      await tab.settle();
      const summary = await bookingSummary(tab, "de");
      assertSummary(summary, { plan: "Starter", amounts: changed });
      for (const old of Object.values(STARTER)) assert.ok(!summary.text.includes(inOneLine(old)), `Der alte Betrag ${inOneLine(old)} steht noch da`);
    });
  });

  for (const { what, tax, claim } of [
    { what: "Stripe kennt das Land noch nicht: Der Satz sagt, dass je nach Land Steuer dazukommen kann, und nennt sie nicht enthalten", tax: { taxStatus: TAX_NEEDS_ADDRESS }, claim: "mayBeAdded" },
    { what: "Stripe hat Steuer aufgeschlagen: Der Satz nennt sie enthalten", tax: { taxStatus: TAX_READY, taxExclusive: amount("1,17 €") }, claim: "included" },
    { what: "Die Steuer steckt schon im Preis: Der Satz nennt sie enthalten", tax: { taxStatus: TAX_READY, taxInclusive: amount("1,17 €") }, claim: "included" },
    { what: "Stripe berechnet für das Land keine Steuer: Die Seite behauptet auch keine", tax: { taxStatus: TAX_READY }, claim: "none" },
  ]) {
    test(`${what} (Deutsch und Englisch)`, async () => {
      for (const { lang, browserLanguage, amounts } of [
        { lang: "de", browserLanguage: "de-DE", amounts: STARTER },
        { lang: "en", browserLanguage: "en-US", amounts: STARTER_EN },
      ]) {
        await visit({ ...STARTER_SEARCH, browserLanguage, session: sessionOf(amounts, tax) }, async ({ tab }) => {
          await shownOrder(tab);
          await assertTaxClaim(tab, claim, lang);
        });
      }
    });
  }

  for (const { who, given } of [
    { who: "Neukunde", given: {} },
    { who: "Angemeldeter Kunde ohne Abo", given: { subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) } },
  ]) {
    test(`${who} gibt sein Land an, und Stripe schlägt Steuer auf: Beträge und Steueraussage vor dem Kaufknopf wechseln zusammen`, async () => {
      const withTax = { month: amount("6,08 €"), setup: amount("2,64 €"), today: amount("8,72 €") };
      await visit({ ...STARTER_SEARCH, ...given }, async ({ tab }) => {
        await shownOrder(tab);
        assertSummary(await bookingSummary(tab, "de"), { plan: "Starter", amounts: STARTER });
        await assertTaxClaim(tab, "mayBeAdded", "de");
        await changeAtStripe(tab, sessionOf(withTax, { subtotal: STARTER.today, taxStatus: TAX_READY, taxExclusive: amount("1,39 €") }));
        await tab.settle();
        assertSummary(await bookingSummary(tab, "de"), { plan: "Starter", amounts: withTax });
        await assertTaxClaim(tab, "included", "de");
      });
    });
  }

  for (const { search, tarif, browserLanguage, lang } of [
    { search: "?tarif=starter", tarif: "starter", browserLanguage: "de-DE", lang: "de" },
    { search: "", tarif: "plus", browserLanguage: "en-US", lang: "en" },
  ]) {
    test(`${lang}, Adresse „${search}“: Wer schon ein Konto hat, kann sich vor dem Ausfüllen anmelden und behält den Tarif ${tarif}`, async () => {
      await visit({ search, browserLanguage }, async ({ tab }) => {
        const { text, links } = await shownOrder(tab);
        const { haveAccount, signIn } = TERMS[lang];
        assert.match(text, haveAccount, "Die Seite fragt nicht, ob es schon ein Konto gibt");
        const found = links.filter((link) => link.text === signIn).map(({ href }) => new URL(href));
        assert.deepEqual(found.map(({ pathname, search: query }) => pathname + query), [`/auth/login?tarif=${tarif}`]);
      });
    });
  }
});

describe("/app/bezahlen: Es wird noch nicht bezahlt", { skip: SKIP }, () => {
  for (const { what, given, missing, then } of [
    { what: "Alles fehlt", given: {}, missing: "name", then: { name: NAME, email: EMAIL, consent: true } },
    { what: "Der Name besteht nur aus Leerzeichen", given: { name: "   ", email: EMAIL, consent: true }, missing: "name", then: { name: NAME } },
    { what: "Die E-Mail fehlt", given: { name: NAME, consent: true }, missing: "email", then: { email: EMAIL } },
    { what: "Die E-Mail ist ungültig, und der Haken fehlt", given: { name: NAME, email: "max.kunde.example" }, missing: "email", then: { email: EMAIL, consent: true } },
    { what: "Der Haken fehlt", given: { name: NAME, email: EMAIL }, missing: "consent", then: { consent: true } },
  ]) {
    test(`${what}: Fokus und Hinweis am ersten fehlenden Feld, nichts geht hinaus, und nach dem Ausfüllen klappt der Kauf`, async () => {
      await visit(STARTER_SEARCH, async ({ tab, readyRequests }) => {
        await shownOrder(tab);
        await fill(tab, given);
        const before = await tab.evaluate(`${field(missing)} ? ${wordsAtField(missing)} : null`);
        await buy(tab);
        await tab.until(`Das Feld ${missing} hat den Fokus`, `document.activeElement === ${field(missing)}`);
        await tab.until(`Am Feld ${missing} steht ein Hinweis`, `${wordsAtField(missing)}.length > ${before.length}`);
        await assertNothingSent({ tab, readyRequests });

        await fill(tab, then);
        await buy(tab);
        assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
      });
    });
  }

  test("Die Kartendaten sind unvollständig: Der Hinweis steht am Zahlungsfeld, nichts geht hinaus, und mit vollständiger Karte klappt der Kauf", async () => {
    await visit(STARTER_SEARCH, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await cardAtStripe(tab, { complete: false });
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab);
      await tab.until("Der Hinweis von Stripe steht da", `${SHOWN}.messages.some((message) => message.includes(${JSON.stringify(CARD_INCOMPLETE)}))`);
      assert.equal(await tab.evaluate(`(${nearestToPaymentField})(${JSON.stringify(CARD_INCOMPLETE)})`), "IFRAME", "Der Hinweis steht nicht am Zahlungsfeld");
      await assertNothingSent({ tab, readyRequests });

      await cardAtStripe(tab, { complete: true });
      await buy(tab);
      assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
    });
  });

  test("Der Server kann die Zustimmung nicht festhalten: Bei Stripe wird nicht bezahlt", async () => {
    await visit({ ...STARTER_SEARCH, ready: json(HTTP.badGateway, { error: "billing_unavailable" }) }, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab);
      await tab.until("Stripe weiß, dass die Aktualisierung über den Server gescheitert ist", `window.__stripeAttrappe.serverUpdates.includes("error")`);
      await tab.settle();
      assert.equal(readyRequests.length, 1);
      assert.deepEqual((await seenByStripe(tab)).confirmations, []);
    });
  });

  test("Der Betrag ändert sich zwischen Klick und Bestätigung: Es wird nicht bezahlt, der neue Betrag und eine Meldung stehen da, erst ein zweiter Klick bezahlt ihn", async () => {
    const changed = { month: amount("5,15 €"), setup: amount("2,24 €"), today: amount("7,39 €") };
    await visit(STARTER_SEARCH, async ({ tab, answerWith }) => {
      assertAmounts(await shownOrder(tab), STARTER);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      answerWith({ session: sessionOf(changed) });
      await buy(tab);
      await tab.until("Eine Meldung erklärt, warum noch nicht bezahlt ist", `window.__stripeAttrappe.serverUpdates.length === 1 && ${SHOWN}.messages.length > 0`);
      await tab.settle();
      assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Stripe bucht einen Betrag ab, den der Käufer beim Klick nicht gesehen hat");
      assertAmounts(await tab.evaluate(SHOWN), changed);

      await buy(tab);
      assert.deepEqual(await confirmedPurchases(tab), [purchase({ total: changed.today.amount, serverUpdates: ["success", "success"] })]);
    });
  });
});

describe("/app/bezahlen: Kaufen als angemeldeter Kunde ohne Abo", { skip: SKIP }, () => {
  test("Er sieht Tarif, Beträge, Verlängerung und Kündbarkeit, aber nichts vom Anlegen eines Kontos und keine Anmeldung", async () => {
    await visit({ ...STARTER_SEARCH, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) }, async ({ tab }) => {
      const { text, links } = await shownOrder(tab);
      assertSummary(await bookingSummary(tab, "de"), { plan: "Starter", amounts: STARTER });
      assert.doesNotMatch(text, /Konto anlegen|schon ein Konto|legst du .*Konto/i, "Er hat schon ein Konto");
      assert.deepEqual(links.filter(({ href }) => new URL(href).pathname === "/auth/login"), [], "Er ist schon angemeldet");
    });
  });

  test("Er sieht weder Name noch E-Mail als Feld und bezahlt mit der E-Mail seines Kontos, ohne dass Stripe einen Namen bekommt", async () => {
    await visit({ ...STARTER_SEARCH, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) }, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, { consent: true });
      const fields = await tab.evaluate(`[...document.querySelectorAll("main input")].filter((input) => input.checkVisibility()).map(({ type }) => type)`);
      assert.deepEqual(fields, ["checkbox"], "Außer dem Haken gibt es kein Feld");
      await buy(tab);
      assert.deepEqual(await confirmedPurchases(tab), [purchase({ email: ACCOUNT_EMAIL, name: null })]);
      assert.equal(readyRequests.length, 1);
      const { email = ACCOUNT_EMAIL, ...rest } = readyRequests[0].body;
      assert.deepEqual({ email, ...rest }, { kasse: KASSE, email: ACCOUNT_EMAIL, sprache: "de", zustimmung: { fassung: CONSENT.fassung } });
    });
  });
});
