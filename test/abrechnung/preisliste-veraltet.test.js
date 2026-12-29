import assert from "node:assert/strict";
import { test } from "node:test";

import { preislisteVeraltet } from "../../src/billing/eingang.ts";

const GEPRUEFT = "2026-12-28T10:00:00.000Z";

const FAELLE = [
  { lage: "nach einem Tag noch nicht", jetzt: "2026-12-29T10:00:00.000Z", veraltet: false },
  { lage: "nach genau 72 Stunden noch nicht", jetzt: "2026-12-31T10:00:00.000Z", veraltet: false },
  { lage: "nach 72 Stunden und einer Sekunde", jetzt: "2026-12-31T10:00:01.000Z", veraltet: true },
];

for (const { lage, jetzt, veraltet } of FAELLE) {
  test(`Eine Preisliste gilt drei Tage nach der letzten erfolgreichen Prüfung als veraltet: ${lage}`, () => {
    assert.equal(preislisteVeraltet({ geprueftAtMs: Date.parse(GEPRUEFT), jetztMs: Date.parse(jetzt) }), veraltet);
  });
}

test("Eine nie geladene Preisliste gilt nicht als veraltet", () => {
  assert.equal(preislisteVeraltet({ geprueftAtMs: null, jetztMs: Date.parse(GEPRUEFT) }), false);
});
