import { test } from "node:test";
import assert from "node:assert/strict";

import { parseDecimalToMicroCents } from "../../src/begriffe/kosten-umrechnung.ts";

const FLOAT_FIFTH = 0.2;
const FLOAT_TENTH = 0.1;
const FLOAT_THREE_TENTHS = 0.3;
const NUMBER_TYPED_PRICE = 0.0122;
const PARSED_MICRO_CENTS_OF_0_0122 = 1220000;
const PARSED_MICRO_CENTS_OF_0_039 = 3900000;
const PARSED_MICRO_CENTS_OF_1E_MINUS_3 = 100000;
const PARSED_MICRO_CENTS_OF_1_687E_MINUS_4 = 16870;
const PARSED_MICRO_CENTS_OF_7E_MINUS_7 = 70;
const PARSED_MICRO_CENTS_OF_ONE_UNIT = 100000000;
const SUMMED_MICRO_CENTS_FIRST = 8000000;
const SUMMED_MICRO_CENTS_SECOND = 30000000;

const PARSER_CASES = [
  ["0.0122", PARSED_MICRO_CENTS_OF_0_0122],
  ["0", 0],
  ["1", PARSED_MICRO_CENTS_OF_ONE_UNIT],
  ["1.687E-4", PARSED_MICRO_CENTS_OF_1_687E_MINUS_4],
  ["1.687e-4", PARSED_MICRO_CENTS_OF_1_687E_MINUS_4],
  ["1e-3", PARSED_MICRO_CENTS_OF_1E_MINUS_3],
  ["7.0E-7", PARSED_MICRO_CENTS_OF_7E_MINUS_7],
  ["0.000000004", 0],
  ["0.0000", 0],
];

for (const [input, expected] of PARSER_CASES) {
  test(`parseDecimalToMicroCents("${input}") === ${expected}`, () => {
    assert.equal(parseDecimalToMicroCents(input), expected);
  });
}

const PARSER_INVALID_CASES = [
  "abc",
  "",
  null,
  undefined,
  NUMBER_TYPED_PRICE,
  "-0.01",
  "1.0E+400",
  "1e",
  "E-4",
  "1.",
  "0.0.1",
  "+0.01",
];

for (const input of PARSER_INVALID_CASES) {
  test(`parseDecimalToMicroCents(${JSON.stringify(input)}) === null`, () => {
    assert.equal(parseDecimalToMicroCents(input), null);
  });
}

test("parseDecimalToMicroCents: Ganzzahl-Summe ohne Float-Fehler (0.07+0.01 === 8000000 exakt)", () => {
  const sum = parseDecimalToMicroCents("0.07") + parseDecimalToMicroCents("0.01");
  assert.equal(sum, SUMMED_MICRO_CENTS_FIRST);
});

test("parseDecimalToMicroCents: Float-Fehlerklasse demonstriert (0.1+0.2 !== 0.3 in JS), Parser bleibt exakt", () => {
  assert.notEqual(FLOAT_TENTH + FLOAT_FIFTH, FLOAT_THREE_TENTHS, "Kontrollannahme: klassischer IEEE754-Rundungsfehler");
  const sum = parseDecimalToMicroCents("0.1") + parseDecimalToMicroCents("0.2");
  assert.equal(sum, SUMMED_MICRO_CENTS_SECOND);
});

test("parseDecimalToMicroCents: Einheiten-Riegel 10^8 (0.039 -> 3900000, NICHT 39000)", () => {
  assert.equal(parseDecimalToMicroCents("0.039"), PARSED_MICRO_CENTS_OF_0_039);
});

test("parseDecimalToMicroCents: wissenschaftliche Notation ist gueltig (1.687E-4 === 16870)", () => {
  assert.equal(parseDecimalToMicroCents("1.687E-4"), PARSED_MICRO_CENTS_OF_1_687E_MINUS_4);
});

test("3400-telnyx: Kostenparser liefert je Eingabe genau diesen Wert", () => {
  const tabelle = [
    ["0", 0],
    ["12", 1200000000],
    ["0.5", 50000000],
    ["0.0021", 210000],
    ["1e-2", 1000000],
    ["1E2", 10000000000],
    [" 3 ", 300000000],
    ["", null],
    ["-1", null],
    ["+1", null],
    ["1e7", null],
    ["1e-13", null],
    ["1e00000", null],
    ["abc", null],
    [5, null],
    [undefined, null],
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
