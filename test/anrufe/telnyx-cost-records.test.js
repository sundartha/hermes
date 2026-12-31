import { test } from "node:test";
import assert from "node:assert/strict";

import { parseDecimalToMicroCents } from "../../src/begriffe/kosten-umrechnung.ts";

test("3400-telnyx: Kostenparser liefert je Eingabe genau diesen Wert", () => {
  const tabelle = [
    ["0", 0],
    ["12", 1200000000],
    ["0.5", 50000000],
    ["0.0021", 210000],
    ["0.0122", 1220000],
    ["0.039", 3900000],
    ["1.687E-4", 16870],
    ["7.0E-7", 70],
    ["0.000000004", 0],
    ["1e-2", 1000000],
    ["1E2", 10000000000],
    [" 3 ", 300000000],
    ["", null],
    ["-1", null],
    ["-0.01", null],
    ["+1", null],
    ["1e7", null],
    ["1e-13", null],
    ["1e00000", null],
    ["abc", null],
    [5, null],
    [undefined, null],
    [null, null],
    ["1.0E+400", null],
    ["1e", null],
    ["E-4", null],
    ["1.", null],
    ["0.0.1", null],
    ["1.5e-3", 150000],
    ["2E2", 20000000000],
    ["1e+2", 10000000000],
    ["12.50", 1250000000],
    ["0.00000001", 1],
    ["0.000000019", 1],
    ["1e-12", 0],
    ["1e6", 100000000000000],
    ["1000000", 100000000000000],
    ["10000000", null],
    ["1e0001", 1000000000],
    ["1e-0013", null],
    ["  ", null],
    [".5", null],
  ];
  for (const [roh, erwartet] of tabelle) assert.equal(parseDecimalToMicroCents(roh), erwartet, String(roh));
});
