import assert from "node:assert/strict";
import { test } from "node:test";

import { waehlePreis } from "../../src/begriffe/eingang.ts";

const US_NUMMER = "+14155550100";
const KANADISCHE_NUMMER = "+16045550100";
const DEUTSCHE_NUMMER = "+491713920012";
const DOMINIKANISCHE_NUMMER = "+18095550100";

const EWR = "30 31 32 33 34 351 352 353 354 356 357 358 359 36 370 371 372 385 386 39 40 420 421 423 43 45 46 47 48 49".split(" ");
const HOCHPREISLAENDER =
  "1671 1787 1808 1809 1829 1849 1907 1939 27 299 350 355 376 381 41 51 52 54 61 62 63 64 65 7 81 852 86 886 90 91 966 972 976".split(" ");
const ALLE = [];
const LOCAL = ["local"];

function zeile(ziel, herkunft, mikroUsd) {
  const [land, zielvorwahl] = ziel.split(" ");
  return { land, zielvorwahl, herkunft, mikroUsd, genau: false };
}

const LISTE_VOM_28_12_2026 = [
  zeile("IT 39", ALLE, 10_100),
  zeile("IT 39", EWR, 6_100),
  zeile("IT 393", LOCAL, 40_000),
  zeile("IT 393", ALLE, 250_100),
  zeile("IT 393", EWR, 30_100),
  zeile("IT 39333", ALLE, 250_100),
  zeile("IT 39333", EWR, 30_100),
  zeile("DE 49", ALLE, 23_100),
  zeile("DE 49", EWR, 8_100),
  zeile("DE 49", HOCHPREISLAENDER, 350_000),
  zeile("DE 493", LOCAL, 10_000),
  zeile("DE 49151", LOCAL, 29_000),
  zeile("DE 491511", ALLE, 40_100),
  zeile("DE 491511", EWR, 20_100),
  zeile("DE 491511", HOCHPREISLAENDER, 537_500),
  zeile("US 1", ALLE, 5_000),
  zeile("US 1415", ALLE, 5_000),
  zeile("CA 1604", ALLE, 5_000),
  zeile("DO 1809", ALLE, 48_600),
];

const ECHTE_PREISE = [
  { fall: "US-Nummer zu italienischem Handy", von: US_NUMMER, nach: "+393331234567", erwartet: 250_100 },
  { fall: "deutsche Nummer zu italienischem Handy", von: DEUTSCHE_NUMMER, nach: "+393331234567", erwartet: 30_100 },
  { fall: "US-Nummer zu deutschem Handy", von: US_NUMMER, nach: "+4915112345678", erwartet: 40_100 },
  { fall: "deutsche Nummer zu deutschem Handy", von: DEUTSCHE_NUMMER, nach: "+4915112345678", erwartet: 20_100 },
  { fall: "deutsche Nummer zu deutschem Festnetz, Inlandspreis", von: DEUTSCHE_NUMMER, nach: "+49301234567", erwartet: 10_000 },
  { fall: "US-Nummer zu deutschem Festnetz, kein Inlandspreis", von: US_NUMMER, nach: "+49301234567", erwartet: 23_100 },
  { fall: "dominikanische Nummer zu deutschem Handy, mit Aufschlag", von: DOMINIKANISCHE_NUMMER, nach: "+4915112345678", erwartet: 537_500 },
  { fall: "Ziel, das in der Liste fehlt", von: US_NUMMER, nach: "+999123456", erwartet: null },
];

for (const { fall, von, nach, erwartet } of ECHTE_PREISE) {
  test(`Preisliste vom 28.12.2026, ${fall}: ${erwartet ?? "kein Preis"}`, () => {
    assert.equal(waehlePreis({ von, nach, zeilen: LISTE_VOM_28_12_2026 }), erwartet);
  });
}

const US_INLANDSPREIS = [
  zeile("US 1", ALLE, 5_000),
  zeile("CA 1604", ALLE, 5_000),
  zeile("US 1415", LOCAL, 2_000),
  zeile("US 1415", ALLE, 6_000),
];
const TEURE_VORWAHL_NUR_AUS_FRANKREICH = [zeile("DE 4930", ["33"], 90_000), zeile("DE 49", ALLE, 23_100)];
const EINZELNE_NUMMER = [{ ...zeile("GB 448001111", ALLE, 70_000), genau: true }, zeile("GB 44", ALLE, 12_000)];
const INLAND_LISTE_ALLE = [
  zeile("DE 49", ALLE, 30_000),
  zeile("DE 49", LOCAL, 10_000),
  zeile("DE 49", ["49171"], 20_000),
];
const LISTE_NEBEN_ALLE = [zeile("DE 49", ALLE, 30_000), zeile("DE 49", ["1"], 20_000)];
const ZWEI_LISTEN = [zeile("DE 49", ["1"], 30_000), zeile("DE 49", ["1809", "1829"], 20_000)];
const LISTE_MIT_KURZER_UND_LANGER_VORWAHL = [zeile("DE 49", ["1", "1809"], 20_000), zeile("DE 49", ["180"], 30_000)];
const LAENGERES_ZIEL_NEBEN_INLAND = [zeile("DE 49", LOCAL, 10_000), zeile("DE 49151", ALLE, 40_000)];

const REGELN = [
  { regel: "eine US-Nummer bekommt den Inlandspreis der USA", von: US_NUMMER, nach: "+14155550123", zeilen: US_INLANDSPREIS, erwartet: 2_000 },
  { regel: "eine kanadische Nummer bekommt ihn trotz +1 nicht", von: KANADISCHE_NUMMER, nach: "+14155550123", zeilen: US_INLANDSPREIS, erwartet: 6_000 },
  { regel: "gilt die längere Zielvorwahl nur für andere Herkunft, zählt die kürzere", von: US_NUMMER, nach: "+49301234567", zeilen: TEURE_VORWAHL_NUR_AUS_FRANKREICH, erwartet: 23_100 },
  { regel: "gilt nur eine Zeile für andere Herkunft, gibt es keinen Preis", von: US_NUMMER, nach: "+49301234567", zeilen: [zeile("DE 49", ["33"], 90_000)], erwartet: null },
  { regel: "die längere Zielvorwahl geht dem Inlandspreis vor", von: DEUTSCHE_NUMMER, nach: "+4915112345678", zeilen: LAENGERES_ZIEL_NEBEN_INLAND, erwartet: 40_000 },
  { regel: "eine Zeile für genau eine Nummer gilt für diese", von: US_NUMMER, nach: "+448001111", zeilen: EINZELNE_NUMMER, erwartet: 70_000 },
  { regel: "eine Zeile für genau eine Nummer gilt nicht für eine längere", von: US_NUMMER, nach: "+4480011112", zeilen: EINZELNE_NUMMER, erwartet: 12_000 },
  { regel: "bei gleicher Zielvorwahl gewinnt der Inlandspreis vor einer Vorwahlliste", von: DEUTSCHE_NUMMER, nach: "+49301234567", zeilen: INLAND_LISTE_ALLE, erwartet: 10_000 },
  { regel: "bei gleicher Zielvorwahl gewinnt eine Vorwahlliste vor der Zeile für alle", von: US_NUMMER, nach: "+49301234567", zeilen: LISTE_NEBEN_ALLE, erwartet: 20_000 },
  { regel: "von zwei Vorwahllisten gewinnt die mit der längeren passenden Vorwahl", von: DOMINIKANISCHE_NUMMER, nach: "+49301234567", zeilen: ZWEI_LISTEN, erwartet: 20_000 },
  { regel: "in einer Vorwahlliste zählt die längste passende Vorwahl", von: DOMINIKANISCHE_NUMMER, nach: "+49301234567", zeilen: LISTE_MIT_KURZER_UND_LANGER_VORWAHL, erwartet: 20_000 },
  { regel: "bei Gleichstand gilt der höhere Preis, wenn er zuerst steht", von: US_NUMMER, nach: "+49301234567", zeilen: [zeile("DE 49", ALLE, 30_000), zeile("DE 49", ALLE, 20_000)], erwartet: 30_000 },
  { regel: "bei Gleichstand gilt der höhere Preis, wenn er zuletzt steht", von: US_NUMMER, nach: "+49301234567", zeilen: [zeile("DE 49", ALLE, 20_000), zeile("DE 49", ALLE, 30_000)], erwartet: 30_000 },
  { regel: "ein kostenloses Ziel kostet 0 und gilt nicht als Ziel ohne Preis", von: US_NUMMER, nach: "+49301234567", zeilen: [zeile("DE 49", ALLE, 0)], erwartet: 0 },
];

for (const { regel, von, nach, zeilen, erwartet } of REGELN) {
  test(`Minutenpreis: ${regel}`, () => {
    assert.equal(waehlePreis({ von, nach, zeilen }), erwartet);
  });
}
