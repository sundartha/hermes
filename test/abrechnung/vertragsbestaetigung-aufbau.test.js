import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { pruefeAgb, pruefeBelehrung, pruefeFusszeile, teileDerMail } from "../helpers/vertragsbestaetigung-teile.js";

const MITTAG = "2026-12-24T12:00:00Z";
const ZUSTIMMUNG = Object.freeze({
  de: "„Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.“",
  en: "“I expressly request that Sundartha begins providing the service before the withdrawal period expires. I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, and that my right of withdrawal expires once the service has been fully performed.”",
});
const BELEHRUNG_AB = Object.freeze({ de: "WIDERRUFSBELEHRUNG", en: "INSTRUCTIONS ON WITHDRAWAL" });

const vertragsmail = ({ sprache = "de", planSlug = "starter", preisCents = 499, abgeschlossen = MITTAG }) =>
  VORLAGEN.vertrag({ sprache, planSlug, vertragsschlussAt: new Date(abgeschlossen), daten: { preisCents } });

const zeilenVorDerBelehrung = ({ text }, sprache) => {
  const zeilen = text.split("\n").filter(Boolean);
  return zeilen.slice(0, zeilen.indexOf(BELEHRUNG_AB[sprache]));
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
      "Enthalten: 1 Rufnummer, 30 Gesprächsminuten im Monat",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
      "Alle Preise inklusive Mehrwertsteuer. Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
      "Zum Kundenbereich:",
      "https://app.sundartha.com/app",
      "BEGINN VOR ENDE DER WIDERRUFSFRIST",
      "Beim Kauf hast du erklärt:",
      ZUSTIMMUNG.de,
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
      "Enthalten: 1 Rufnummer, 120 Gesprächsminuten im Monat",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
      "Alle Preise inklusive Mehrwertsteuer. Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
      "Zum Kundenbereich:",
      "https://app.sundartha.com/app",
      "BEGINN VOR ENDE DER WIDERRUFSFRIST",
      "Beim Kauf hast du erklärt:",
      ZUSTIMMUNG.de,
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
      "Included: 1 phone number, 30 call minutes per month",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
      "All prices include VAT. If you redeemed a voucher, the amount actually charged is shown on your invoice.",
      "Go to your account:",
      "https://app.sundartha.com/app",
      "START BEFORE THE WITHDRAWAL PERIOD ENDS",
      "When purchasing you declared:",
      ZUSTIMMUNG.en,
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
      "Included: 1 phone number, 120 call minutes per month",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
      "All prices include VAT. If you redeemed a voucher, the amount actually charged is shown on your invoice.",
      "Go to your account:",
      "https://app.sundartha.com/app",
      "START BEFORE THE WITHDRAWAL PERIOD ENDS",
      "When purchasing you declared:",
      ZUSTIMMUNG.en,
    ],
  },
]) {
  test(`Die Vertragsbestätigung für ${fall} nennt vor der Widerrufsbelehrung genau die Vertragsdaten, den Gutscheinhinweis und die Zustimmung vom Kauf`, () => {
    const mail = vertragsmail(kauf);
    assert.equal(mail.subject, betreff);
    assert.deepEqual(zeilenVorDerBelehrung(mail, kauf.sprache), zeilen);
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
  test(`Die Vertragsbestätigung (${sprache}) enthält die ganze Widerrufsbelehrung der Website genau einmal, in drei Teilen und vor den AGB`, () => {
    pruefeBelehrung(teileDerMail(vertragsmail({ sprache }).text, sprache).belehrung, sprache);
  });

  test(`Die Vertragsbestätigung (${sprache}) enthält jeden übrigen AGB-Abschnitt der Website wörtlich mit Überschrift`, () => {
    pruefeAgb(teileDerMail(vertragsmail({ sprache }).text, sprache).agb, sprache);
  });

  test(`Nach den AGB folgt in der Vertragsbestätigung (${sprache}) nur die Fußzeile mit Firma, Anschrift, Kontakt, Impressum und Datenschutz`, () => {
    pruefeFusszeile(teileDerMail(vertragsmail({ sprache }).text, sprache).fuss, sprache);
  });
}
