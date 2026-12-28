import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { neueFahrt } from "../src/scripts/geschichte/fahrt.js";
import { imTaktDerFahrt, ohneHalt } from "../src/scripts/geschichte/rechnen.js";
import { schlussBei, schlusssatzBei } from "../src/scripts/geschichte/schluss.js";

const START = 100;
const STATION = 500;
const FINISH = 900;
const HALF = 0.5;
const STEPS = 100;
const STATION_STEP = 50;
const USUAL_STEP_PX = 8;
const SLOWEST_STEP_PX = 4;

const FIRST_SCENE = 0.2;
const ON_THE_WAY = 0.3;
const NEXT_SCENE = 0.4;
const AT_FIRST_SCENE_PX = 10;
const HALFWAY_PX = 20;
const AT_NEXT_SCENE_PX = 30;
const DETOUR_PX = 500;

const LAYOUTS = JSON.parse(readFileSync(new URL("../src/lib/geschichte/desktop.json", import.meta.url), "utf8"));
const TO_THE_SENATE = 2;
const TO_THE_CLOSING_SENTENCE = 4;
const LAST_BIT_OF_THE_RIDE = 0.002;
const REST_OF_THE_RIDE_ABOVE_THE_HEAD = 0.15;

const IN_THE_GARDEN = 0.949;
const CONVERSATION_ALREADY_FAR_AHEAD = 0.99;
const CLOSING_SENTENCE = 1;
const JUST_LEFT = 0.1;
const NEARLY_THERE = 0.7;

const TIMES = JSON.parse(readFileSync(new URL("../src/lib/geschichte/ablauf.json", import.meta.url), "utf8"));
const CONVERSATION_NEARLY_OVER = 0.999;
const WING_STILL_ABOVE_THE_SENTENCE = 0.96;

const STRAIGHT = [[0, START], [HALF, STATION], [1, FINISH]];
const THERE_AND_BACK = [[0, START], [HALF, FINISH], [1, STATION]];
const USUAL_WAY = new Map([[FIRST_SCENE, AT_FIRST_SCENE_PX], [NEXT_SCENE, AT_NEXT_SCENE_PX]]);

const placesOn = (way) => [...Array(STEPS + 1).keys()].map((step) => ohneHalt(way, step / STEPS));
const placeOnUsualWay = (stand) => USUAL_WAY.get(stand) ?? DETOUR_PX;

describe("Geschichte: Wie Flügel und Kamera zur nächsten Szene kommen", () => {
  for (const [name, way] of [["geradeaus", STRAIGHT], ["hin und zurück", THERE_AND_BACK]]) {
    test(`Der Flügel kommt ${name} an jeder Station genau vorbei und schießt nirgends darüber hinaus`, () => {
      const places = placesOn(way);
      assert.deepEqual([places[0], places[STATION_STEP], places[STEPS]], way.map(([, place]) => place));
      assert.deepEqual([Math.min(...places), Math.max(...places)], [START, FINISH]);
    });
  }

  test("Der Flügel bremst an einer Station auf halbem Weg nicht ab, sondern fliegt in einem Zug hindurch", () => {
    const places = placesOn(STRAIGHT);
    const slowest = Math.min(places[STATION_STEP] - places[STATION_STEP - 1], places[STATION_STEP + 1] - places[STATION_STEP]);
    assert.ok(slowest > SLOWEST_STEP_PX, `An der Station fliegt er ${slowest.toFixed(1)} px je Schritt, im Schnitt sind es ${USUAL_STEP_PX} px`);
  });

  test("Die Kamera fährt beim Weiterschalten direkt zur nächsten Szene, ohne den Umweg dazwischen", () => {
    const ride = neueFahrt();
    const cameraAfter = (share, stand) => {
      ride.fahre([FIRST_SCENE, NEXT_SCENE], share);
      return ride.direkt(stand, placeOnUsualWay);
    };
    assert.deepEqual([cameraAfter(0, FIRST_SCENE), cameraAfter(HALF, ON_THE_WAY), cameraAfter(1, NEXT_SCENE)], [AT_FIRST_SCENE_PX, HALFWAY_PX, AT_NEXT_SCENE_PX]);
  });

  test("Nach einer Größenänderung folgt die Kamera wieder dem gewohnten Weg", () => {
    const ride = neueFahrt();
    ride.fahre([FIRST_SCENE, NEXT_SCENE], HALF);
    ride.vergiss();
    assert.equal(ride.direkt(ON_THE_WAY, placeOnUsualWay), DETOUR_PX);
  });

  for (const [name, { wege }] of [["Vollbild", LAYOUTS.quer ?? LAYOUTS], ["halben Bildschirm und am Handy", LAYOUTS.hoch]]) {
    test(`Im ${name} schwebt der Flügel im Senat erst über Caesars Kopf und sitzt schon, bevor die Fahrt endet, statt am Ende hinunterzurucken`, () => {
      const heightWith = imTaktDerFahrt(wege[TO_THE_SENATE].landung);
      assert.deepEqual([heightWith(REST_OF_THE_RIDE_ABOVE_THE_HEAD), heightWith(LAST_BIT_OF_THE_RIDE)], [1, 0]);
    });
  }

  test("Der Zettel sinkt vor dem Schlusssatz mit der Fahrt und steigt auf dem Rückweg genauso, statt dem Flügel vorauszueilen", () => {
    const ride = neueFahrt();
    const sunkAt = (stand) => schlussBei(LAYOUTS.hoch.zettel, stand, ride);
    const sunkOnTheWay = (part) => {
      ride.fahre([IN_THE_GARDEN, CLOSING_SENTENCE], part, TO_THE_CLOSING_SENTENCE);
      return sunkAt(CONVERSATION_ALREADY_FAR_AHEAD);
    };
    assert.deepEqual([sunkAt(IN_THE_GARDEN), sunkOnTheWay(JUST_LEFT), sunkOnTheWay(NEARLY_THERE), sunkAt(CLOSING_SENTENCE)], [0, 0, 1, 1]);
  });

  test("Der Schlusssatz erscheint erst, wenn der Flügel an ihm vorbei ist, und ist auf dem Rückweg weg, bevor der Flügel wieder darüberfliegt", () => {
    const ride = neueFahrt();
    const visibleAt = (stand) => schlusssatzBei(TIMES, stand, ride);
    const visibleOnTheWay = (part) => {
      ride.fahre([IN_THE_GARDEN, CLOSING_SENTENCE], part, TO_THE_CLOSING_SENTENCE);
      return visibleAt(CONVERSATION_NEARLY_OVER);
    };
    assert.deepEqual([visibleAt(IN_THE_GARDEN), visibleOnTheWay(WING_STILL_ABOVE_THE_SENTENCE), visibleAt(CLOSING_SENTENCE)], [0, 0, 1]);
  });
});
