import assert from "node:assert/strict";
import { test } from "node:test";

import { aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ABGESCHLOSSEN_S = Date.UTC(2026, 11, 24, 12, 0) / 1000;

const MAILS = [
  {
    fall: "Pro auf Deutsch",
    kauf: { sprache: "de", tarif: "business" },
    betreff: "Dein Vertrag mit Hermes",
    ueberschrift: "Dein Vertrag mit Hermes.",
    vertragsdaten: [
      "Tarif: Hermes Pro",
      "Vertragsschluss: 24.12.2026",
      "Preis: 19,99 € im Monat",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer, 120 Gesprächsminuten im Monat",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
    ],
    knopf: "Zum Kundenbereich:",
    zustimmung: "BEGINN VOR ENDE DER WIDERRUFSFRIST",
  },
  {
    fall: "Starter auf Deutsch",
    kauf: { sprache: "de", tarif: "starter" },
    betreff: "Dein Vertrag mit Hermes",
    ueberschrift: "Dein Vertrag mit Hermes.",
    vertragsdaten: [
      "Tarif: Hermes Starter",
      "Vertragsschluss: 24.12.2026",
      "Preis: 4,99 € im Monat",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer, 30 Gesprächsminuten im Monat",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
    ],
    knopf: "Zum Kundenbereich:",
    zustimmung: "BEGINN VOR ENDE DER WIDERRUFSFRIST",
  },
  {
    fall: "Pro auf Englisch",
    kauf: { sprache: "en", tarif: "business" },
    betreff: "Your Hermes contract",
    ueberschrift: "Your Hermes contract.",
    vertragsdaten: [
      "Plan: Hermes Pro",
      "Date of contract: 24 Dec 2026",
      "Price: €19.99 per month",
      "Set-up, one-off: €2.00",
      "Included: 1 phone number, 120 call minutes per month",
      "Term: 1 month, renews monthly",
      "Cancellation: any time, effective at the end of the billing period",
    ],
    knopf: "Go to your account:",
    zustimmung: "START BEFORE THE WITHDRAWAL PERIOD ENDS",
  },
];

for (const { fall, kauf, betreff, ueberschrift, vertragsdaten, knopf, zustimmung } of MAILS) {
  test(`Kauf ${fall}: die Vertragsbestätigung nennt Betreff, Überschrift, alle Vertragsdaten je auf eigener Zeile und den Weg zum Kundenbereich`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const abo = gekauftesAbo({ ...kauf, abgeschlossen: ABGESCHLOSSEN_S });
    await mitHermes(t, { abos: [abo] }, async (hermes) => {
      assert.equal((await hermes.sende(aboAngelegt(abo))).status, HTTP_OK, "Stripe bekommt 200");
      await hermes.kundenmailLauf();
      const mails = hermes.mailsAnKunden();
      assert.equal(mails.length, 1, "genau eine Vertragsbestätigung an die Kontoadresse");
      const [{ subject, text }] = mails;
      const zeilen = text.split("\n");

      assert.deepEqual(
        {
          betreff: subject,
          ersteZeile: zeilen[0],
          vertragsdaten: vertragsdaten.filter((zeile) => zeilen.includes(zeile)),
          knopfMitAdresse: zeilen.includes(knopf) ? zeilen.slice(zeilen.indexOf(knopf)).slice(0, 2) : [],
          ueberschriftDerZustimmung: zeilen.find((zeile) => zeile === zustimmung),
        },
        {
          betreff,
          ersteZeile: ueberschrift,
          vertragsdaten,
          knopfMitAdresse: [knopf, "https://app.sundartha.com/app"],
          ueberschriftDerZustimmung: zustimmung,
        },
      );
    });
  });
}
