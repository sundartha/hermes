import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { pruefeFusszeile } from "../helpers/vertragsbestaetigung-teile.js";

const MITTAG = "2026-12-24T12:00:00Z";
const HINWEIS_AUF_PDF = Object.freeze({
  de: "Die Widerrufsbelehrung und unsere AGB hängen als PDF an dieser E-Mail. Darin steht auch, dass wir auf deinen Wunsch sofort loslegen.",
  en: "The instructions on withdrawal and our terms are attached to this email as a PDF. It also records that we start right away at your request.",
});

const vertragsmail = ({ sprache = "de", planSlug = "starter", preisCents = 499, abgeschlossen = MITTAG }) =>
  VORLAGEN.vertrag({ sprache, planSlug, vertragsschlussAt: new Date(abgeschlossen), daten: { preisCents } });

const zeilenVorDerFusszeile = ({ text }) => {
  const zeilen = text.split("\n").filter(Boolean);
  return zeilen.slice(0, zeilen.indexOf("--"));
};

for (const { fall, kauf, betreff, zeilen } of [
  {
    fall: "Starter auf Deutsch",
    kauf: { sprache: "de", planSlug: "starter", preisCents: 499 },
    betreff: "Deine Bestellbestätigung für Hermes",
    zeilen: [
      "Dein Vertrag mit Hermes.",
      "Hallo,",
      "danke für deine Bestellung. Dein Abo läuft, und hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.",
      "Tarif: Hermes Starter",
      "Vertragsschluss: 24.12.2026",
      "Preis: 4,99 € im Monat",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer, 20 Gesprächsminuten im Monat",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
      "Alle Preise inklusive Mehrwertsteuer. Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
      "Zum Kundenbereich:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.de,
    ],
  },
  {
    fall: "Pro auf Deutsch",
    kauf: { sprache: "de", planSlug: "business", preisCents: 1999 },
    betreff: "Deine Bestellbestätigung für Hermes",
    zeilen: [
      "Dein Vertrag mit Hermes.",
      "Hallo,",
      "danke für deine Bestellung. Dein Abo läuft, und hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.",
      "Tarif: Hermes Pro",
      "Vertragsschluss: 24.12.2026",
      "Preis: 19,99 € im Monat",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer, 100 Gesprächsminuten im Monat",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
      "Alle Preise inklusive Mehrwertsteuer. Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
      "Zum Kundenbereich:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.de,
    ],
  },
  {
    fall: "Starter auf Englisch",
    kauf: { sprache: "en", planSlug: "starter", preisCents: 499 },
    betreff: "Your Hermes order confirmation",
    zeilen: [
      "Your Hermes contract.",
      "Hello,",
      "thank you for your order. Your subscription is running, and here is everything we agreed. Please keep this email.",
      "Plan: Hermes Starter",
      "Date of contract: 24 Dec 2026",
      "Price: €4.99 per month",
      "Set-up, one-off: €2.00",
      "Included: 1 phone number, 20 call minutes per month",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
      "All prices include VAT. If you redeemed a voucher, the amount actually charged is shown on your invoice.",
      "Go to your account:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.en,
    ],
  },
  {
    fall: "Pro auf Englisch",
    kauf: { sprache: "en", planSlug: "business", preisCents: 1999 },
    betreff: "Your Hermes order confirmation",
    zeilen: [
      "Your Hermes contract.",
      "Hello,",
      "thank you for your order. Your subscription is running, and here is everything we agreed. Please keep this email.",
      "Plan: Hermes Pro",
      "Date of contract: 24 Dec 2026",
      "Price: €19.99 per month",
      "Set-up, one-off: €2.00",
      "Included: 1 phone number, 100 call minutes per month",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
      "All prices include VAT. If you redeemed a voucher, the amount actually charged is shown on your invoice.",
      "Go to your account:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.en,
    ],
  },
]) {
  test(`Die Vertragsbestätigung für ${fall} nennt genau die Vertragsdaten, den Gutscheinhinweis und den Anhang mit Widerrufsbelehrung und AGB`, () => {
    const mail = vertragsmail(kauf);
    assert.equal(mail.subject, betreff);
    assert.deepEqual(zeilenVorDerFusszeile(mail), zeilen);
  });
}

for (const { fall, sprache, abgeschlossen, zeile } of [
  { fall: "im Winter eine Sekunde vor Mitternacht", sprache: "de", abgeschlossen: "2026-12-24T22:59:59Z", zeile: "Vertragsschluss: 24.12.2026" },
  { fall: "im Winter um Mitternacht", sprache: "de", abgeschlossen: "2026-12-24T23:00:00Z", zeile: "Vertragsschluss: 25.12.2026" },
  { fall: "im Sommer eine Sekunde vor Mitternacht", sprache: "de", abgeschlossen: "2026-07-01T21:59:59Z", zeile: "Vertragsschluss: 01.07.2026" },
  { fall: "im Sommer um Mitternacht, auf Englisch", sprache: "en", abgeschlossen: "2026-07-01T22:00:00Z", zeile: "Date of contract: 2 Jul 2026" },
]) {
  test(`Kauf ${fall} in Berlin: die Vertragsbestätigung nennt den Tag, der dann in Berlin gilt`, () => {
    const vertragsschluss = vertragsmail({ sprache, abgeschlossen }).text.split("\n").filter((text) => /^(Vertragsschluss|Date of contract):/.test(text));
    assert.deepEqual(vertragsschluss, [zeile]);
  });
}

for (const sprache of ["de", "en"]) {
  test(`Die Vertragsbestätigung (${sprache}) endet mit Firma, Anschrift, Kontakt, Impressum und Datenschutz`, () => {
    pruefeFusszeile(vertragsmail({ sprache }).text.split("\n\n--\n")[1], sprache);
  });
}
