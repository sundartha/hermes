import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { sichtbareZeilen, woerter } from "../helpers/mail-html.js";
import { pruefeFusszeile } from "../helpers/vertragsbestaetigung-teile.js";

const MITTAG = "2026-12-24T12:00:00Z";
const HINWEIS_AUF_PDF = Object.freeze({
  de: "Die Widerrufsbelehrung und unsere AGB hängen als PDF an dieser E-Mail. Darin steht auch, dass wir auf deinen Wunsch sofort loslegen.",
  en: "The instructions on withdrawal and our terms are attached to this email as a PDF. It also records that we start right away at your request.",
});

const vertragsmail = ({ sprache = "de", planSlug = "starter", preisCents = 499, minuten = 30, abgeschlossen = MITTAG }) =>
  VORLAGEN.vertrag({ sprache, planSlug, vertragsschlussAt: new Date(abgeschlossen), daten: { preisCents, minuten } });

const zeilenVorDerFusszeile = ({ text }) => {
  const zeilen = text.split("\n").filter(Boolean);
  return zeilen.slice(0, zeilen.indexOf("--"));
};

for (const { fall, kauf, betreff, zeilen } of [
  {
    fall: "Starter auf Deutsch",
    kauf: { sprache: "de", planSlug: "starter", preisCents: 499, minuten: 30 },
    betreff: "Deine Bestellbestätigung für Hermes",
    zeilen: [
      "Dein Vertrag mit Hermes.",
      "Hallo,",
      "danke für deine Bestellung. Dein Abo läuft, und hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.",
      "Tarif: Hermes Starter",
      "Vertragsschluss: 24.12.2026",
      "Preis: 4,99 € im Monat",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
      "Alle Preise inklusive Mehrwertsteuer.",
      "Zum Kundenbereich:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.de,
    ],
  },
  {
    fall: "Pro auf Deutsch",
    kauf: { sprache: "de", planSlug: "business", preisCents: 1999, minuten: 120 },
    betreff: "Deine Bestellbestätigung für Hermes",
    zeilen: [
      "Dein Vertrag mit Hermes.",
      "Hallo,",
      "danke für deine Bestellung. Dein Abo läuft, und hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.",
      "Tarif: Hermes Pro",
      "Vertragsschluss: 24.12.2026",
      "Preis: 19,99 € im Monat",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
      "Alle Preise inklusive Mehrwertsteuer.",
      "Zum Kundenbereich:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.de,
    ],
  },
  {
    fall: "Starter auf Englisch",
    kauf: { sprache: "en", planSlug: "starter", preisCents: 499, minuten: 30 },
    betreff: "Your Hermes order confirmation",
    zeilen: [
      "Your Hermes contract.",
      "Hello,",
      "thank you for your order. Your subscription is running, and here is everything we agreed. Please keep this email.",
      "Plan: Hermes Starter",
      "Date of contract: 24 Dec 2026",
      "Price: €4.99 per month",
      "Set-up, one-off: €2.00",
      "Included: 1 phone number",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
      "All prices include VAT.",
      "Go to your account:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.en,
    ],
  },
  {
    fall: "Pro auf Englisch",
    kauf: { sprache: "en", planSlug: "business", preisCents: 1999, minuten: 120 },
    betreff: "Your Hermes order confirmation",
    zeilen: [
      "Your Hermes contract.",
      "Hello,",
      "thank you for your order. Your subscription is running, and here is everything we agreed. Please keep this email.",
      "Plan: Hermes Pro",
      "Date of contract: 24 Dec 2026",
      "Price: €19.99 per month",
      "Set-up, one-off: €2.00",
      "Included: 1 phone number",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
      "All prices include VAT.",
      "Go to your account:",
      "https://app.sundartha.com/app",
      HINWEIS_AUF_PDF.en,
    ],
  },
]) {
  test(`Die Vertragsbestätigung für ${fall} nennt genau die Vertragsdaten, den Hinweis auf die Mehrwertsteuer und den Anhang mit Widerrufsbelehrung und AGB`, () => {
    const mail = vertragsmail(kauf);
    assert.equal(mail.subject, betreff);
    assert.deepEqual(zeilenVorDerFusszeile(mail), zeilen);
  });
}

for (const { fall, betraege, deutsch, englisch } of [
  {
    fall: "Kauf ohne Gutschein, Rechnung über 9,99 €",
    betraege: { einrichtungCents: 200, heuteCents: 999 },
    deutsch: ["Einrichtung, einmalig: 2,00 €", "Heute bezahlt: 9,99 €"],
    englisch: ["Set-up, one-off: €2.00", "Paid today: €9.99"],
  },
  {
    fall: "Kauf mit 100 % Rabatt, Rechnung über 0 €",
    betraege: { einrichtungCents: 0, heuteCents: 0 },
    deutsch: ["Einrichtung, einmalig: 0,00 €", "Heute bezahlt: 0,00 €"],
    englisch: ["Set-up, one-off: €0.00", "Paid today: €0.00"],
  },
  {
    fall: "Kauf mit 5 € festem Rabatt, Rechnung über 4,99 €",
    betraege: { einrichtungCents: 100, heuteCents: 499 },
    deutsch: ["Einrichtung, einmalig: 1,00 €", "Heute bezahlt: 4,99 €"],
    englisch: ["Set-up, one-off: €1.00", "Paid today: €4.99"],
  },
  {
    fall: "Bestätigung, vorgemerkt bevor Hermes die Beträge der Rechnung mitschrieb",
    betraege: {},
    deutsch: ["Einrichtung, einmalig: 2,00 €", "Enthalten: 1 Rufnummer"],
    englisch: ["Set-up, one-off: €2.00", "Included: 1 phone number"],
  },
]) {
  for (const { sprache, zeilen } of [
    { sprache: "de", zeilen: deutsch },
    { sprache: "en", zeilen: englisch },
  ]) {
    test(`${fall} (${sprache}): ab der Einrichtung steht in Text und HTML „${zeilen.join("“, dann „")}“`, () => {
      const mail = VORLAGEN.vertrag({ sprache, planSlug: "starter", vertragsschlussAt: new Date(MITTAG), daten: { preisCents: 799, minuten: null, ...betraege } });
      const text = mail.text.split("\n");
      const ab = text.findIndex((zeile) => /^(Einrichtung|Set-up),/.test(zeile));
      assert.deepEqual(text.slice(ab, ab + zeilen.length), zeilen);
      const html = woerter(sichtbareZeilen(mail).join("\n")).join(" ");
      const erwartet = woerter(zeilen.join("\n")).join(" ");
      assert.ok(html.includes(erwartet), `erwartet im HTML: „${erwartet}“, tatsächlich: „${html}“`);
    });
  }
}

for (const { fall, preis, deutsch, englisch } of [
  { fall: "ohne Gutschein", preis: { preisCents: 799 }, deutsch: "Preis: 7,99 € im Monat", englisch: "Price: €7.99 per month" },
  { fall: "mit dauerhaft 100 %", preis: { preisCents: 0 }, deutsch: "Preis: 0,00 € im Monat", englisch: "Price: €0.00 per month" },
  {
    fall: "mit 100 % nur im ersten Monat",
    preis: { preisCents: 0, danachCents: 799 },
    deutsch: "Preis: 0,00 € für einen Monat, danach 7,99 € im Monat",
    englisch: "Price: €0.00 for one month, then €7.99 per month",
  },
  {
    fall: "mit 50 % für drei Monate",
    preis: { preisCents: 399, danachCents: 799, rabattBis: "2027-03-24T10:00:00.000Z" },
    deutsch: "Preis: 3,99 € im Monat bis 24.03.2027, danach 7,99 € im Monat",
    englisch: "Price: €3.99 per month until 24 Mar 2027, then €7.99 per month",
  },
  { fall: "mit dauerhaft 5 € weniger", preis: { preisCents: 399 }, deutsch: "Preis: 3,99 € im Monat", englisch: "Price: €3.99 per month" },
]) {
  for (const { sprache, zeile } of [
    { sprache: "de", zeile: deutsch },
    { sprache: "en", zeile: englisch },
  ]) {
    test(`Kauf ${fall} (${sprache}): in Text und HTML steht „${zeile}“`, () => {
      const mail = VORLAGEN.vertrag({ sprache, planSlug: "starter", vertragsschlussAt: new Date(MITTAG), daten: { minuten: null, ...preis } });
      assert.deepEqual(mail.text.split("\n").filter((text) => /^(Preis|Price):/.test(text)), [zeile]);
      const html = woerter(sichtbareZeilen(mail).join("\n")).join(" ");
      const erwartet = woerter(`${zeile}\n${sprache === "de" ? "Einrichtung" : "Set-up"}`).join(" ");
      assert.ok(html.includes(erwartet), `erwartet im HTML: „${erwartet}“, tatsächlich: „${html}“`);
    });
  }
}

const enthalten = (kauf) => vertragsmail(kauf).text.split("\n").filter((text) => /^(Enthalten|Included):/.test(text));

for (const { tarif, kauf, deutsch, englisch } of [
  {
    tarif: "Starter für 7,99 €",
    kauf: { planSlug: "starter", preisCents: 799, minuten: 20 },
    deutsch: "Enthalten: 1 Rufnummer, Gesprächszeit für jeden Monat",
    englisch: "Included: 1 phone number, talk time for every month",
  },
  {
    tarif: "Plus für 14,99 €",
    kauf: { planSlug: "plus", preisCents: 1499, minuten: 50 },
    deutsch: "Enthalten: 1 Rufnummer, 2,5-mal so viel Gesprächszeit wie Starter, jeden Monat",
    englisch: "Included: 1 phone number, 2.5 times as much talk time as Starter, every month",
  },
  {
    tarif: "Pro für 27,99 €",
    kauf: { planSlug: "business", preisCents: 2799, minuten: 100 },
    deutsch: "Enthalten: 1 Rufnummer, 5-mal so viel Gesprächszeit wie Starter, jeden Monat",
    englisch: "Included: 1 phone number, 5 times as much talk time as Starter, every month",
  },
]) {
  test(`${tarif}, der heutige Preis: die Vertragsbestätigung nennt auf Deutsch und Englisch die Gesprächszeit im Vergleich zu Starter statt der Minuten`, () => {
    assert.deepEqual(enthalten({ ...kauf, sprache: "de" }), [deutsch]);
    assert.deepEqual(enthalten({ ...kauf, sprache: "en" }), [englisch]);
  });
}

for (const { tarif, kauf } of [
  { tarif: "Starter für 4,99 € mit 30 Minuten", kauf: { planSlug: "starter", preisCents: 499, minuten: 30 } },
  { tarif: "Starter für 9,99 € mit 25 Minuten", kauf: { planSlug: "starter", preisCents: 999, minuten: 25 } },
  { tarif: "Plus für 19,99 € mit 60 Minuten", kauf: { planSlug: "plus", preisCents: 1999, minuten: 60 } },
  { tarif: "Pro für 36,99 € mit 120 Minuten", kauf: { planSlug: "business", preisCents: 3699, minuten: 120 } },
]) {
  test(`${tarif}, ein früherer Preis: die Vertragsbestätigung nennt nur die Rufnummer, denn der Vergleich mit dem heutigen Starter wäre falsch`, () => {
    assert.deepEqual(enthalten({ ...kauf, sprache: "de" }), ["Enthalten: 1 Rufnummer"]);
    assert.deepEqual(enthalten({ ...kauf, sprache: "en" }), ["Included: 1 phone number"]);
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
