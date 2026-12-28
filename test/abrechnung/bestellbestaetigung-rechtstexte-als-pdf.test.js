import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { pdfText } from "../helpers/pdf-anhang.js";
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
      "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.",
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
      "I expressly request that Sundartha begins providing the service before the withdrawal period expires. I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, and that my right of withdrawal expires once the service has been fully performed.",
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
