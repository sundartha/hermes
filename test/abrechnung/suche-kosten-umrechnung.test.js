import assert from "node:assert/strict";
import { test } from "node:test";

import { sucheKostenMikroUsd } from "../../src/billing/suche-kosten.ts";

test("suche-kosten: der Exa-Betrag in USD wird auf ganze Mikro-USD gerundet, ein unbrauchbarer Betrag ergibt keinen Wert", () => {
  for (const [kostenUsd, erwartet] of [
    [0.01, 10_000],
    [0.007, 7000],
    [0.008, 8000],
    [5, 5_000_000],
    [0, 0],
    [0.0000004, 0],
    [-0.01, null],
    ["0.01", null],
    [Number.NaN, null],
    [Number.POSITIVE_INFINITY, null],
    [null, null],
    [undefined, null],
  ]) assert.equal(sucheKostenMikroUsd(kostenUsd), erwartet, `${String(kostenUsd)} USD`);
});
