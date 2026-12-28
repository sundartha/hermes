import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { neueFracht } from "../src/scripts/geschichte/fracht.js";

const { fracht: PLAN } = JSON.parse(readFileSync(new URL("../src/lib/geschichte/ablauf.json", import.meta.url), "utf8")).bote;
const TITLE = 0;
const BEDROOM = 1;
const TAVERN = 2;
const SENATE = 3;
const GARDEN = 4;
const CLOSING = 5;
const STEPS_PER_FLIGHT = 144;
const PERCENT = 100;
const SOFTEST_JUMP_PERCENT = 10;

const cargoAt = (place) => {
  const { muenze, rolle } = neueFracht(PLAN).bei(place);
  return `Rand ${Math.round(muenze * PERCENT)} %, Rolle ${Math.round(rolle * PERCENT)} %`;
};
const flight = (from, to) => [...Array(STEPS_PER_FLIGHT + 1).keys()].map((step) => from + ((to - from) * step) / STEPS_PER_FLIGHT);

describe("Geschichte: Papyrusrolle und goldener Rand am Flügel", () => {
  for (const [name, place, expected] of [
    ["Auf dem Titelbild", TITLE, "Rand 0 %, Rolle 0 %"],
    ["Sobald das Schlafzimmer dran ist", BEDROOM, "Rand 100 %, Rolle 100 %"],
    ["Sobald die Taverne dran ist", TAVERN, "Rand 100 %, Rolle 100 %"],
    ["Sobald der Senat dran ist", SENATE, "Rand 100 %, Rolle 100 %"],
    ["Ist die Rolle im Garten abgegeben", GARDEN, "Rand 100 %, Rolle 0 %"],
    ["Beim Schlusssatz", CLOSING, "Rand 0 %, Rolle 0 %"],
  ]) {
    test(`${name}, trägt der Flügel: ${expected}`, () => assert.equal(cargoAt(place), expected));
  }

  for (const [name, from, to] of [
    ["vom Schlafzimmer zum Koch", BEDROOM, TAVERN],
    ["vom Koch zum Senat", TAVERN, SENATE],
  ]) {
    test(`Auf dem ganzen Flug ${name} bleiben Rolle und Rand am Flügel`, () => {
      assert.deepEqual([...new Set(flight(from, to).map(cargoAt))], ["Rand 100 %, Rolle 100 %"]);
    });
  }

  test("Rolle und Rand erscheinen und gehen weich, nie auf einen Schlag", () => {
    const cargo = neueFracht(PLAN);
    const steps = flight(TITLE, CLOSING).length * CLOSING;
    const values = [...Array(steps + 1).keys()].map((step) => cargo.bei((step / steps) * CLOSING));
    const jumps = values.slice(1).flatMap(({ muenze, rolle }, step) => [Math.abs(muenze - values[step].muenze), Math.abs(rolle - values[step].rolle)]);
    const largest = Math.round(Math.max(...jumps) * PERCENT);
    assert.ok(largest <= SOFTEST_JUMP_PERCENT, `größter Sprung je Bild: ${largest} %, erlaubt ${SOFTEST_JUMP_PERCENT} %`);
  });
});
