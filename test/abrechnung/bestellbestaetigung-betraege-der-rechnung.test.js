import assert from "node:assert/strict";
import { test } from "node:test";

import { kaufrechnung } from "../gemeinsam/stripe-kaufrechnung.js";
import { mitHermes as mitKaeufernOhneKonto } from "../helpers/kauf-ohne-anmeldung.js";
import { kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { EMAIL, kaufe } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE = { timeout: 180_000 };
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const PERIODE = { beginn: KAUF_S, ende: Date.UTC(2027, 0, 24, 10, 0) / 1000 };
const BIS_24_MAERZ = { id: "di_gutschein", object: "discount", end: Date.UTC(2027, 2, 24, 10, 0) / 1000 };
const OHNE_ENDE = { id: "di_gutschein", object: "discount", end: null };
const BETREFF = "Deine Bestellbestätigung für Hermes";
const HALBER_PREIS = kaufrechnung({ ...PERIODE, monat: { cent: 799, rabatt: 400 }, faellig: 599 });
const ERSTE_RECHNUNG_FUENF_EURO_WENIGER = kaufrechnung({ ...PERIODE, monat: { cent: 799, rabatt: 400 }, einrichtung: { cent: 200, rabatt: 100 }, faellig: 499 });

const starter = (felder) => gekauftesAbo({ tarif: "starter", betrag: 799, abgeschlossen: KAUF_S, ...felder });

const kaufbetraege = ({ text }) => text.split("\n").filter((zeile) => /^(Einrichtung, einmalig|Heute bezahlt):/.test(zeile));
const preisUndKaufbetraege = ({ text }) => text.split("\n").filter((zeile) => /^(Preis|Einrichtung, einmalig|Heute bezahlt):/.test(zeile));

async function bestaetigungNach(t, [angelegt, ...geaendert]) {
  let mails;
  await mitHermes(t, { abos: [] }, async (hermes) => {
    hermes.stripeMeldet([angelegt]);
    assert.equal((await hermes.sende(aboAngelegt(angelegt))).status, HTTP_OK, "Hermes nimmt die Stripe-Meldung an");
    for (const abo of geaendert) {
      hermes.stripeMeldet([abo]);
      assert.equal((await hermes.sende(aboGeaendert(abo))).status, HTTP_OK, "Hermes nimmt die Stripe-Meldung an");
    }
    await hermes.kundenmailLauf();
    mails = hermes.mailsAnKunden();
  });
  assert.deepEqual(mails.map(({ subject }) => subject), [BETREFF]);
  return mails[0];
}

test("Stripe liefert die Rechnung unvollständig: die Bestätigung kommt trotzdem, mit der Einrichtung aus dem Katalog und ohne heute bezahlten Betrag", ZEITGRENZE, async (t) => {
  const bestaetigung = await bestaetigungNach(t, [starter({ latest_invoice: { id: "in_kauf", total: 0 } })]);
  assert.deepEqual(kaufbetraege(bestaetigung), ["Einrichtung, einmalig: 2,00 €"]);
});

for (const { fall, staende, zeilen } of [
  {
    fall: "Ein angemeldeter Kunde kauft mit 50 % für drei Monate: die Bestätigung nennt 3,99 € bis zum Ende des Rabatts und danach 7,99 €",
    staende: [starter({ ...PERIODE, latest_invoice: HALBER_PREIS, discounts: [BIS_24_MAERZ] })],
    zeilen: ["Preis: 3,99 € im Monat bis 24.03.2027, danach 7,99 € im Monat", "Einrichtung, einmalig: 2,00 €", "Heute bezahlt: 5,99 €"],
  },
  {
    fall: "Ein Gutschein nur für die erste Rechnung hängt am Abo, bis sie bezahlt ist: die Bestätigung nennt 3,99 € für einen Monat und danach 7,99 €",
    staende: [
      starter({ ...PERIODE, status: "incomplete", latest_invoice: ERSTE_RECHNUNG_FUENF_EURO_WENIGER, discounts: [OHNE_ENDE] }),
      starter({ ...PERIODE, latest_invoice: ERSTE_RECHNUNG_FUENF_EURO_WENIGER, discounts: [] }),
    ],
    zeilen: ["Preis: 3,99 € für einen Monat, danach 7,99 € im Monat", "Einrichtung, einmalig: 1,00 €", "Heute bezahlt: 4,99 €"],
  },
]) {
  test(fall, ZEITGRENZE, async (t) => {
    assert.deepEqual(preisUndKaufbetraege(await bestaetigungNach(t, staende)), zeilen);
  });
}

test("Ein Käufer ohne Konto kauft mit 50 % für drei Monate: seine Bestätigung nennt 3,99 € bis zum Ende des Rabatts und danach 7,99 €", ZEITGRENZE, async (t) => {
  await mitKaeufernOhneKonto(t, async (hermes) => {
    const kauf = kaufe(hermes, { ...PERIODE, betrag: 799, rechnung: HALBER_PREIS, rabatte: [BIS_24_MAERZ] });
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Hermes nimmt die Stripe-Meldung an");
    await hermes.mailsVersenden();

    const bestaetigungen = hermes.anbieter.mails.filter(({ to, subject }) => to.includes(EMAIL) && subject === BETREFF);
    assert.deepEqual(bestaetigungen.map(preisUndKaufbetraege), [
      ["Preis: 3,99 € im Monat bis 24.03.2027, danach 7,99 € im Monat", "Einrichtung, einmalig: 2,00 €", "Heute bezahlt: 5,99 €"],
    ]);
  }, { mailversand: true });
});
