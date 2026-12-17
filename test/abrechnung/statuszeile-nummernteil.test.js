import assert from "node:assert/strict";
import { test } from "node:test";

import { statuszeile } from "../../src/billing/statuszeile.ts";
import { STATUSZEILE_TEXTE } from "../../src/i18n/statuszeile-texte.ts";

const TRENNER = " · ";
const NUMMER = "+4930123456";
const RESTMINUTEN = 42;

const FAELLE = [
  { name: "leerer Nummernstatus", numberStatus: "", nummer: null, erwartet: (texte) => texte.keineNummer },
  { name: "Nummernstatus null", numberStatus: null, nummer: null, erwartet: (texte) => texte.keineNummer },
  { name: "fehlender Nummernstatus", numberStatus: undefined, nummer: null, erwartet: (texte) => texte.keineNummer },
  { name: "Nummernstatus none", numberStatus: "none", nummer: null, erwartet: (texte) => texte.keineNummer },
  { name: "Nummernstatus released", numberStatus: "released", nummer: null, erwartet: (texte) => texte.keineNummer },
  {
    name: "Nummernstatus provisioning",
    numberStatus: "provisioning",
    nummer: null,
    erwartet: (texte) => texte.nummerWirdEingerichtet,
  },
  { name: "aktive Nummer", numberStatus: "active", nummer: NUMMER, erwartet: (texte) => texte.nummer(NUMMER) },
  { name: "aktiv ohne Nummer", numberStatus: "active", nummer: null, erwartet: (texte) => texte.keineNummer },
];

for (const sprache of ["de", "en"]) {
  for (const { name, numberStatus, nummer, erwartet } of FAELLE) {
    const nummernteil = erwartet(STATUSZEILE_TEXTE[sprache]);
    test(`Statuszeile (${sprache}), ${name}: zeigt „${nummernteil}“`, () => {
      const zeile = statuszeile({
        sprache,
        zustand: "aktiv",
        cancelAtPeriodEnd: false,
        endetAm: null,
        nummer,
        numberStatus,
        restminuten: RESTMINUTEN,
      });

      assert.equal(zeile.split(TRENNER)[1], nummernteil, `Nummernteil der Statuszeile ist „${nummernteil}“`);
    });
  }
}
