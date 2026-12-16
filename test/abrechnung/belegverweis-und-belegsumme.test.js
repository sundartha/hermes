import assert from "node:assert/strict";
import { test } from "node:test";

import * as abrechnungsBegriffe from "../../src/begriffe/abrechnung.ts";

const BELEG_REF_HOECHSTLAENGE = 128;
const VORLAEUFIG_MIKRO_CENTS = 100;
const BELEGT_MIKRO_CENTS = 250;

const VORLAEUFIG = { reife: "vorlaeufig", betragMikroCents: VORLAEUFIG_MIKRO_CENTS };
const BELEGT = { reife: "belegt", betragMikroCents: BELEGT_MIKRO_CENTS };
const BELEGT_OHNE_KOSTEN = { reife: "belegt", betragMikroCents: 0 };
const NICHT_SUMMIERBAR = [
  { reife: "erwartet", betragMikroCents: 1000 },
  { reife: "beleg_strukturell_unbeschaffbar", betragMikroCents: 1000 },
  { betragMikroCents: 1000 },
  { reife: "belegt", betragMikroCents: -5 },
  { reife: "belegt", betragMikroCents: 1.5 },
  { reife: "belegt", betragMikroCents: "7" },
  { reife: "belegt", betragMikroCents: null },
  { reife: "belegt" },
];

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

test("summierbareBelegzeilen behält nur vorläufige und belegte Zeilen mit gültigem Betrag", () => {
  const summierbareBelegzeilen = ausDenBegriffen("summierbareBelegzeilen");
  assert.deepEqual(
    summierbareBelegzeilen([VORLAEUFIG, ...NICHT_SUMMIERBAR, BELEGT, BELEGT_OHNE_KOSTEN]),
    [VORLAEUFIG, BELEGT, BELEGT_OHNE_KOSTEN],
  );
  for (const zeile of NICHT_SUMMIERBAR)
    assert.deepEqual(summierbareBelegzeilen([zeile]), [], JSON.stringify(zeile));
});

test("costEvidenceSumMicroCents summiert nur summierbare Zeilen und ist ohne Zeilen 0", () => {
  const costEvidenceSumMicroCents = ausDenBegriffen("costEvidenceSumMicroCents");
  assert.equal(
    costEvidenceSumMicroCents([VORLAEUFIG, ...NICHT_SUMMIERBAR, BELEGT]),
    VORLAEUFIG_MIKRO_CENTS + BELEGT_MIKRO_CENTS,
  );
  assert.equal(costEvidenceSumMicroCents(NICHT_SUMMIERBAR), 0);
  assert.equal(costEvidenceSumMicroCents([]), 0);
});
