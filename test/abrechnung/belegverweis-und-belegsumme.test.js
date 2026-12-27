import assert from "node:assert/strict";
import { test } from "node:test";

import * as abrechnungsBegriffe from "../../src/begriffe/abrechnung.ts";

const BELEG_REF_HOECHSTLAENGE = 128;

function ausDenBegriffen(name) {
  const funktion = abrechnungsBegriffe[name];
  assert.equal(
    typeof funktion,
    "function",
    `erwartet: src/begriffe/abrechnung.ts liefert ${name}, damit es ohne Speicher nutzbar ist`,
  );
  return funktion;
}

test("isBelegRef erkennt Belegverweise und weist Rufnummern, Adressen und Freitext ab", () => {
  const isBelegRef = ausDenBegriffen("isBelegRef");
  const faelle = [
    ["v3:MdI91X4lWFEs7IgbBEOT9M4=", true],
    ["conv_abc:123=x-y", true],
    ["a".repeat(BELEG_REF_HOECHSTLAENGE), true],
    ["a".repeat(BELEG_REF_HOECHSTLAENGE + 1), false],
    ["", false],
    ["+4915799990001", false],
    ["foo@bar.de", false],
    ["ein satz mit leerzeichen", false],
    [null, false],
    [undefined, false],
    [42, false],
  ];
  for (const [wert, erwartet] of faelle)
    assert.equal(isBelegRef(wert), erwartet, `isBelegRef(${JSON.stringify(wert)})`);
});
