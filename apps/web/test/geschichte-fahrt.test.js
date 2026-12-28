import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { neueFahrt } from "../src/scripts/geschichte/fahrt.js";
import { ohneHalt } from "../src/scripts/geschichte/rechnen.js";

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
const TOLERANCE = 1e-9;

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
    ride.fahre(FIRST_SCENE, NEXT_SCENE);
    assert.equal(ride.direkt(FIRST_SCENE, placeOnUsualWay), AT_FIRST_SCENE_PX);
    assert.ok(Math.abs(ride.direkt(ON_THE_WAY, placeOnUsualWay) - HALFWAY_PX) < TOLERANCE, `Auf halbem Weg steht die Kamera bei ${ride.direkt(ON_THE_WAY, placeOnUsualWay)} statt bei ${HALFWAY_PX}`);
    assert.equal(ride.direkt(NEXT_SCENE, placeOnUsualWay), AT_NEXT_SCENE_PX);
  });

  test("Nach einer Größenänderung folgt die Kamera wieder dem gewohnten Weg", () => {
    const ride = neueFahrt();
    ride.fahre(FIRST_SCENE, NEXT_SCENE);
    ride.vergiss();
    assert.equal(ride.direkt(ON_THE_WAY, placeOnUsualWay), DETOUR_PX);
  });
});
