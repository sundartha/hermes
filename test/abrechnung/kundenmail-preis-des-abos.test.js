import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { kaufrechnung } from "../gemeinsam/stripe-kaufrechnung.js";
import { KAUF, aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const KUENDIGUNG_S = Date.UTC(2026, 11, 24, 13, 5) / 1000;

const starter = (felder) => gekauftesAbo({ tarif: "starter", abgeschlossen: KAUF_S, ...felder });
const pro = (felder) => gekauftesAbo({ tarif: "business", abgeschlossen: KAUF_S, ...felder });

const preiszeilen = ({ text }) => text.split("\n").filter((zeile) => /^Preis: /.test(zeile));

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

const PERIODE = { beginn: KAUF_S, ende: Date.UTC(2027, 0, 24, 10, 0) / 1000 };
const WECHSEL = { beginn: KUENDIGUNG_S, ende: Date.UTC(2027, 0, 24, 13, 5) / 1000 };
const DAUERHAFT = { id: "di_gutschein", object: "discount", end: null };
const wechselrechnung = (angaben) => ({ ...kaufrechnung({ id: "in_wechsel", einrichtung: null, ...angaben }), billing_reason: "subscription_update" });

for (const { fall, staende, preis } of [
  {
    fall: "mit dauerhaft 50 % Rabatt: die Mail nennt 13,99 € wie die Rechnung des Wechsels, nicht den Listenpreis 27,99 €",
    staende: [
      starter({ ...PERIODE, betrag: 799, latest_invoice: kaufrechnung({ ...PERIODE, monat: { cent: 799, rabatt: 400 }, faellig: 599 }), discounts: [DAUERHAFT] }),
      pro({ ...WECHSEL, betrag: 2799, latest_invoice: wechselrechnung({ ...WECHSEL, monat: { cent: 2799, rabatt: 1400 }, faellig: 1399 }), discounts: [DAUERHAFT] }),
    ],
    preis: "Preis: 13,99 € im Monat",
  },
  {
    fall: "ohne Rabatt, direkt in Stripe und ohne neue Rechnung: die Mail nennt 27,99 € und hält die alte Rechnung über 7,99 € nicht für einen Rabatt",
    staende: [
      starter({ ...PERIODE, betrag: 799, latest_invoice: kaufrechnung({ ...PERIODE, faellig: 999 }), discounts: [] }),
      pro({ ...PERIODE, betrag: 2799, latest_invoice: kaufrechnung({ ...PERIODE, faellig: 999 }), discounts: [] }),
    ],
    preis: "Preis: 27,99 € im Monat",
  },
]) {
  test(`Tarifwechsel von Starter zu Pro ${fall}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const mails = await mailsNach(t, staende);
    assert.deepEqual(mails.map(({ subject }) => subject), ["Deine Bestellbestätigung für Hermes", "Du hast jetzt Hermes Pro"]);
    assert.deepEqual(preiszeilen(mails[1]), [preis]);
  });
}

const BIS_MAERZ = { ...DAUERHAFT, end: Date.UTC(2027, 2, 24, 10, 0) / 1000 };
const HALBER_MONAT = kaufrechnung({ ...PERIODE, monat: { cent: 799, rabatt: 400 }, faellig: 599 });
const GRATISMONAT = kaufrechnung({ ...PERIODE, monat: { cent: 799, rabatt: 799 }, faellig: 200 });
const angabenZurAbbuchung = ({ text }) => text.split("\n").filter((zeile) => /^(Preis|Nächste Abbuchung): /.test(zeile));

for (const { fall, rechnung, rabatte, angaben } of [
  {
    fall: "mit 50 % Rabatt bis zum 24.03.2027: die Mail nennt 3,99 € bis dahin und danach 7,99 €",
    rechnung: HALBER_MONAT,
    rabatte: [BIS_MAERZ],
    angaben: ["Preis: 3,99 € im Monat bis 24.03.2027, danach 7,99 € im Monat", "Nächste Abbuchung: 24.01.2027"],
  },
  {
    fall: "nach einem Gratismonat, dessen Gutschein verbraucht ist: die Mail nennt 7,99 €, denn so viel kostet die nächste Abbuchung",
    rechnung: GRATISMONAT,
    rabatte: [],
    angaben: ["Preis: 7,99 € im Monat", "Nächste Abbuchung: 24.01.2027"],
  },
]) {
  test(`Kündigung zurückgenommen ${fall}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const abo = (felder) => starter({ ...PERIODE, betrag: 799, latest_invoice: rechnung, discounts: rabatte, ...felder });
    const mails = await mailsNach(t, [abo(), abo({ cancel_at_period_end: true, canceled_at: KUENDIGUNG_S }), abo()]);
    assert.equal(mails.length, 3, "Bestellung, Kündigung und Rücknahme werden je einmal bestätigt");
    assert.deepEqual(angabenZurAbbuchung(mails[2]), angaben);
  });
}

test("Kauf beginnt als Starter mit offener Zahlung und wird als Pro bezahlt, ohne festen Betrag bei Stripe: die Vertragsmail nennt Pro und keinen Preis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mails = await mailsNach(t, [starter({ status: "incomplete" }), pro({ betrag: null })]);
  assert.deepEqual(mails.map(({ subject }) => subject), ["Deine Bestellbestätigung für Hermes"]);
  assert.equal(datenDerMail(mails[0])[0], "Tarif: Hermes Pro");
  assert.deepEqual(preiszeilen(mails[0]), []);
});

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
