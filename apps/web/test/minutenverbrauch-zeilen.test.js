import assert from "node:assert/strict";
import { test } from "node:test";
import { verbrauchszeilen } from "../src/lib/minutenverbrauch.js";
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
    zeilen = verbrauchszeilen(daten, nummernland);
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
