import assert from "node:assert/strict";
import { test } from "node:test";

import { pruefungFaellig } from "../../src/billing/eingang.ts";

const GEPRUEFT = "2026-12-28T10:00:00.000Z";

const FAELLE = [
  { lage: "nach 23:59:59 noch nicht", geprueft: GEPRUEFT, jetzt: "2026-12-29T09:59:59.000Z", faellig: false },
  { lage: "nach genau 24 Stunden", geprueft: GEPRUEFT, jetzt: "2026-12-29T10:00:00.000Z", faellig: true },
  { lage: "nach zwei Tagen", geprueft: GEPRUEFT, jetzt: "2026-12-30T10:00:00.000Z", faellig: true },
];

for (const { lage, geprueft, jetzt, faellig } of FAELLE) {
  test(`Die Preisliste ist wieder zu prüfen: ${lage}`, () => {
    assert.equal(pruefungFaellig({ geprueftAtMs: Date.parse(geprueft), jetztMs: Date.parse(jetzt) }), faellig);
  });
}

test("Eine nie geprüfte Preisliste ist sofort zu prüfen", () => {
  assert.equal(pruefungFaellig({ geprueftAtMs: null, jetztMs: Date.parse(GEPRUEFT) }), true);
});
