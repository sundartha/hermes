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
const BETREFF = "Deine Bestellbestätigung für Hermes";
const OHNE_GUTSCHEIN = kaufrechnung({ faellig: 999 });
const FUENF_EURO_RABATT = kaufrechnung({ monat: { cent: 799, rabatt: 400 }, einrichtung: { cent: 200, rabatt: 100 }, faellig: 499 });

const starter = (felder) => gekauftesAbo({ tarif: "starter", betrag: 799, abgeschlossen: KAUF_S, ...felder });

const kaufbetraege = ({ text }) => text.split("\n").filter((zeile) => /^(Einrichtung, einmalig|Heute bezahlt):/.test(zeile));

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

for (const { fall, staende, betraege } of [
  {
    fall: "Ein angemeldeter Kunde kauft ohne Gutschein: die Bestätigung nennt 2,00 € Einrichtung und 9,99 € heute, wie die Rechnung",
    staende: [starter({ latest_invoice: OHNE_GUTSCHEIN })],
    betraege: ["Einrichtung, einmalig: 2,00 €", "Heute bezahlt: 9,99 €"],
  },
  {
    fall: "Ein Kauf mit 5 € Rabatt wird erst nach einer offenen Zahlung bezahlt: die Bestätigung nennt 1,00 € Einrichtung und 4,99 € heute",
    staende: [starter({ status: "incomplete", latest_invoice: FUENF_EURO_RABATT }), starter({ latest_invoice: FUENF_EURO_RABATT })],
    betraege: ["Einrichtung, einmalig: 1,00 €", "Heute bezahlt: 4,99 €"],
  },
  {
    fall: "Stripe liefert die Rechnung unvollständig: die Bestätigung kommt trotzdem, mit der Einrichtung aus dem Katalog und ohne heute bezahlten Betrag",
    staende: [starter({ latest_invoice: { id: "in_kauf", total: 0 } })],
    betraege: ["Einrichtung, einmalig: 2,00 €"],
  },
]) {
  test(fall, ZEITGRENZE, async (t) => {
    assert.deepEqual(kaufbetraege(await bestaetigungNach(t, staende)), betraege);
  });
}

test("Ein Käufer ohne Konto kauft ohne Gutschein: seine Bestätigung nennt 2,00 € Einrichtung und 9,99 € heute, wie die Rechnung", ZEITGRENZE, async (t) => {
  await mitKaeufernOhneKonto(t, async (hermes) => {
    const kauf = kaufe(hermes, { rechnung: OHNE_GUTSCHEIN });
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Hermes nimmt die Stripe-Meldung an");
    await hermes.mailsVersenden();

    const bestaetigungen = hermes.anbieter.mails.filter(({ to, subject }) => to.includes(EMAIL) && subject === BETREFF);
    assert.deepEqual(bestaetigungen.map(kaufbetraege), [["Einrichtung, einmalig: 2,00 €", "Heute bezahlt: 9,99 €"]]);
  }, { mailversand: true });
});
