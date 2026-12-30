import assert from "node:assert/strict";
import { test } from "node:test";

import * as begriffe from "../../src/begriffe/anbieter-gespraech.ts";

const SEKUNDE_MS = 1_000;
const AUFGELEGT_MS = Date.parse("2026-03-02T10:00:00.000Z");
const UNLESBARES_ENDE = "gestern";
const nach = (sekunden) => AUFGELEGT_MS + sekunden * SEKUNDE_MS;
const sekundenNachDemAuflegen = (zeitpunktMs) => (zeitpunktMs - AUFGELEGT_MS) / SEKUNDE_MS;

for (const { wartezeitS, abrufNachS } of [
  { wartezeitS: 600, abrufNachS: 60 },
  { wartezeitS: 60, abrufNachS: 60 },
  { wartezeitS: 10, abrufNachS: 10 },
])
  test(`Wartet Hermes höchstens ${wartezeitS} Sekunden auf das Ergebnis, liest es das Gespräch zum ersten Mal ${abrufNachS} Sekunden nach dem Auflegen`, () => {
    const erster = begriffe.ersterAbrufMs({ beendetMs: AUFGELEGT_MS, wartezeitMs: wartezeitS * SEKUNDE_MS });

    assert.equal(sekundenNachDemAuflegen(erster), abrufNachS);
  });

for (const { jetztS, wartezeitS, abrufNachS } of [
  { jetztS: 5, wartezeitS: 600, abrufNachS: 60 },
  { jetztS: 60, wartezeitS: 600, abrufNachS: 600 },
  { jetztS: 599, wartezeitS: 600, abrufNachS: 600 },
  { jetztS: 1, wartezeitS: 10, abrufNachS: 10 },
])
  test(`Ist das Gespräch ${jetztS} Sekunden nach dem Auflegen nicht fertig und wartet Hermes höchstens ${wartezeitS} Sekunden, liest es das nächste Mal ${abrufNachS} Sekunden nach dem Auflegen`, () => {
    const naechster = begriffe.naechsterAbrufMs({ beendetMs: AUFGELEGT_MS, jetztMs: nach(jetztS), wartezeitMs: wartezeitS * SEKUNDE_MS });

    assert.equal(sekundenNachDemAuflegen(naechster), abrufNachS);
  });

test("Ist das gespeicherte Ende eines Anrufs nicht lesbar, sind beide Abrufe sofort fällig, statt dass der Kunde ewig auf das Ergebnis wartet", () => {
  const ende = { beendetMs: begriffe.beendetMsAus(UNLESBARES_ENDE), wartezeitMs: 600 * SEKUNDE_MS };

  const erster = begriffe.ersterAbrufMs(ende);
  const letzter = begriffe.naechsterAbrufMs({ ...ende, jetztMs: AUFGELEGT_MS });

  assert.ok(erster <= AUFGELEGT_MS, `erster Abruf: ${erster}, spätestens erwartet: ${AUFGELEGT_MS}`);
  assert.ok(letzter <= AUFGELEGT_MS, `letzter Abruf: ${letzter}, spätestens erwartet: ${AUFGELEGT_MS}`);
});
