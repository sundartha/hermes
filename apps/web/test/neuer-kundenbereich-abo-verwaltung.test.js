import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CANCELLED,
  PAID_INVOICES,
  PAYMENT_OPEN,
  PERIOD_END_DAY,
  PRO_UNTIL_STARTER,
  RUNNING_SUBSCRIPTION,
  SKIP,
  subscriptionWindow,
  runningSubscription,
  shownManagement,
} from "./bezahlseite.js";
import { RESTORED_FROM_CACHE } from "./neuer-kundenbereich-im-browser.js";
import { STRIPE_JS } from "./stripe-attrappe.js";

const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const LATER_THAN_PERIOD_END = 1_802_000_000;
const LONGEST_INVOICE_ROW = 45;
const DECEMBER = Object.freeze({ day: "15. Dezember 2026", amount: "6,12 €" });
const NOVEMBER = Object.freeze({ day: "15. November 2026", amount: "8,31 €" });
const HELPS = /(?:neu|änder|ander).{0,30}Zahlungsmittel|Zahlungsmittel.{0,40}(?:änder|neu|ander|hinterleg)/i;
const PROMISES_PAYMENT = /sofort|hilft|abgebucht/i;
const PAYMENT_FAILED = /Zahlung.{0,40}(?:nicht geklappt|offen)|offene Zahlung/i;

const visitWindow = subscriptionWindow();
const visit = ({ lang = "de", ...given }, check) =>
  visitWindow({ subscription: RUNNING_SUBSCRIPTION, browserLanguage: BROWSER_LANGUAGE[lang], ...given }, check);

const near = (one, other) => new RegExp(`${one}.{0,40}${other}|${other}.{0,40}${one}`, "i");
const timesShown = (text, part) => text.split(part).length - 1;

function invoiceRow(text, { day }) {
  const start = text.lastIndexOf(day);
  assert.ok(start >= 0, `Die Rechnung vom ${day} fehlt (gesehen: ${text})`);
  const [row] = text.slice(start + day.length, start + LONGEST_INVOICE_ROW).split(/\d+\. \p{Lu}\p{Ll}+ \d{4}/u);
  return row;
}

const pdfLinks = ({ links }) => links.map(({ href }) => href).filter((href) => href.startsWith("https://pay.stripe.test/"));

describe("/app, Fenster „Dein Abo“: Der Kunde sieht sein laufendes Abo", { skip: SKIP }, () => {
  for (const { lang, search, given, name, other, status, price, next, method } of [
    { lang: "de", search: "?tarif=business", given: {}, name: "Starter", other: "Pro", status: /\baktiv\b/i, price: near("Monat", "4,99 €"), next: near(PERIOD_END_DAY.de, "5,94 €"), method: /Zahlungsmittel.{0,20}Karte.{0,20}4242/i },
    { lang: "en", search: "?tarif=starter", given: { planSlug: "business", priceCents: 999 }, name: "Pro", other: "Starter", status: /\bactive\b/i, price: near("month", "€9\\.99"), next: near(PERIOD_END_DAY.en, "€5\\.94"), method: /Payment method.{0,20}Card.{0,20}4242/i },
  ]) {
    test(`${name} (${lang}): Tarif, Preis, nächste Abbuchung und Karte kommen vom Server, ein anderer Tarif in der Adresse ändert nichts, und nichts lädt zum Kauf ein`, async () => {
      await visit({ lang, page: "/app/bezahlen", search, subscription: runningSubscription(given) }, async ({ tab, orders }) => {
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
});

const [DECEMBER_INVOICE, NOVEMBER_INVOICE] = PAID_INVOICES;
const [OPEN_INVOICE] = PAYMENT_OPEN.invoices;

function assertDiffersFromPaid(text) {
  const words = (invoice) => invoiceRow(text, invoice).replace(/[\d.,]+\s€|PDF/g, "").trim();
  assert.notEqual(words(DECEMBER), words(NOVEMBER), `Die unbezahlte Rechnung sieht aus wie eine bezahlte (gesehen: ${text})`);
}

function assertMethodReadable(text, expected) {
  assert.match(text, expected);
  assert.doesNotMatch(text, /sepa_debit|neue_art|•(?!\s?[•\d])/, "Die Seite zeigt den technischen Namen oder Punkte ohne Ziffern");
}

const PAYMENT_METHODS = [
  {
    what: "Zahlungsmittel ist Lastschrift: Es steht lesbar da, ohne technischen Namen",
    given: { paymentMethod: { type: "sepa_debit", last4: "3000" } },
    check: ({ text }) => assertMethodReadable(text, /Zahlungsmittel.{0,20}Lastschrift.{0,20}3000/i),
  },
  {
    what: "Zahlungsmittel ist PayPal ohne letzte Stellen: Es steht lesbar da",
    given: { paymentMethod: { type: "paypal", last4: null } },
    check: ({ text }) => assertMethodReadable(text, /Zahlungsmittel.{0,20}PayPal/i),
  },
  {
    what: "Die Seite kennt die Art des Zahlungsmittels nicht: Der technische Name steht nicht da",
    given: { paymentMethod: { type: "neue_art", last4: null } },
    check: ({ text }) => assertMethodReadable(text, /Zahlungsmittel/i),
  },
];

const ENDING_OR_CHANGE = [
  {
    what: "Gratis-Testphase ohne Zahlungsmittel: Tarif, „aktiv“ und Rechnungen stehen da, ohne nächste Abbuchung und ohne Fehlermeldung",
    given: { nextCharge: null, paymentMethod: null, invoices: PAID_INVOICES },
    check({ title, text, messages }) {
      assert.match(title, /\bStarter\b/, "Der Tarif des Abos fehlt");
      assert.match(text, /\baktiv\b/i, "Es steht nicht da, dass das Abo aktiv ist");
      for (const { day, amount } of [DECEMBER, NOVEMBER]) assert.ok(invoiceRow(text, { day }).includes(amount), `Die Rechnung vom ${day} über ${amount} fehlt (gesehen: ${text})`);
      assert.doesNotMatch(text, /Abbuchung|15\. Januar/i, "Die Seite kündigt eine Abbuchung an, die es nicht gibt");
      assert.deepEqual(messages, [], "Die Seite zeigt eine Meldung, obwohl alles in Ordnung ist");
    },
  },
  {
    what: "Gekündigt: Das Ende steht da und keine weitere Abbuchung",
    given: CANCELLED,
    check({ text }) {
      assert.match(text, /Endet am 15\. Januar/i);
      assert.doesNotMatch(text, /nächste Abbuchung|(?<!endet )am 15\. Januar(?: 2027)?:? [\d,]+ €/i, "Die Seite kündigt eine Abbuchung an, die es nicht mehr gibt");
    },
  },
  {
    what: "Das Abo endet erst nach dem nächsten Monat: Das Ende und die Abbuchung, die vorher noch kommt, stehen da",
    given: { cancelAt: LATER_THAN_PERIOD_END },
    check({ text }) {
      assert.match(text, /Endet am 7\. Februar/i);
      assert.match(text, near(PERIOD_END_DAY.de, "5,94 €"), "Die Seite verschweigt eine Abbuchung, die der Server nennt");
    },
  },
  {
    what: "Pro läuft, Starter ist vorgemerkt: Pro gilt noch, und es steht da, ab wann Starter gilt",
    given: PRO_UNTIL_STARTER,
    check({ title, text }) {
      assert.match(title, /\bPro\b/, "Bis zum Wechsel gilt Pro");
      assert.match(text, /ab (?:dem )?15\. Januar.{0,40}Starter|Starter.{0,60}ab (?:dem )?15\. Januar/i);
    },
  },
];

const INVOICES = [
  {
    what: "Zu einer Rechnung gibt es kein PDF: Sie steht ohne Verweis da",
    given: { invoices: [{ ...DECEMBER_INVOICE, pdfUrl: null }, NOVEMBER_INVOICE] },
    check(seen) {
      const row = invoiceRow(seen.text, DECEMBER);
      assert.ok(row.includes(DECEMBER.amount), `Die Rechnung ohne PDF fehlt (gesehen: ${seen.text})`);
      assert.doesNotMatch(row, /PDF/, "Bei der Rechnung ohne PDF steht ein Verweis");
      assert.deepEqual(pdfLinks(seen), [NOVEMBER_INVOICE.pdfUrl]);
    },
  },
  {
    what: "Das Abo ist aktiv, die Lastschrift ist noch unterwegs: Die Rechnung ist nicht als „offen“ markiert, denn der Kunde muss nichts tun, sieht aber auch nicht bezahlt aus",
    given: { invoices: [{ ...DECEMBER_INVOICE, status: "open" }, NOVEMBER_INVOICE] },
    check({ text }) {
      assertDiffersFromPaid(text);
      assert.doesNotMatch(invoiceRow(text, DECEMBER), /\boffen\b/i);
      assert.match(text, /\baktiv\b/i);
      assert.doesNotMatch(text, PAYMENT_FAILED);
    },
  },
  {
    what: "Neben der offenen Rechnung ist eine aus einem früheren Abo unbezahlt: Als offene Zahlung steht nur die des laufenden Abos da",
    given: { ...PAYMENT_OPEN, invoices: [OPEN_INVOICE, { ...NOVEMBER_INVOICE, status: "open" }] },
    check({ text }) {
      assert.ok(timesShown(text, DECEMBER.amount) > 1, `Der offene Betrag fehlt (gesehen: ${text})`);
      assert.equal(timesShown(text, NOVEMBER.amount), 1, "Die Seite nennt eine Rechnung als offen, die das neue Zahlungsmittel nicht bezahlt");
    },
  },
  {
    what: "Die Rechnung gilt bei Stripe als uneinbringlich: Sie ist als unbezahlt zu erkennen, die Seite verspricht nicht, dass ein neues Zahlungsmittel sie bezahlt, und nennt den Kontakt",
    given: { ...PAYMENT_OPEN, invoices: [{ ...DECEMBER_INVOICE, status: "uncollectible" }, NOVEMBER_INVOICE] },
    check({ text, links }) {
      assertDiffersFromPaid(text);
      assert.match(text, PAYMENT_FAILED);
      assert.doesNotMatch(text, PROMISES_PAYMENT);
      assert.ok(links.some(({ href }) => href.startsWith("mailto:")), "Der Kunde erfährt nicht, an wen er sich wenden kann");
    },
  },
];

const OPEN_PAYMENTS = [
  {
    what: "Ein Teil ist schon bezahlt: Als offen steht nur der Rest da, denn nur den bucht Stripe ab",
    given: { ...PAYMENT_OPEN, invoices: [{ ...OPEN_INVOICE, dueCents: 412 }, NOVEMBER_INVOICE] },
    check({ text }) {
      assert.ok(text.includes("4,12 €"), `Der Rest fehlt (gesehen: ${text})`);
      assert.ok(timesShown(text, DECEMBER.amount) <= 1, "Die ganze Rechnung steht als offener Betrag da");
    },
  },
  {
    what: "Zwei Rechnungen sind offen: Beide stehen mit Betrag und Datum als offene Zahlung da",
    given: { ...PAYMENT_OPEN, invoices: [OPEN_INVOICE, { ...NOVEMBER_INVOICE, status: "open", dueCents: NOVEMBER_INVOICE.amountCents }] },
    check({ text }) {
      for (const part of ["6,12 €", "15. Dezember", "8,31 €", "15. November"]) {
        assert.ok(timesShown(text, part) > 1, `„${part}“ steht nur in der Rechnungsliste, nicht bei der offenen Zahlung (gesehen: ${text})`);
      }
    },
  },
  {
    what: "Eine Zahlung ist offen: Die Seite sagt, welcher Betrag von wann offen ist und dass ein neues Zahlungsmittel hilft, und markiert nur die offene Rechnung",
    given: PAYMENT_OPEN,
    check({ text }) {
      assert.match(text, PAYMENT_FAILED);
      assert.ok(timesShown(text, DECEMBER.amount) > 1, `Außer in der Rechnungsliste steht nirgends, dass ${DECEMBER.amount} offen sind (gesehen: ${text})`);
      assert.ok(timesShown(text, "15. Dezember") > 1, "Außer in der Rechnungsliste steht nirgends, von wann die offene Zahlung ist");
      assert.match(text, HELPS, "Der Kunde erfährt nicht, dass ein neues Zahlungsmittel hilft");
      assert.match(text, /4242/, "Der Kunde erfährt nicht, welches Zahlungsmittel hinterlegt ist");
      assert.match(invoiceRow(text, DECEMBER), /offen/i, "Die offene Rechnung ist nicht markiert");
      assert.doesNotMatch(invoiceRow(text, NOVEMBER), /offen/i, "Eine bezahlte Rechnung ist als offen markiert");
      assert.doesNotMatch(text, /\baktiv\b/i, "Trotz offener Zahlung steht „aktiv“ da");
    },
  },
  {
    what: "Eine Zahlung ist offen, und kein Zahlungsmittel ist hinterlegt: Die Seite nennt keines, sagt aber, dass ein neues hilft",
    given: { ...PAYMENT_OPEN, paymentMethod: null },
    check({ text }) {
      assert.match(text, PAYMENT_FAILED);
      assert.match(text, HELPS);
      assert.doesNotMatch(text, /••|\bKarte\b|Lastschrift|PayPal/i, "Die Seite nennt ein Zahlungsmittel, das es nicht gibt");
    },
  },
  {
    what: "Der Server nennt keine offene Rechnung (etwa bei pausiertem Abo): Die offene Zahlung steht ohne erfundenen Betrag da",
    given: { ...PAYMENT_OPEN, invoices: PAID_INVOICES },
    check({ text }) {
      assert.match(text, PAYMENT_FAILED);
      assert.equal(timesShown(text, DECEMBER.amount), 1, "Eine bezahlte Rechnung steht als offener Betrag da");
      assert.ok(timesShown(text, "4,99 €") <= 1, "Der Monatspreis steht noch einmal als offener Betrag da");
    },
  },
  {
    what: "Eine Zahlung ist offen und das Abo gekündigt: Das Ende und die offene Zahlung stehen da",
    given: { ...PAYMENT_OPEN, ...CANCELLED },
    check({ text }) {
      assert.match(text, /Endet am 15\. Januar/i);
      assert.match(text, PAYMENT_FAILED);
    },
  },
];

describe("/app, Fenster „Dein Abo“: Jeder Zustand des Abos steht richtig da", { skip: SKIP }, () => {
  test("Holt das offene Fenster einen neuen Stand, zeigt es ihn", async (context) => {
    await visit({}, async ({ tab, answerWith }) => {
      await shownManagement(tab);
      for (const { what, given, check } of [...PAYMENT_METHODS, ...ENDING_OR_CHANGE, ...INVOICES, ...OPEN_PAYMENTS]) {
        await context.test(what, async () => {
          answerWith({ subscription: runningSubscription(given) });
          await tab.evaluate(RESTORED_FROM_CACHE);
          check(await shownManagement(tab));
        });
      }
    });
  });
});
