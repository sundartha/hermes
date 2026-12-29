import assert from "node:assert/strict";
import { test } from "node:test";

import { pauseVorVersuchMs } from "../../src/billing/pause-vor-versuch.ts";

for (const { wiederholung, zufall, pauseMs } of [
  { wiederholung: 1, zufall: 0, pauseMs: 250 },
  { wiederholung: 1, zufall: 1, pauseMs: 500 },
  { wiederholung: 2, zufall: 0, pauseMs: 500 },
  { wiederholung: 2, zufall: 1, pauseMs: 1000 },
  { wiederholung: 3, zufall: 0, pauseMs: 1000 },
  { wiederholung: 3, zufall: 1, pauseMs: 2000 },
  { wiederholung: 4, zufall: 0, pauseMs: 2000 },
  { wiederholung: 4, zufall: 0.5, pauseMs: 3000 },
  { wiederholung: 4, zufall: 1, pauseMs: 4000 },
]) {
  test(`Vor Wiederholung ${wiederholung} eines von Stripe abgewiesenen Aufrufs wartet Hermes beim Zufallswert ${zufall} genau ${pauseMs} ms`, () => {
    assert.equal(pauseVorVersuchMs(wiederholung, zufall), pauseMs);
  });
}
