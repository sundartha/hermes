import assert from "node:assert/strict";
import { test } from "node:test";
import { groessterVerbrauch, minutenwort, passendeLaender, registerbuchstaben, uhrgroesse, verbrauchsangaben } from "../src/lib/minutenverbrauch.js";
import { withLang } from "./lang-helper.js";

const ZWEI = 2;
const DREI = 3;
const FUENF = 5;
const EINS = Object.freeze({ festnetz: [1, 1], handy: [1, 1] });

const uebersicht = (verbrauchAusDenUsa) => ({
  nummernlaender: ["US", "GB"],
  laender: Object.entries(verbrauchAusDenUsa).map(([land, verbrauch]) => ({ land, verbrauch: { US: verbrauch } })),
});

function zeilenIn(sprache, daten, nummernland = "US") {
  let zeilen;
  withLang(sprache, () => {
    zeilen = verbrauchsangaben(daten, nummernland).map(({ land, festnetz, handy }) => ({ land, festnetz: festnetz.text, handy: handy.text }));
  });
  return zeilen;
}

const SPANNEN = [
  { sprache: "de", spanne: [DREI, DREI], text: "3" },
  { sprache: "de", spanne: [1, FUENF], text: "1 bis 5" },
  { sprache: "en", spanne: [DREI, DREI], text: "3" },
  { sprache: "en", spanne: [1, FUENF], text: "1 to 5" },
];
for (const { sprache, spanne, text } of SPANNEN) {
  test(`Verbrauch von ${spanne[0]} bis ${spanne[1]} Minuten heißt in der Sprache „${sprache}“: ${text}`, () => {
    const [irland] = zeilenIn(sprache, uebersicht({ IE: { festnetz: [ZWEI, ZWEI], handy: spanne } }));
    assert.deepEqual({ festnetz: irland.festnetz, handy: irland.handy }, { festnetz: "2", handy: text });
  });
}

const VIELE_LAENDER = uebersicht({ AN: EINS, AT: EINS, EG: EINS, IT: EINS, OM: EINS, PK: EINS, US: EINS, XK: EINS, ZA: EINS });
const NAMEN = {
  de: ["Ägypten", "Bonaire, Curaçao, Saba und Sint Eustatius", "Italien", "Kosovo", "Oman", "Österreich", "Pakistan", "Südafrika", "USA"],
  en: ["Austria", "Bonaire, Curaçao, Saba and Sint Eustatius", "Egypt", "Italy", "Kosovo", "Oman", "Pakistan", "South Africa", "US"],
};
for (const [sprache, namen] of Object.entries(NAMEN)) {
  test(`Die Länder heißen in der Sprache „${sprache}“ wie dort üblich und sind darin alphabetisch sortiert`, () => {
    assert.deepEqual(zeilenIn(sprache, VIELE_LAENDER).map(({ land }) => land), namen);
  });
}

const GEBIETE_MIT_GEMEINSAMEM_PREIS = {
  de: ["Frankreich", "Guadeloupe, St. Barthélemy und St. Martin", "Haiti"],
  en: ["France", "Guadeloupe, St. Barthélemy, and St. Martin", "Haiti"],
};
for (const [sprache, namen] of Object.entries(GEBIETE_MIT_GEMEINSAMEM_PREIS)) {
  test(`Fasst Telnyx mehrere Gebiete als „GP/BL/MF“ zusammen, nennt eine Zeile in der Sprache „${sprache}“ alle drei beim Namen`, () => {
    const daten = uebersicht({ HT: EINS, "GP/BL/MF": EINS, FR: EINS });
    assert.deepEqual(zeilenIn(sprache, daten).map(({ land }) => land), namen);
  });
}

test("Ein Land ohne Angabe für das gewählte Nummernland fehlt, statt leer dazustehen", () => {
  const daten = {
    nummernlaender: ["US", "GB"],
    laender: [
      { land: "FR", verbrauch: { GB: EINS } },
      { land: "IT", verbrauch: { US: { festnetz: [1, 1], handy: [DREI, DREI] }, GB: EINS } },
    ],
  };
  assert.deepEqual(zeilenIn("de", daten, "US"), [{ land: "Italien", festnetz: "1", handy: "3" }]);
});

const WELT = uebersicht({
  AT: EINS,
  DE: EINS,
  GB: EINS,
  HT: EINS,
  IT: { festnetz: [1, 1], handy: [DREI, DREI] },
  TR: { festnetz: [1, ZWEI], handy: [1, FUENF] },
  US: EINS,
});

function gefundenIn(sprache, suche) {
  let namen;
  withLang(sprache, () => {
    namen = passendeLaender(verbrauchsangaben(WELT, "US"), suche).map(({ land }) => land);
  });
  return namen;
}

const SUCHEN = [
  { sprache: "de", suche: "", namen: ["Deutschland", "Haiti", "Italien", "Österreich", "Türkei", "UK", "USA"], warum: "ohne Eingabe stehen alle Länder da" },
  { sprache: "de", suche: "ita", namen: ["Italien"], warum: "der Anfang des Namens reicht" },
  { sprache: "de", suche: "  TÜRK ", namen: ["Türkei"], warum: "Großschreibung und Leerzeichen am Rand zählen nicht" },
  { sprache: "de", suche: "turkei", namen: ["Türkei"], warum: "ohne Umlaut getippt" },
  { sprache: "de", suche: "osterreich", namen: ["Österreich"], warum: "ohne Umlaut getippt" },
  { sprache: "de", suche: "Vereinigtes König", namen: ["UK"], warum: "der ausgeschriebene Name findet die Kurzform" },
  { sprache: "de", suche: "Germany", namen: ["Deutschland"], warum: "der englische Name findet das Land auch auf Deutsch" },
  { sprache: "en", suche: "USA", namen: ["US"], warum: "der deutsche Kurzname findet das Land auch auf Englisch" },
  { sprache: "en", suche: "united", namen: ["UK", "US"], warum: "beide ausgeschriebenen Namen fangen so an" },
  { sprache: "de", suche: "it", namen: ["Italien", "Haiti"], warum: "ein Land, das so anfängt, steht vor einem, das die Buchstaben nur enthält" },
  { sprache: "de", suche: "Atlantis", namen: [], warum: "dieses Land gibt es nicht" },
];
for (const { sprache, suche, namen, warum } of SUCHEN) {
  test(`Suche „${suche}“ in der Sprache „${sprache}“ findet ${namen.join(", ") || "kein Land"}: ${warum}`, () => {
    assert.deepEqual(gefundenIn(sprache, suche), namen);
  });
}

test("Zu jedem Land stehen Kürzel und beide Enden der Spanne bereit, damit die Sanduhr die richtige Größe bekommt", () => {
  const [, , , , tuerkei] = zeilenAusAngaben("de");
  assert.deepEqual(tuerkei, { code: "TR", land: "Türkei", festnetz: { von: 1, bis: ZWEI, text: "1 bis 2" }, handy: { von: 1, bis: FUENF, text: "1 bis 5" } });
});

function zeilenAusAngaben(sprache) {
  let zeilen;
  withLang(sprache, () => {
    zeilen = verbrauchsangaben(WELT, "US").map(({ code, land, festnetz, handy }) => ({ code, land, festnetz, handy }));
  });
  return zeilen;
}

const ELF = 11;
const UHRGROESSEN = [
  { verbrauch: 1, groesster: ELF, groesse: 0.6, warum: "eine Minute je Minute ist die kleinste Uhr" },
  { verbrauch: ELF, groesster: ELF, groesse: 1, warum: "das teuerste Ziel ist die größte Uhr" },
  { verbrauch: DREI, groesster: ELF, groesse: 0.783, warum: "dazwischen wächst die Uhr mit jeder Verdopplung gleich viel" },
  { verbrauch: 1, groesster: 1, groesse: 0.6, warum: "kostet jedes Ziel eine Minute, bleiben alle Uhren klein" },
];
for (const { verbrauch, groesster, groesse, warum } of UHRGROESSEN) {
  test(`Verbraucht ein Ziel ${verbrauch} von höchstens ${groesster} Minuten, ist die Sanduhr ${groesse}-mal so groß wie die größte: ${warum}`, () => {
    assert.equal(uhrgroesse(verbrauch, groesster), groesse);
  });
}

const WOERTER = [
  { sprache: "de", spanne: [1, 1], wort: "Minute" },
  { sprache: "de", spanne: [DREI, DREI], wort: "Minuten" },
  { sprache: "de", spanne: [1, FUENF], wort: "Minuten" },
  { sprache: "en", spanne: [1, 1], wort: "minute" },
  { sprache: "en", spanne: [1, FUENF], wort: "minutes" },
];
for (const { sprache, spanne, wort } of WOERTER) {
  test(`Hinter dem Verbrauch von ${spanne[0]} bis ${spanne[1]} steht in der Sprache „${sprache}“ das Wort „${wort}“`, () => {
    let gesehen;
    withLang(sprache, () => {
      gesehen = minutenwort({ von: spanne[0], bis: spanne[1] });
    });
    assert.equal(gesehen, wort);
  });
}

test("Die größte Sanduhr gehört zum höchsten Verbrauch der ganzen Übersicht", () => {
  assert.equal(groessterVerbrauch(verbrauchsangaben(WELT, "US")), FUENF);
});

const REGISTER = [
  { namen: ["Afghanistan", "Albanien", "Belgien"], buchstaben: ["A", "", "B"], warum: "nur das erste Land eines Buchstabens trägt ihn" },
  { namen: ["Ägypten", "Albanien", "Oman", "Österreich"], buchstaben: ["A", "", "O", ""], warum: "Ä steht bei A, Ö bei O" },
  { namen: ["Åland Islands", "Austria", "Côte d’Ivoire", "São Tomé & Príncipe"], buchstaben: ["A", "", "C", "S"], warum: "Akzente zählen nicht" },
  { namen: ["Zypern"], buchstaben: ["Z"], warum: "ein einzelner Treffer der Suche trägt seinen Buchstaben" },
  { namen: [], buchstaben: [], warum: "ohne Länder gibt es kein Register" },
];
for (const { namen, buchstaben, warum } of REGISTER) {
  test(`Im Register der Liste ${namen.join(", ") || "ohne Länder"} stehen die Buchstaben ${buchstaben.map((buchstabe) => buchstabe || "–").join(" ") || "keine"}: ${warum}`, () => {
    assert.deepEqual(registerbuchstaben(namen), buchstaben);
  });
}
