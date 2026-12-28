import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { neueFahrt, neuesZugtempo } from "../src/scripts/startseite/fahrt.js";

const FRAME_MS = 16;
const FAST_FRAME_MS = 8;
const STALL_MS = 400;
const GLIDE_MS = 750;
const WINDOW_PX = 900;
const START_PX = 1000;
const NEXT_STOP_PX = START_PX + WINDOW_PX;
const LONGEST_RIDE_MS = 1200;
const RESTING_PX_PER_MS = 0;
const FLICK_PX_PER_MS = 1.5;
const HARD_FLICK_PX_PER_MS = 12;
const STALL_AFTER_FRAMES = 5;
const TOLERATED_TEMPO_CHANGE = 0.5;
const LARGEST_LEAP_IN_USUAL_STEPS = 3;
const DRAG_STEP_PX = 32;
const DRAG_PX_PER_MS = DRAG_STEP_PX / FRAME_MS;
const PAUSE_BEFORE_LETTING_GO_MS = 200;

const nextScene = { von: START_PX, ziel: NEXT_STOP_PX, tempo: RESTING_PX_PER_MS, dauer: GLIDE_MS };
const previousScene = { ...nextScene, von: NEXT_STOP_PX, ziel: START_PX };

function ride(glide, frameMs = FRAME_MS) {
  const fahrt = neueFahrt(glide);
  const places = [glide.von];
  for (let ms = 0; ms < LONGEST_RIDE_MS && places.at(-1) !== glide.ziel; ms += frameMs) places.push(fahrt.weiter(frameMs));
  return places;
}

const stepsOf = (places) => places.slice(1).map((place, number) => Math.abs(place - places[number]));

describe("Startseite: Wie die Seite von Halt zu Halt gleitet", () => {
  const RIDES = {
    "weiter": [nextScene, FRAME_MS],
    "zurück": [previousScene, FRAME_MS],
    "auf einem Bildschirm mit 120 Bildern je Sekunde": [nextScene, FAST_FRAME_MS],
  };
  for (const [name, [glide, frameMs]] of Object.entries(RIDES)) {
    test(`Von einem Halt zum nächsten fährt die Seite weich an, wird einmal schneller, dann nur noch langsamer, und steht genau am Halt (${name})`, () => {
      const places = ride(glide, frameMs);
      const steps = stepsOf(places);
      const fastest = steps.indexOf(Math.max(...steps));
      const isSteady = steps.every((step, number) => number === 0 || (number <= fastest ? step >= steps[number - 1] : step <= steps[number - 1]));
      assert.equal(places.at(-1), glide.ziel);
      assert.ok(fastest > 1, `Schon Bild ${fastest + 1} ist das schnellste, die Fahrt beginnt mit einem Ruck: ${steps.slice(0, STALL_AFTER_FRAMES).map(Math.round)} px`);
      assert.ok(isSteady, `Das Tempo schwankt: ${steps.map(Math.round)} px je Bild`);
    });
  }

  test("Lässt der Finger im Schwung los, fährt die Seite im selben Tempo weiter", () => {
    const [firstStep] = stepsOf(ride({ ...nextScene, tempo: FLICK_PX_PER_MS }));
    const fingerStep = FLICK_PX_PER_MS * FRAME_MS;
    assert.ok(Math.abs(firstStep - fingerStep) < fingerStep * TOLERATED_TEMPO_CHANGE, `Der Finger zog ${fingerStep} px je Bild, die Seite macht danach ${Math.round(firstStep)} px`);
  });

  test("Auch nach einem sehr schnellen Wisch fährt die Seite nie über den Halt hinaus", () => {
    const places = ride({ ...nextScene, tempo: HARD_FLICK_PX_PER_MS });
    assert.equal(Math.max(...places), NEXT_STOP_PX);
    assert.equal(places.at(-1), NEXT_STOP_PX);
  });

  test("Stockt der Rechner kurz, fährt die Seite danach dort weiter, statt das Versäumte in einem Satz nachzuholen", () => {
    const usual = Math.max(...stepsOf(ride(nextScene)));
    const fahrt = neueFahrt(nextScene);
    const before = Array.from({ length: STALL_AFTER_FRAMES }, () => fahrt.weiter(FRAME_MS)).at(-1);
    const leap = fahrt.weiter(STALL_MS) - before;
    assert.ok(leap < usual * LARGEST_LEAP_IN_USUAL_STEPS, `Nach dem Stocken springt die Seite ${Math.round(leap)} px, sonst sind es höchstens ${Math.round(usual)} px je Bild`);
  });

  test("Wer weniger Bewegung eingestellt hat, ist sofort am Halt", () => {
    assert.equal(neueFahrt({ ...nextScene, dauer: 0 }).weiter(FRAME_MS), NEXT_STOP_PX);
  });
});

describe("Startseite: Welches Tempo ein Zug mit dem Finger oder Trackpad mitgibt", () => {
  const start = { stelle: START_PX, zeit: 0 };
  const afterOneFrame = { stelle: START_PX + DRAG_STEP_PX, zeit: FRAME_MS };
  const upwards = { stelle: START_PX - DRAG_STEP_PX, zeit: FRAME_MS };
  const inTheSameInstant = { stelle: START_PX + DRAG_STEP_PX, zeit: 1 };
  const DRAGS = [
    { name: "Nach unten gezogen und losgelassen: das Tempo des Zugs", drag: [start, afterOneFrame], waited: 0, tempo: DRAG_PX_PER_MS },
    { name: "Nach oben gezogen und losgelassen: dasselbe Tempo nach oben", drag: [start, upwards], waited: 0, tempo: -DRAG_PX_PER_MS },
    { name: "Der Finger ruhte vor dem Loslassen: keins", drag: [start, afterOneFrame], waited: PAUSE_BEFORE_LETTING_GO_MS, tempo: 0 },
    { name: "Zwei Meldungen im selben Augenblick: keins", drag: [start, inTheSameInstant], waited: 0, tempo: 0 },
    { name: "Nur einmal bewegt: keins", drag: [start], waited: 0, tempo: 0 },
  ];
  for (const { name, drag, waited, tempo } of DRAGS) {
    test(name, () => {
      const zug = neuesZugtempo();
      drag.forEach(({ stelle, zeit }) => zug.merke(stelle, zeit));
      assert.equal(zug.tempo(drag.at(-1).zeit + waited), tempo);
    });
  }
});
