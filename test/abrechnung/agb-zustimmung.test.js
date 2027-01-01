import assert from "node:assert/strict";
import { test } from "node:test";

import { STRINGS } from "../../apps/web/src/lib/i18n.js";
import { agbKennung, zustimmungMitAgb } from "../../src/billing/agb-zustimmung.ts";
import { agbZustimmungText } from "../../src/i18n/eingang.ts";

const AGB = Object.freeze({
  title: "AGB",
  sections: [
    { heading: "Leistung", text: "Hermes telefoniert für dich." },
    { heading: "Preise", text: "Du zahlst monatlich." },
  ],
});
const [LEISTUNG, PREISE] = AGB.sections;

test("Die Kennung einer AGB-Fassung besteht aus 16 Hexzeichen", () => {
  assert.match(agbKennung(AGB), /^[0-9a-f]{16}$/);
});

for (const { fall, agb } of [
  { fall: "derselbe Text noch einmal gelesen", agb: structuredClone(AGB) },
  { fall: "nur der Titel für Suchmaschinen anders", agb: { ...AGB, metaTitle: "AGB von Hermes" } },
]) {
  test(`AGB, ${fall}: Die Kennung bleibt dieselbe`, () => {
    assert.equal(agbKennung(agb), agbKennung(AGB));
  });
}

for (const { fall, agb } of [
  { fall: "anderer Titel", agb: { ...AGB, title: "Nutzungsbedingungen" } },
  { fall: "andere Überschrift eines Abschnitts", agb: { ...AGB, sections: [LEISTUNG, { ...PREISE, heading: "Kosten" }] } },
  { fall: "ein einziges Zeichen in einem Abschnitt anders", agb: { ...AGB, sections: [LEISTUNG, { ...PREISE, text: "Du zahlst monatlich!" }] } },
  { fall: "Abschnitte vertauscht", agb: { ...AGB, sections: [PREISE, LEISTUNG] } },
]) {
  test(`AGB, ${fall}: Die Fassung bekommt eine andere Kennung`, () => {
    assert.notEqual(agbKennung(agb), agbKennung(AGB));
  });
}

const ANGABEN = Object.freeze({ satz: "Ich stimme den AGB zu.", kennung: "0123456789abcdef", widerruf: "Ich verlange den sofortigen Beginn." });

test("Festgehalten werden der Satz zu den AGB, die Kennung ihrer Fassung und der Satz zum Widerruf", () => {
  assert.equal(zustimmungMitAgb(ANGABEN).wortlaut, "Ich stimme den AGB zu. (AGB-Fassung 0123456789abcdef) Ich verlange den sofortigen Beginn.");
});

test("Die Bezahlseite bekommt vom Server nur den Satz zum Widerruf, denn der Satz zu den AGB steht dort schon", () => {
  assert.equal(zustimmungMitAgb(ANGABEN).gezeigt.text, "Ich verlange den sofortigen Beginn.");
});

test("Hat sich nichts geändert, gilt der Haken weiter", () => {
  assert.equal(zustimmungMitAgb({ ...ANGABEN }).gezeigt.fassung, zustimmungMitAgb(ANGABEN).gezeigt.fassung);
});

for (const { fall, geaendert } of [
  { fall: "der Satz zu den AGB", geaendert: { satz: "Ich akzeptiere die AGB." } },
  { fall: "der Text der AGB", geaendert: { kennung: "fedcba9876543210" } },
  { fall: "der Satz zum Widerruf", geaendert: { widerruf: "Ich verlange den Beginn noch heute." } },
]) {
  test(`Geändert hat sich ${fall}: Der frühere Haken gilt nicht mehr`, () => {
    assert.notEqual(zustimmungMitAgb({ ...ANGABEN, ...geaendert }).gezeigt.fassung, zustimmungMitAgb(ANGABEN).gezeigt.fassung);
  });
}

const alsReinerText = (teile) => teile.map((teil) => teil.text ?? teil).join("");

for (const sprache of ["de", "en"]) {
  test(`Der Satz zu den AGB, den der Server festhält, ist der am Haken der Bezahlseite (${sprache})`, () => {
    assert.equal(agbZustimmungText(sprache), alsReinerText(STRINGS[sprache]["buchen.agb"]));
  });
}
