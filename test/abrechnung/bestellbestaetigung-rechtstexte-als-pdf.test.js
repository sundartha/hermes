import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { pdfFenstertitel, pdfText, pdfSeiten } from "../helpers/pdf-anhang.js";
import { rechtstext } from "../helpers/vertragsbestaetigung-ablauf.js";

const woerter = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const GEKAUFT = new Date("2026-12-28T12:00:00Z");
const abomail = (sprache) =>
  VORLAGEN.vertrag({ sprache, planSlug: "starter", vertragsschlussAt: GEKAUFT, daten: { preisCents: 499 } });
const paketmail = (sprache) =>
  VORLAGEN.minutenpaket({
    sprache,
    planSlug: null,
    vertragsschlussAt: GEKAUFT,
    daten: { minuten: 30, preisCents: 1299, gueltigBis: "2027-01-24T10:00:00.000Z" },
  });

for (const { sprache, dateiname, vorDenRechtstexten, belehrung, agbTitel, anbieter } of [
  {
    sprache: "de",
    dateiname: "Hermes Widerrufsbelehrung und AGB.pdf",
    vorDenRechtstexten: [
      "Hermes",
      "Widerrufsbelehrung und AGB",
      "Beginn vor Ende der Widerrufsfrist",
      "Beim Kauf hast du erklärt:",
      "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle und mein Widerrufsrecht bei vollständiger Erfüllung erlischt. Ich nutze Hermes privat, nicht für ein Unternehmen.",
    ],
    belehrung: "Widerrufsrecht für Verbraucher",
    agbTitel: "Allgemeine Geschäftsbedingungen",
    anbieter: "Sundartha UG (haftungsbeschränkt), Poststraße 3, 40667 Meerbusch, Deutschland, kontakt@sundartha.com",
  },
  {
    sprache: "en",
    dateiname: "Hermes withdrawal and terms.pdf",
    vorDenRechtstexten: [
      "Hermes",
      "Withdrawal and terms",
      "Start before the withdrawal period ends",
      "When purchasing you declared:",
      "I expressly request that Sundartha begins providing the service before the withdrawal period expires. I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, and that my right of withdrawal expires once the service has been fully performed. I use Hermes for private purposes, not for a business.",
    ],
    belehrung: "Right of withdrawal for consumers",
    agbTitel: "General Terms and Conditions",
    anbieter: "Sundartha UG (haftungsbeschränkt), Poststraße 3, 40667 Meerbusch, Germany, kontakt@sundartha.com",
  },
]) {
  test(`Bestellbestätigung (${sprache}): das angehängte PDF enthält die Zustimmung vom Kauf, die ganze Widerrufsbelehrung, die ganzen AGB und den Anbieter, sonst nichts`, async () => {
    const { anhang } = abomail(sprache);
    assert.equal(anhang?.name, dateiname);
    const { title, sections } = rechtstext(`terms.${sprache}.json`);
    const widerruf = sections.find(({ heading }) => heading === belehrung);
    const agb = sections.filter((abschnitt) => abschnitt !== widerruf);
    assert.equal(title, agbTitel);
    assert.deepEqual(
      woerter(await pdfText(anhang)),
      woerter(
        [...vorDenRechtstexten, widerruf.text, title, ...agb.flatMap(({ heading, text }) => [heading, text]), anbieter].join("\n"),
      ),
    );
  });

  test(`Zubuchung von Minuten (${sprache}): an der Bestellbestätigung hängt dasselbe PDF wie beim Abo`, () => {
    assert.equal(paketmail(sprache).anhang?.name, dateiname);
    assert.deepEqual(paketmail(sprache).anhang, abomail(sprache).anhang);
  });
}

for (const { sprache, titel } of [
  { sprache: "de", titel: "Widerrufsbelehrung und AGB" },
  { sprache: "en", titel: "Withdrawal and terms" },
]) {
  test(`Öffnet der Kunde das PDF aus der Bestellbestätigung (${sprache}), zeigt das Fenster „${titel}“ statt des Dateinamens`, async () => {
    assert.equal(await pdfFenstertitel(abomail(sprache).anhang), titel);
  });
}

const DRUCKRAND_PT = 40;
const FLIESSTEXT_PT = 9.5;
const LESBARER_ZEILENABSTAND = 1.5;
const VOLLE_SEITE = 0.8;
const ABSTAND_ZUR_LINIE_PT = 4;
const OBERLAENGE = 0.75;

function abstaendeImFliesstext(zeilen) {
  const paare = zeilen.slice(1).map((zeile, stelle) => [zeilen[stelle], zeile]);
  const fliesstext = paare.filter((paar) => paar.every(({ groesse }) => groesse === FLIESSTEXT_PT));
  return fliesstext.map(([davor, zeile]) => zeile.grundlinie - davor.grundlinie);
}

for (const sprache of ["de", "en"]) {
  test(`Rechtstexte als PDF (${sprache}): jede Zeile steht auf einer A4-Seite innerhalb des Druckrands`, async () => {
    const seiten = await pdfSeiten(abomail(sprache).anhang);
    assert.deepEqual([...new Set(seiten.map(({ breite, hoehe }) => `${Math.round(breite)}x${Math.round(hoehe)}`))], ["595x842"]);
    const ausserhalb = seiten.flatMap(({ breite, hoehe, zeilen }) =>
      zeilen.filter(
        ({ links, rechts, grundlinie }) =>
          links < DRUCKRAND_PT || rechts > breite - DRUCKRAND_PT || grundlinie < DRUCKRAND_PT || grundlinie > hoehe - DRUCKRAND_PT,
      ),
    );
    assert.deepEqual(ausserhalb, []);
  });

  test(`Rechtstexte als PDF (${sprache}): die zwei goldenen Linien gehen genau von Rand zu Rand`, async () => {
    const seiten = await pdfSeiten(abomail(sprache).anhang);
    const raender = seiten.flatMap(({ breite, linien }) => linien.map(({ links, rechts }) => [Math.round(links), Math.round(breite - rechts)]));
    assert.deepEqual(raender, [[52, 52], [52, 52]]);
  });

  test(`Rechtstexte als PDF (${sprache}): die goldenen Linien stehen frei unter der Zeile davor und laufen nicht durch Text`, async () => {
    const seiten = await pdfSeiten(abomail(sprache).anhang);
    const beruehrt = seiten.flatMap(({ zeilen, linien }) =>
      linien.flatMap(({ oben, unten }) =>
        zeilen.filter(({ grundlinie, groesse }) => grundlinie > oben - ABSTAND_ZUR_LINIE_PT && grundlinie - OBERLAENGE * groesse < unten),
      ),
    );
    assert.deepEqual(beruehrt, []);
  });

  test(`Rechtstexte als PDF (${sprache}): jede Seite vor der letzten ist bis unten beschrieben`, async () => {
    const seiten = await pdfSeiten(abomail(sprache).anhang);
    const halbLeere = seiten.slice(0, -1).filter(({ hoehe, zeilen }) => zeilen.at(-1).grundlinie < VOLLE_SEITE * hoehe);
    assert.deepEqual(halbLeere, []);
  });

  test(`Rechtstexte als PDF (${sprache}): die Zeilen im Fließtext haben anderthalbfachen Abstand und sind gut lesbar`, async () => {
    const seiten = await pdfSeiten(abomail(sprache).anhang);
    const abstaende = seiten.flatMap(({ zeilen }) => abstaendeImFliesstext(zeilen));
    assert.ok(abstaende.length > 0, "das PDF hat Fließtext");
    const kleinster = Math.min(...abstaende);
    assert.ok(kleinster >= LESBARER_ZEILENABSTAND * FLIESSTEXT_PT, `kleinster Abstand ${kleinster} pt`);
  });

  test(`Rechtstexte als PDF (${sprache}): keine Überschrift steht allein am Ende einer Seite`, async () => {
    const seiten = await pdfSeiten(abomail(sprache).anhang);
    const letzteZeilen = seiten.map(({ zeilen }) => zeilen.at(-1)).filter(({ groesse }) => groesse > FLIESSTEXT_PT);
    assert.deepEqual(letzteZeilen, []);
  });
}
