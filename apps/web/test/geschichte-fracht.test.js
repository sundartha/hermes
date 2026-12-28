import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { neueFracht } from "../src/scripts/geschichte/fracht.js";

const { fracht: PLAN, frachtMs: SOFTLY_MS } = JSON.parse(readFileSync(new URL("../src/lib/geschichte/ablauf.json", import.meta.url), "utf8")).bote;
const TITLE = 0;
const BEDROOM = 1;
const TAVERN = 2;
const SENATE = 3;
const GARDEN = 4;
const CLOSING = 5;
const STEPS_PER_FLIGHT = 144;
const PERCENT = 100;
const LARGEST_JUMP_PERCENT = 8;
const FRAME_MS = 16;
const SWIPE_FRAMES = 30;
const HALF_GROWN_AFTER_FRAMES = 11;
const TITLE_FADES = 0.03;
const LIFT_OFF = 0.25;
const ALMOST_LANDED = 0.03;
const HALF_TURN = Math.PI;
const HALF = 0.5;

const inPercent = (value) => `${Math.round(value * PERCENT)} %`;
const cargoAt = (place) => {
  const cargo = neueFracht(PLAN, SOFTLY_MS);
  cargo.weiter(0, place, true);
  return inPercent(cargo.wert());
};
const cargoAlong = (places, frameMs) => {
  const cargo = neueFracht(PLAN, SOFTLY_MS);
  return places.map((place) => {
    cargo.weiter(frameMs, place, false);
    return cargo.wert();
  });
};
const eased = (part) => HALF - Math.cos(HALF_TURN * part) * HALF;
const flight = (from, to) => [...Array(STEPS_PER_FLIGHT + 1).keys()].map((step) => from + (to - from) * eased(step / STEPS_PER_FLIGHT));

describe("Geschichte: Papyrusrolle und goldener Rand am Flügel", () => {
  for (const [name, place, expected] of [
    ["Auf dem Titelbild", TITLE, "0 %"],
    ["Solange die Titelschrift noch ausblendet", TITLE + TITLE_FADES, "0 %"],
    ["Hat der Flügel vom Titelbild abgehoben", TITLE + LIFT_OFF, "100 %"],
    ["Sobald das Schlafzimmer dran ist", BEDROOM, "100 %"],
    ["Sobald die Taverne dran ist", TAVERN, "100 %"],
    ["Sobald der Senat dran ist", SENATE, "100 %"],
    ["Kurz vor der Landung im Garten", GARDEN - ALMOST_LANDED, "100 %"],
    ["Ist sie am Zettel im Garten abgegeben", GARDEN, "0 %"],
    ["Beim Schlusssatz", CLOSING, "0 %"],
  ]) {
    test(`${name}, ist sie zu ${expected} zu sehen`, () => assert.equal(cargoAt(place), expected));
  }

  for (const [name, from, to] of [
    ["vom Schlafzimmer zum Koch", BEDROOM, TAVERN],
    ["vom Koch zum Senat", TAVERN, SENATE],
  ]) {
    test(`Auf dem ganzen Flug ${name} bleiben Rolle und Rand am Flügel`, () => {
      assert.deepEqual([...new Set(cargoAlong(flight(from, to), FRAME_MS).map(inPercent))], ["100 %"]);
    });
  }

  test("Rolle und Rand erscheinen und gehen weich, nie auf einen Schlag", () => {
    const places = [TITLE, BEDROOM, TAVERN, SENATE, GARDEN].flatMap((scene) => flight(scene, scene + 1));
    const values = cargoAlong(places, FRAME_MS);
    const jumps = values.slice(1).map((value, step) => Math.abs(value - values[step]));
    const largest = Math.round(Math.max(...jumps) * PERCENT);
    assert.ok(largest <= LARGEST_JUMP_PERCENT, `größter Sprung je Bild: ${largest} %, erlaubt ${LARGEST_JUMP_PERCENT} %`);
  });

  test("Auch bei einem schnellen Wisch am Handy wächst die Rolle weich und ist nach 11 Bildern erst zur Hälfte da", () => {
    const swipe = [TITLE, ...Array(SWIPE_FRAMES).fill(BEDROOM)];
    const values = cargoAlong(swipe, FRAME_MS);
    assert.equal(inPercent(values[HALF_GROWN_AFTER_FRAMES]), "50 %");
    assert.equal(inPercent(values.at(-1)), "100 %");
  });
});
