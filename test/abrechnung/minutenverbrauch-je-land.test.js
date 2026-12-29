import assert from "node:assert/strict";
import { test } from "node:test";

const ALLE = [];
const LOCAL = ["local"];
const EWR = "30 31 32 33 34 351 352 353 354 356 357 358 359 36 370 371 372 385 386 39 40 420 421 423 43 44 45 46 47 48 49".split(" ");
const FAKTOR_1 = 10_000;
const FAKTOR_5 = 620_000;

function zeile(ziel, herkunft, mikroUsd) {
  const [land, zielvorwahl, ...beschreibung] = ziel.split(" ");
  return { land, zielvorwahl, beschreibung: beschreibung.join(" "), herkunft, mikroUsd, genau: false };
}

async function verbrauch({ zeilen, land, von }) {
  const { verbrauchsuebersicht } = await import("../../src/billing/eingang.ts");
  assert.equal(typeof verbrauchsuebersicht, "function", "src/billing/eingang.ts reicht die Rechenfunktion verbrauchsuebersicht weiter");
  const { laender } = await verbrauchsuebersicht(zeilen);
  return laender.find((eintrag) => eintrag.land === land)?.verbrauch[von];
}

const ITALIEN = [
  zeile("IT 39 Italy", ALLE, 10_100),
  zeile("IT 393 Italy - Mobile", ALLE, 250_100),
  zeile("IT 393 Italy - Mobile - Non Surcharged", EWR, 30_100),
];
const IRLAND = [
  zeile("IE 353 Ireland", ALLE, 13_100),
  zeile("IE 35387 Ireland - Mobile Vodafone", ALLE, 543_100),
  zeile("IE 35388 Ireland - Mobile", ALLE, 41_900),
];
const ANDORRA = [zeile("AD 376 Andorra", ALLE, 60_000), zeile("AD 3763 Andorra - Mobile", ALLE, 420_000)];
const USA = [zeile("US 1 United States 48 (Zone 1)", ALLE, 5_000), zeile("US 1308286 United States - High Cost (Zone 6)", ALLE, 181_000)];
const GROSSBRITANNIEN = [
  zeile("GB 44 United Kingdom", ALLE, 4_300),
  zeile("GB 447 United Kingdom - Mobile - Non Surcharged", ALLE, 25_100),
  zeile("GB 447 United Kingdom - Mobile Other - Local", LOCAL, 300_000),
];
const KANADA_IM_INLAND_TEURER = [
  zeile("US 1 United States 48 (Zone 1)", ALLE, 5_000),
  zeile("CA 1204 Canada (Zone 1)", ALLE, 5_000),
  zeile("CA 1204 Canada (Zone 1) - Local", LOCAL, 300_000),
  zeile("CA 1604 Canada (Zone 1)", ALLE, 5_000),
];
const FRANKREICH_NUR_HANDY = [zeile("FR 336 France - Mobile", ALLE, 62_500), zeile("FR 3375076 France - Mobile Globalstar", ALLE, 2_600_000)];
const JAMAIKA = [zeile("JM 1658 Jamaica", ALLE, 332_800), zeile("JM 1876 Jamaica", ALLE, 600_000)];
const HANDYPREIS_NUR_AUS_GROSSBRITANNIEN = [
  zeile("IT 39 Italy", ALLE, 250_100),
  zeile("IT 391 Italy", ALLE, 10_100),
  zeile("IT 393 Italy - Mobile", ["44"], 10_100),
];

const FAELLE = [
  { fall: "Italien, Handy kostet aus den USA mehr als Festnetz", zeilen: ITALIEN, land: "IT", von: "US", erwartet: { festnetz: [1, 1], handy: [3, 3] } },
  { fall: "Italien, für britische Nummern gilt der günstigere Handypreis", zeilen: ITALIEN, land: "IT", von: "GB", erwartet: { festnetz: [1, 1], handy: [1, 1] } },
  { fall: "Irland, ein Handynetz ist teurer als das andere", zeilen: IRLAND, land: "IE", von: "US", erwartet: { festnetz: [1, 1], handy: [1, 5] } },
  { fall: "Andorra, Handy ist teuer", zeilen: ANDORRA, land: "AD", von: "US", erwartet: { festnetz: [1, 1], handy: [4, 4] } },
  { fall: "USA, ohne eigene Handyzeile gilt die Spanne des Festnetzes auch für Handys", zeilen: USA, land: "US", von: "US", erwartet: { festnetz: [1, 2], handy: [1, 2] } },
  { fall: "Großbritannien, der Inlandspreis gilt für britische Nummern", zeilen: GROSSBRITANNIEN, land: "GB", von: "GB", erwartet: { festnetz: [1, 1], handy: [3, 3] } },
  { fall: "Großbritannien, der Inlandspreis gilt nicht für Nummern aus den USA", zeilen: GROSSBRITANNIEN, land: "GB", von: "US", erwartet: { festnetz: [1, 1], handy: [1, 1] } },
  { fall: "Kanada, der Inlandspreis gilt für kanadische Nummern", zeilen: KANADA_IM_INLAND_TEURER, land: "CA", von: "CA", erwartet: { festnetz: [1, 3], handy: [1, 3] } },
  { fall: "Kanada, der Inlandspreis gilt trotz gleicher Vorwahl +1 nicht für Nummern aus den USA", zeilen: KANADA_IM_INLAND_TEURER, land: "CA", von: "US", erwartet: { festnetz: [1, 1], handy: [1, 1] } },
  { fall: "Frankreich, ohne Festnetzzeile gilt die Spanne der Handys, das Satellitennetz zählt nicht", zeilen: FRANKREICH_NUR_HANDY, land: "FR", von: "US", erwartet: { festnetz: [1, 1], handy: [1, 1] } },
  { fall: "Italien, gilt der Handypreis nur für britische Nummern, zählt aus den USA der Preis der kürzeren Vorwahl 39, nicht der von 391", zeilen: HANDYPREIS_NUR_AUS_GROSSBRITANNIEN, land: "IT", von: "US", erwartet: { festnetz: [1, 3], handy: [3, 3] } },
  { fall: "Jamaika, beide Vorwahlen des Landes sind anrufbar und zählen mit", zeilen: JAMAIKA, land: "JM", von: "US", erwartet: { festnetz: [3, 5], handy: [3, 5] } },
  { fall: "Kuba ist teuer, aber anrufbar und steht mit seinem Verbrauch da", zeilen: [zeile("CU 53 Cuba", ALLE, 725_000)], land: "CU", von: "US", erwartet: { festnetz: [6, 6], handy: [6, 6] } },
  { fall: "ZZ ist kein Land und fehlt", zeilen: [zeile("ZZ 888 International Networks", ALLE, FAKTOR_1)], land: "ZZ", von: "US", erwartet: undefined },
  { fall: "Italien, nur aus Großbritannien gibt es einen Preis, aus den USA fehlt der Eintrag", zeilen: [zeile("IT 39 Italy", ["44"], FAKTOR_1)], land: "IT", von: "US", erwartet: undefined },
  { fall: "Italien, nur aus Großbritannien gibt es einen Preis, von dort steht er da", zeilen: [zeile("IT 39 Italy", ["44"], FAKTOR_1)], land: "IT", von: "GB", erwartet: { festnetz: [1, 1], handy: [1, 1] } },
];

for (const { fall, zeilen, land, von, erwartet } of FAELLE) {
  test(`Die Übersicht nennt je Land die Minuten je Gesprächsminute, Nummer aus ${von}: ${fall}`, async () => {
    assert.deepEqual(await verbrauch({ zeilen, land, von }), erwartet);
  });
}

const deutschlandMitTeurer = (beschreibung) => [zeile("DE 49 Germany", ALLE, FAKTOR_1), zeile(`DE 4932 ${beschreibung}`, ALLE, FAKTOR_5)];

const SONDERNUMMERN = [
  "Germany - Premium",
  "Germany - Special",
  "Germany - Freephone",
  "Germany - Toll Free",
  "Norway - Personal Numbering - Local",
  "Norway - Perosonal Numbering - Local",
  "Germany - Service",
  "Germany - Services",
  "Germany - NGN",
  "Germany - NGCS",
  "Bulgaria - VAS - Local",
  "Comoros - Mobile Vas",
  "Greece - Short Code Plan 1 - Local",
  "Australia - Shared Cost",
  "Germany - Paging",
  "Germany - Satellite",
  "France - Mobile Globalstar",
  "Germany - PREMIUM",
  "",
];

for (const beschreibung of SONDERNUMMERN) {
  test(`Eine teure Zeile mit der Beschreibung „${beschreibung}“ ist kein Anschluss eines Menschen und ändert die Übersicht nicht`, async () => {
    assert.deepEqual(await verbrauch({ zeilen: deutschlandMitTeurer(beschreibung), land: "DE", von: "US" }), { festnetz: [1, 1], handy: [1, 1] });
  });
}

const ANSCHLUESSE_VON_MENSCHEN = [
  { beschreibung: "United Kingdom - Nomadic", erwartet: { festnetz: [1, 5], handy: [1, 5] } },
  { beschreibung: "Belgium - Mobile Roaming", erwartet: { festnetz: [1, 1], handy: [5, 5] } },
  { beschreibung: "Sweden - Vasteras", erwartet: { festnetz: [1, 5], handy: [1, 5] } },
  { beschreibung: "Australia - Serviceton", erwartet: { festnetz: [1, 5], handy: [1, 5] } },
];

for (const { beschreibung, erwartet } of ANSCHLUESSE_VON_MENSCHEN) {
  test(`Eine teure Zeile mit der Beschreibung „${beschreibung}“ zählt in der Übersicht mit`, async () => {
    assert.deepEqual(await verbrauch({ zeilen: deutschlandMitTeurer(beschreibung), land: "DE", von: "US" }), erwartet);
  });
}
