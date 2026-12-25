import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CANCELLED,
  HTTP,
  PAID_INVOICES,
  PAYMENT_OPEN,
  PERIOD_END_DAY,
  PRO_UNTIL_STARTER,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  json,
  paymentPage,
  runningSubscription,
  shownManagement,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { account } from "./neuer-kundenbereich-im-browser.js";
import { STRIPE_JS } from "./stripe-attrappe.js";

const STATE_PATH = "/api/self-service/state";
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const LATER_THAN_PERIOD_END = 1_802_000_000;
const LONGEST_INVOICE_ROW = 45;
const DECEMBER = Object.freeze({ day: "15. Dezember 2026", amount: "6,12 €" });
const NOVEMBER = Object.freeze({ day: "15. November 2026", amount: "8,31 €" });
const HELPS = /(?:neu|änder|ander).{0,30}Zahlungsmittel|Zahlungsmittel.{0,40}(?:änder|neu|ander|hinterleg)/i;
const HELPS_EN = /(?:new|different|another|change|update).{0,30}payment method/i;
const PAYMENT_FAILED = /Zahlung.{0,40}(?:nicht geklappt|offen)|offene Zahlung/i;

const talkTime = (options) => (language) => json(HTTP.ok, JSON.parse(account({ language, planSlug: "starter", includedMinutes: 30, remainingMinutes: 9, ...options }).body));
const TALK_TIME_USED = /Gesprächszeit.{0,40}\b70\s?%/i;

const visitPaymentSite = paymentPage("bezahlen-verwaltung-");
const visit = ({ lang = "de", ...given }, check) =>
  visitPaymentSite({ subscription: RUNNING_SUBSCRIPTION, state: talkTime(), browserLanguage: BROWSER_LANGUAGE[lang], ...given }, check);

const near = (one, other) => new RegExp(`${one}.{0,40}${other}|${other}.{0,40}${one}`, "i");
const timesShown = (text, part) => text.split(part).length - 1;

function invoiceRow(text, { day }) {
  const start = text.lastIndexOf(day);
  assert.ok(start >= 0, `Die Rechnung vom ${day} fehlt (gesehen: ${text})`);
  const [row] = text.slice(start + day.length, start + LONGEST_INVOICE_ROW).split(/\d+\. \p{Lu}\p{Ll}+ \d{4}/u);
  return row;
}

const pdfLinks = ({ links }) => links.map(({ href }) => href).filter((href) => href.startsWith("https://pay.stripe.test/"));

describe("/neu/app/bezahlen: Der Kunde sieht sein laufendes Abo", { skip: SKIP }, () => {
  for (const { lang, search, given, name, other, status, price, next, method } of [
    { lang: "de", search: "?tarif=business", given: {}, name: "Starter", other: "Pro", status: /\baktiv\b/i, price: near("Monat", "4,99 €"), next: near(PERIOD_END_DAY.de, "5,94 €"), method: /Zahlungsmittel.{0,20}Karte.{0,20}4242/i },
    { lang: "en", search: "?tarif=starter", given: { planSlug: "business", priceCents: 999 }, name: "Pro", other: "Starter", status: /\bactive\b/i, price: near("month", "€9\\.99"), next: near(PERIOD_END_DAY.en, "€5\\.94"), method: /Payment method.{0,20}Card.{0,20}4242/i },
  ]) {
    test(`${name} (${lang}): Tarif, Preis, nächste Abbuchung und Karte kommen vom Server, ein anderer Tarif in der Adresse ändert nichts, und nichts lädt zum Kauf ein`, async () => {
      await visit({ lang, search, subscription: runningSubscription(given) }, async ({ tab, orders }) => {
        const seen = await shownManagement(tab);
        assert.match(seen.title, new RegExp(`\\b${name}\\b`), "Der Tarif des Abos fehlt");
        assert.doesNotMatch(seen.title, new RegExp(`\\b${other}\\b`), "Der Tarif kommt aus der Adresse statt vom Server");
        assert.match(seen.text, status, "Es steht nicht da, dass das Abo aktiv ist");
        assert.match(seen.text, price, "Der Monatspreis fehlt");
        assert.match(seen.text, next, "Datum und Betrag der nächsten Abbuchung fehlen");
        assert.match(seen.text, method, "Das Zahlungsmittel fehlt");
        assert.equal(seen.lang, lang);
        assert.deepEqual(orders, [], "Für einen Kunden mit Abo wird eine neue Stripe-Sitzung bestellt");
        assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js wird ohne Zahlungsfeld geladen");
      });
    });
  }

  test("Rechnungen stehen mit Datum, Betrag und dem Verweis auf das PDF da", async () => {
    await visit({ subscription: runningSubscription({ invoices: PAID_INVOICES }) }, async ({ tab }) => {
      const seen = await shownManagement(tab);
      for (const invoice of [DECEMBER, NOVEMBER]) assert.ok(invoiceRow(seen.text, invoice).includes(invoice.amount), `Bei der Rechnung vom ${invoice.day} fehlt ${invoice.amount} (gesehen: ${seen.text})`);
      assert.deepEqual(pdfLinks(seen), PAID_INVOICES.map(({ pdfUrl }) => pdfUrl));
    });
  });

  test("Gibt es zu einer Rechnung kein PDF, steht sie ohne Verweis da", async () => {
    const [latest, earlier] = PAID_INVOICES;
    await visit({ subscription: runningSubscription({ invoices: [{ ...latest, pdfUrl: null }, earlier] }) }, async ({ tab }) => {
      const seen = await shownManagement(tab);
      const row = invoiceRow(seen.text, DECEMBER);
      assert.ok(row.includes(DECEMBER.amount), `Die Rechnung ohne PDF fehlt (gesehen: ${seen.text})`);
      assert.doesNotMatch(row, /PDF/, "Bei der Rechnung ohne PDF steht ein Verweis");
      assert.deepEqual(pdfLinks(seen), [earlier.pdfUrl]);
    });
  });

  for (const { what, paymentMethod, expected } of [
    { what: "Lastschrift", paymentMethod: { type: "sepa_debit", last4: "3000" }, expected: /Zahlungsmittel.{0,20}Lastschrift.{0,20}3000/i },
    { what: "PayPal, ohne letzte Stellen", paymentMethod: { type: "paypal", last4: null }, expected: /Zahlungsmittel.{0,20}PayPal/i },
    { what: "eine Art, die die Seite nicht kennt", paymentMethod: { type: "neue_art", last4: null }, expected: /Zahlungsmittel/i },
  ]) {
    test(`Zahlungsmittel ist ${what}: Es steht lesbar da, ohne technischen Namen`, async () => {
      await visit({ subscription: runningSubscription({ paymentMethod }) }, async ({ tab }) => {
        const { text } = await shownManagement(tab);
        assert.match(text, expected);
        assert.doesNotMatch(text, /sepa_debit|neue_art|•(?!\s?[•\d])/, "Die Seite zeigt den technischen Namen oder Punkte ohne Ziffern");
      });
    });
  }
});

describe("/neu/app/bezahlen: Verbrauchte Gesprächszeit", { skip: SKIP }, () => {
  test("Von 30 Minuten sind 9 übrig: 70 % sind verbraucht", async () => {
    await visit({}, async ({ tab }) => {
      await tab.until("70 % verbrauchte Gesprächszeit stehen da", `${TALK_TIME_USED}.test(${SHOWN}.text)`);
      await shownManagement(tab);
    });
  });

  for (const [what, state] of [
    ["Das Konto ist nicht freigeschaltet (403)", json(HTTP.forbidden, { error: "tenant_not_active" })],
    ["Der Server kennt sie nicht", talkTime({ remainingMinutes: null })],
    ["Der Server hat eine Störung (500)", json(HTTP.serverError, { error: "internal" })],
    ["Der Server antwortet nicht", NO_ANSWER],
  ]) {
    test(`${what}: Nur die Gesprächszeit fehlt, das Abo steht vollständig da`, async () => {
      await visit({ state, subscription: runningSubscription({ invoices: PAID_INVOICES }) }, async ({ tab }) => {
        await shownManagement(tab);
        assert.ok(tab.requests.some((url) => new URL(url).pathname === STATE_PATH), "Die Seite fragt nicht nach der Gesprächszeit, der Test misst nichts");
        const { text } = await shownManagement(tab);
        assert.doesNotMatch(text, /Gesprächszeit|%/i, "Die Seite nennt eine Gesprächszeit, die sie nicht kennt");
        assert.match(text, near(PERIOD_END_DAY.de, "5,94 €"), "Die nächste Abbuchung fehlt");
        assert.ok(invoiceRow(text, DECEMBER).includes(DECEMBER.amount), "Die Rechnungen fehlen");
      });
    });
  }
});

describe("/neu/app/bezahlen: Kündigung oder Wechsel ist vorgemerkt", { skip: SKIP }, () => {
  for (const { lang, ends, charge } of [
    { lang: "de", ends: /Endet am 15\. Januar/i, charge: /nächste Abbuchung|(?<!endet )am 15\. Januar(?: 2027)?:? [\d,]+ €/i },
    { lang: "en", ends: /Ends on January 15/i, charge: /next charge|(?<!ends )on January 15(?:, 2027)?:? €/i },
  ]) {
    test(`Gekündigt (${lang}): Das Ende steht da und keine weitere Abbuchung`, async () => {
      await visit({ lang, subscription: runningSubscription(CANCELLED) }, async ({ tab }) => {
        const { text } = await shownManagement(tab);
        assert.match(text, ends);
        assert.doesNotMatch(text, charge, "Die Seite kündigt eine Abbuchung an, die es nicht mehr gibt");
      });
    });
  }

  test("Das Abo endet erst nach dem nächsten Monat: Das Ende und die Abbuchung, die vorher noch kommt, stehen da", async () => {
    await visit({ subscription: runningSubscription({ cancelAt: LATER_THAN_PERIOD_END }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.match(text, /Endet am 7\. Februar/i);
      assert.match(text, near(PERIOD_END_DAY.de, "5,94 €"), "Die Seite verschweigt eine Abbuchung, die der Server nennt");
    });
  });

  for (const { lang, change } of [
    { lang: "de", change: /ab (?:dem )?15\. Januar.{0,40}Starter|Starter.{0,60}ab (?:dem )?15\. Januar/i },
    { lang: "en", change: /from January 15.{0,40}Starter|Starter.{0,60}from January 15/i },
  ]) {
    test(`Pro läuft, Starter ist vorgemerkt (${lang}): Pro gilt noch, und es steht da, ab wann Starter gilt`, async () => {
      await visit({ lang, subscription: runningSubscription(PRO_UNTIL_STARTER) }, async ({ tab }) => {
        const { title, text } = await shownManagement(tab);
        assert.match(title, /\bPro\b/, "Bis zum Wechsel gilt Pro");
        assert.match(text, change);
      });
    });
  }
});

const [DECEMBER_INVOICE, NOVEMBER_INVOICE] = PAID_INVOICES;
const PROMISES_PAYMENT = /sofort|hilft|abgebucht/i;

async function rowDiffersFromPaid(tab, row) {
  const { text } = await shownManagement(tab);
  const words = (value) => value.replace(/[\d.,]+\s€|PDF/g, "").trim();
  const [unpaid, paid] = [row, NOVEMBER].map((invoice) => words(invoiceRow(text, invoice)));
  assert.notEqual(unpaid, paid, `Die unbezahlte Rechnung sieht aus wie eine bezahlte (gesehen: ${text})`);
  return { text, unpaid };
}

describe("/neu/app/bezahlen: Rechnungen, die ein neues Zahlungsmittel nicht bezahlt", { skip: SKIP }, () => {
  test("Das Abo ist aktiv, die Lastschrift ist noch unterwegs: Die Rechnung ist nicht als „offen“ markiert, denn der Kunde muss nichts tun, sieht aber auch nicht bezahlt aus", async () => {
    await visit({ subscription: runningSubscription({ invoices: [{ ...DECEMBER_INVOICE, status: "open" }, NOVEMBER_INVOICE] }) }, async ({ tab }) => {
      const { text, unpaid } = await rowDiffersFromPaid(tab, DECEMBER);
      assert.doesNotMatch(unpaid, /\boffen\b/i);
      assert.match(text, /\baktiv\b/i);
      assert.doesNotMatch(text, PAYMENT_FAILED);
    });
  });

  test("Neben der offenen Rechnung ist eine aus einem früheren Abo unbezahlt: Als offene Zahlung steht nur die des laufenden Abos da", async () => {
    const earlier = { ...NOVEMBER_INVOICE, status: "open" };
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, invoices: [PAYMENT_OPEN.invoices[0], earlier] }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.ok(timesShown(text, DECEMBER.amount) > 1, `Der offene Betrag fehlt (gesehen: ${text})`);
      assert.equal(timesShown(text, NOVEMBER.amount), 1, "Die Seite nennt eine Rechnung als offen, die das neue Zahlungsmittel nicht bezahlt");
    });
  });

  test("Die Rechnung gilt bei Stripe als uneinbringlich: Sie ist als unbezahlt zu erkennen, die Seite verspricht nicht, dass ein neues Zahlungsmittel sie bezahlt, und nennt den Kontakt", async () => {
    const uncollectible = { ...DECEMBER_INVOICE, status: "uncollectible" };
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, invoices: [uncollectible, NOVEMBER_INVOICE] }) }, async ({ tab }) => {
      const { text } = await rowDiffersFromPaid(tab, DECEMBER);
      assert.match(text, PAYMENT_FAILED);
      assert.doesNotMatch(text, PROMISES_PAYMENT);
      const { links } = await tab.evaluate(SHOWN);
      assert.ok(links.some(({ href }) => href.startsWith("mailto:")), "Der Kunde erfährt nicht, an wen er sich wenden kann");
    });
  });

  for (const [lang, expected] of [["de", /[-−]4,99\s€/], ["en", /[-−]€4\.99/]]) {
    test(`Eine Gutschrift über 4,99 € (${lang}) steht als negativer Betrag richtig da`, async () => {
      await visit({ lang, subscription: runningSubscription({ priceCents: 511, invoices: [{ ...DECEMBER_INVOICE, amountCents: -499 }] }) }, async ({ tab }) => {
        const { text } = await shownManagement(tab);
        assert.match(text, expected);
      });
    });
  }
});

describe("/neu/app/bezahlen: Eine Zahlung ist offen", { skip: SKIP }, () => {
  test("Ein Teil ist schon bezahlt: Als offen steht nur der Rest da, denn nur den bucht Stripe ab", async () => {
    const [open, ...earlier] = PAYMENT_OPEN.invoices;
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, invoices: [{ ...open, dueCents: 412 }, ...earlier] }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.ok(text.includes("4,12 €"), `Der Rest fehlt (gesehen: ${text})`);
      assert.ok(timesShown(text, DECEMBER.amount) <= 1, "Die ganze Rechnung steht als offener Betrag da");
    });
  });

  test("Zwei Rechnungen sind offen: Beide stehen mit Betrag und Datum als offene Zahlung da", async () => {
    const [open] = PAYMENT_OPEN.invoices;
    const both = [open, { ...NOVEMBER_INVOICE, status: "open", dueCents: NOVEMBER_INVOICE.amountCents }];
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, invoices: both }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      for (const { amount, day } of [{ ...DECEMBER, day: "15. Dezember" }, { ...NOVEMBER, day: "15. November" }]) {
        assert.ok(timesShown(text, amount) > 1, `Außer in der Rechnungsliste steht nirgends, dass ${amount} offen sind (gesehen: ${text})`);
        assert.ok(timesShown(text, day) > 1, `Außer in der Rechnungsliste steht nirgends die offene Zahlung vom ${day}`);
      }
    });
  });

  test("Die Seite sagt, welcher Betrag von wann offen ist und dass ein neues Zahlungsmittel hilft, und markiert nur die offene Rechnung", async () => {
    await visit({ subscription: runningSubscription(PAYMENT_OPEN) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.match(text, PAYMENT_FAILED);
      assert.ok(timesShown(text, DECEMBER.amount) > 1, `Außer in der Rechnungsliste steht nirgends, dass ${DECEMBER.amount} offen sind (gesehen: ${text})`);
      assert.ok(timesShown(text, "15. Dezember") > 1, "Außer in der Rechnungsliste steht nirgends, von wann die offene Zahlung ist");
      assert.match(text, HELPS, "Der Kunde erfährt nicht, dass ein neues Zahlungsmittel hilft");
      assert.match(text, /4242/, "Der Kunde erfährt nicht, welches Zahlungsmittel hinterlegt ist");
      assert.match(invoiceRow(text, DECEMBER), /offen/i, "Die offene Rechnung ist nicht markiert");
      assert.doesNotMatch(invoiceRow(text, NOVEMBER), /offen/i, "Eine bezahlte Rechnung ist als offen markiert");
      assert.doesNotMatch(text, /\baktiv\b/i, "Trotz offener Zahlung steht „aktiv“ da");
    });
  });

  test("Auf Englisch steht dasselbe da", async () => {
    await visit({ lang: "en", subscription: runningSubscription(PAYMENT_OPEN) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.ok(timesShown(text, "€6.12") > 1, `Der offene Betrag fehlt (gesehen: ${text})`);
      assert.ok(timesShown(text, "December 15") > 1, "Das Datum der offenen Zahlung fehlt");
      assert.match(text, HELPS_EN);
    });
  });

  test("Ohne hinterlegtes Zahlungsmittel nennt die Seite keines, sagt aber, dass ein neues hilft", async () => {
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, paymentMethod: null }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.match(text, PAYMENT_FAILED);
      assert.match(text, HELPS);
      assert.doesNotMatch(text, /••|\bKarte\b|Lastschrift|PayPal/i, "Die Seite nennt ein Zahlungsmittel, das es nicht gibt");
    });
  });

  test("Nennt der Server keine offene Rechnung (etwa bei pausiertem Abo), steht die offene Zahlung ohne erfundenen Betrag da", async () => {
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, invoices: PAID_INVOICES }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.match(text, PAYMENT_FAILED);
      assert.equal(timesShown(text, DECEMBER.amount), 1, "Eine bezahlte Rechnung steht als offener Betrag da");
      assert.ok(timesShown(text, "4,99 €") <= 1, "Der Monatspreis steht noch einmal als offener Betrag da");
    });
  });

  test("Ist außerdem gekündigt, stehen das Ende und die offene Zahlung da", async () => {
    await visit({ subscription: runningSubscription({ ...PAYMENT_OPEN, ...CANCELLED }) }, async ({ tab }) => {
      const { text } = await shownManagement(tab);
      assert.match(text, /Endet am 15\. Januar/i);
      assert.match(text, PAYMENT_FAILED);
    });
  });
});
