import assert from "node:assert/strict";
import { test } from "node:test";

import * as begriffe from "../../src/begriffe/anbieter-gespraech.ts";

const SEKUNDE_MS = 1_000;
const AUFGELEGT_MS = Date.parse("2026-03-02T10:00:00.000Z");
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
