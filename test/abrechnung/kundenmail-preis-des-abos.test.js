import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { KAUF, aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const KUENDIGUNG_S = Date.UTC(2026, 11, 24, 13, 5) / 1000;
const PREIS_ABWEICHEND_VOM_KATALOG = 777;

const starter = (felder) => gekauftesAbo({ tarif: "starter", abgeschlossen: KAUF_S, ...felder });
const pro = (felder) => gekauftesAbo({ tarif: "business", betrag: PREIS_ABWEICHEND_VOM_KATALOG, abgeschlossen: KAUF_S, ...felder });

const preiszeilen = ({ text }) => text.split("\n").filter((zeile) => /^(Preis|Price): /.test(zeile));

function datenDerMail({ text }) {
  const tabelle = text.split("\n\n").find((block) => /^(Tarif|Bisher): /.test(block));
  assert.ok(tabelle, `die Mail nennt die Daten des Abos: ${text}`);
  return tabelle.split("\n");
}

async function mailsNach(t, staende) {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  let mails;
  await mitHermes(t, { abos: [] }, async (hermes) => {
    for (const [i, stand] of staende.entries()) {
      hermes.stripeMeldet([stand]);
      const meldung = i === 0 ? aboAngelegt(stand) : aboGeaendert(stand);
      assert.equal((await hermes.sende(meldung)).status, HTTP_OK, "Hermes nimmt die Stripe-Meldung an");
      await hermes.kundenmailLauf();
    }
    mails = hermes.mailsAnKunden();
  });
  return mails;
}

for (const { fall, staende, betreffe, preis } of [
  {
    fall: "Vertrag auf Deutsch",
    staende: [pro()],
    betreffe: ["Deine Bestellbestätigung für Hermes"],
    preis: "Preis: 7,77 € im Monat",
  },
  {
    fall: "Vertrag auf Englisch",
    staende: [pro({ sprache: "en" })],
    betreffe: ["Your Hermes order confirmation"],
    preis: "Price: €7.77 per month",
  },
  {
    fall: "Tarifwechsel von Starter zu Pro",
    staende: [starter(), pro()],
    betreffe: ["Deine Bestellbestätigung für Hermes", "Du hast jetzt Hermes Pro"],
    preis: "Preis: 7,77 € im Monat",
  },
  {
    fall: "Kündigung zurückgenommen",
    staende: [pro(), pro({ cancel_at_period_end: true, canceled_at: KUENDIGUNG_S }), pro()],
    betreffe: ["Deine Bestellbestätigung für Hermes", "Bestätigung deiner Kündigung", "Deine Kündigung ist zurückgenommen"],
    preis: "Preis: 7,77 € im Monat",
  },
]) {
  test(`${fall}: das Abo kostet bei Stripe 7,77 € statt des Katalogpreises, die Mail nennt 7,77 €`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const mails = await mailsNach(t, staende);
    assert.deepEqual(mails.map(({ subject }) => subject), betreffe);
    assert.deepEqual(preiszeilen(mails.at(-1)), [preis]);
  });
}

for (const { fall, betrag, preise } of [
  { fall: "für 7,77 €: die Vertragsmail nennt Pro und 7,77 €", betrag: PREIS_ABWEICHEND_VOM_KATALOG, preise: ["Preis: 7,77 € im Monat"] },
  { fall: "ohne festen Betrag bei Stripe: die Vertragsmail nennt Pro und keinen Preis", betrag: null, preise: [] },
]) {
  test(`Kauf beginnt als Starter mit offener Zahlung und wird als Pro bezahlt, ${fall}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const mails = await mailsNach(t, [starter({ status: "incomplete" }), pro({ betrag })]);
    assert.deepEqual(mails.map(({ subject }) => subject), ["Deine Bestellbestätigung für Hermes"]);
    assert.equal(datenDerMail(mails[0])[0], "Tarif: Hermes Pro");
    assert.deepEqual(preiszeilen(mails[0]), preise);
  });
}

for (const { anlass, daten, zeilen } of [
  {
    anlass: "vertrag",
    daten: {},
    zeilen: [
      "Tarif: Hermes Pro",
      "Vertragsschluss: 24.12.2026",
      "Einrichtung, einmalig: 2,00 €",
      "Enthalten: 1 Rufnummer",
      "Laufzeit: 1 Monat, verlängert sich monatlich",
      "Kündigen: jederzeit zum Ende des Zeitraums",
    ],
  },
  {
    anlass: "tarifwechsel",
    daten: { alterTarif: "starter" },
    zeilen: ["Bisher: Hermes Starter", "Jetzt: Hermes Pro"],
  },
  {
    anlass: "ruecknahme",
    daten: { naechsteAbbuchung: "2027-01-24T10:00:00.000Z" },
    zeilen: ["Tarif: Hermes Pro", "Nächste Abbuchung: 24.01.2027"],
  },
]) {
  test(`Mail „${anlass}“, vorgemerkt bevor Hermes Preis und Minuten des Abos mitschrieb: sie nennt keines von beiden, alle anderen Angaben bleiben`, () => {
    const mail = VORLAGEN[anlass]({
      id: "1",
      anlass,
      tenantId: KAUF.tenant,
      aboKennung: KAUF.abo,
      sprache: "de",
      planSlug: "business",
      vertragsschlussAt: new Date("2026-12-24T10:00:00.000Z"),
      daten,
      empfaenger: null,
      betreff: null,
      text: null,
      html: null,
    });
    assert.deepEqual(datenDerMail(mail), zeilen);
  });
}

for (const { anlass, sprache, daten, zeilen } of [
  { anlass: "vertrag", sprache: "de", daten: { preisCents: 999 }, zeilen: ["Preis: 9,99 € im Monat", "Enthalten: 1 Rufnummer"] },
  { anlass: "vertrag", sprache: "en", daten: { preisCents: 999 }, zeilen: ["Price: €9.99 per month", "Included: 1 phone number"] },
  { anlass: "tarifwechsel", sprache: "de", daten: { alterTarif: "business", preisCents: 999 }, zeilen: ["Preis: 9,99 € im Monat"] },
  { anlass: "tarifwechsel", sprache: "en", daten: { alterTarif: "business", preisCents: 999 }, zeilen: ["Price: €9.99 per month"] },
]) {
  test(`Mail „${anlass}“ (${sprache}), vorgemerkt mit Preis, aber bevor Hermes die Minuten des Abos mitschrieb: sie nennt den Preis und keine Minutenzahl`, () => {
    const { text } = VORLAGEN[anlass]({ sprache, planSlug: "starter", vertragsschlussAt: new Date("2026-12-24T10:00:00.000Z"), daten });
    assert.deepEqual(text.split("\n").filter((zeile) => /^(Preis|Price|Enthalten|Included):/.test(zeile)), zeilen);
  });
}
