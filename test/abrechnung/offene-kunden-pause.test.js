import assert from "node:assert/strict";
import { test } from "node:test";

import { naechsterVersuchInS } from "../../src/billing/offene-kunden.ts";

for (const { versuche, sekunden } of [
  { versuche: 1, sekunden: 60 },
  { versuche: 2, sekunden: 120 },
  { versuche: 3, sekunden: 240 },
  { versuche: 4, sekunden: 480 },
  { versuche: 5, sekunden: 900 },
  { versuche: 20, sekunden: 900 },
  { versuche: 5000, sekunden: 900 },
]) {
  test(`Nach ${versuche} gescheiterten Versuchen fragt Hermes für den Kunden in ${sekunden} Sekunden wieder bei Stripe`, () => {
    assert.equal(naechsterVersuchInS(versuche), sekunden);
  });
}
