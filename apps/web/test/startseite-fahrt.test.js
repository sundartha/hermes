import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dauerFuerWeg, neueFahrt, neuesZugtempo } from "../src/scripts/startseite/fahrt.js";

const FRAME_MS = 16;
const FAST_FRAME_MS = 8;
const POWER_SAVING_FRAME_MS = 33;
const STALL_MS = 400;
const SCENE_MS = 2400;
const WINDOW_PX = 900;
const START_PX = 1000;
const NEXT_STOP_PX = START_PX + WINDOW_PX;
const STOP_AFTER_NEXT_PX = NEXT_STOP_PX + WINDOW_PX;
const FLICK_PX_PER_MS = 1.5;
const HARD_FLICK_PX_PER_MS = 12;
const ALREADY_DRAGGED_PX = 250;
const FRAMES_IN_A_TENTH = 6;
const FRAMES_WHILE_STILL_FAST = 30;
const GENTLE_BRAKING_PERCENT = 25;
const FRAMES_BEFORE_STALL = 50;
const TOLERATED_TEMPO_CHANGE = 0.1;
const TOLERATED_CHANGE_WHILE_BRAKING = 0.25;
const HALF_WINDOW_PX = 450;
const RIDE_PX_PER_MS = 0.75;
const LARGEST_LEAP_IN_USUAL_STEPS = 4;
const DRAG_STEP_PX = 32;
const DRAG_PX_PER_MS = DRAG_STEP_PX / FRAME_MS;
const PAUSE_BEFORE_LETTING_GO_MS = 200;
const PERCENT = 100;
const FASTEST_AT_PERCENT = 40;
const TOLERATED_PERCENT = 3;

const nextScene = { von: START_PX, ziel: NEXT_STOP_PX, tempo: 0, dauer: SCENE_MS };
const previousScene = { ...nextScene, von: NEXT_STOP_PX, ziel: START_PX };

function ride(glide, frameMs = FRAME_MS) {
  const fahrt = neueFahrt(glide);
  const places = [glide.von];
  for (let ms = 0; ms < glide.dauer && places.at(-1) !== glide.ziel; ms += frameMs) places.push(fahrt.weiter(frameMs));
  return places;
}

const stepsOf = (places) => places.slice(1).map((place, number) => Math.abs(place - places[number]));

describe("Startseite: Wie die Seite von Halt zu Halt gleitet", () => {
  const RIDES = {
    "weiter": [nextScene, FRAME_MS],
    "zurück": [previousScene, FRAME_MS],
    "bei 120 Bildern je Sekunde": [nextScene, FAST_FRAME_MS],
    "im Stromsparmodus mit 30 Bildern je Sekunde": [nextScene, POWER_SAVING_FRAME_MS],
  };
  for (const [name, [glide, frameMs]] of Object.entries(RIDES)) {
    test(`Von einer Szene zur nächsten wird die Seite ruhig schneller, ist nach 40 % der Zeit am schnellsten, läuft aus und steht nach 2,4 Sekunden genau am Halt (${name})`, () => {
      const places = ride(glide, frameMs);
      const steps = stepsOf(places);
      const fastest = steps.indexOf(Math.max(...steps));
      const fastestAt = (fastest * frameMs * PERCENT) / SCENE_MS;
      const changes = steps.slice(1).filter((step, number) => (number < fastest ? step < steps[number] : step > steps[number]));
      assert.equal(places.at(-1), glide.ziel);
      assert.equal(steps.length, Math.ceil(SCENE_MS / frameMs), "Bilder bis zum Halt");
      assert.ok(Math.abs(fastestAt - FASTEST_AT_PERCENT) <= TOLERATED_PERCENT, `Am schnellsten ist die Seite nach ${Math.round(fastestAt)} % der Zeit`);
      assert.deepEqual(changes, [], "Schritte, bei denen das Tempo schwankt");
    });
  }

  const TAKEOVERS = {
    "Lässt der Finger im Schwung los": { ...nextScene, tempo: FLICK_PX_PER_MS },
    "Lässt der Finger beim Zurückwischen im Schwung los": { ...previousScene, tempo: -FLICK_PX_PER_MS },
    "Drückt jemand mitten in der Fahrt noch einmal": { ...nextScene, ziel: STOP_AFTER_NEXT_PX, tempo: FLICK_PX_PER_MS },
  };
  for (const [name, glide] of Object.entries(TAKEOVERS)) {
    test(`${name}, fährt die Seite ohne Ruck im selben Tempo weiter`, () => {
      const [firstStep] = stepsOf(ride(glide));
      const before = FLICK_PX_PER_MS * FRAME_MS;
      assert.ok(Math.abs(firstStep - before) < before * TOLERATED_TEMPO_CHANGE, `Vorher ${before} px je Bild, danach ${firstStep.toFixed(1)} px`);
    });
  }

  const SWIPES = { "langsamen": 0.4, "üblichen": 1, "schnellen": 1.5 };
  for (const [name, tempo] of Object.entries(SWIPES)) {
    test(`Nach einem ${name} Wisch mit dem Finger läuft die Seite in einem Zug aus, bremst nie plötzlich und steht nach 2,4 Sekunden am Halt`, () => {
      const steps = stepsOf(ride({ ...nextScene, von: START_PX + ALREADY_DRAGGED_PX, tempo }));
      const left = steps.slice(0, FRAMES_WHILE_STILL_FAST).map((step, number) => steps[number + FRAMES_IN_A_TENTH] / step);
      const hardest = Math.round((1 - Math.min(...left)) * PERCENT);
      assert.equal(steps.length, SCENE_MS / FRAME_MS, "Bilder bis zum Halt");
      assert.ok(hardest <= GENTLE_BRAKING_PERCENT, `In einer Zehntelsekunde verliert die Seite bis zu ${hardest} % ihres Tempos, sanft sind höchstens ${GENTLE_BRAKING_PERCENT} %`);
    });
  }

  test("Nach einem flotten Wisch wird die Seite nur noch langsamer, sie stockt nicht und zieht nicht noch einmal an", () => {
    const steps = stepsOf(ride({ ...nextScene, von: START_PX + ALREADY_DRAGGED_PX, tempo: FLICK_PX_PER_MS }));
    assert.deepEqual(steps.slice(1).filter((step, number) => step > steps[number]), [], "Schritte, bei denen die Seite wieder schneller wird");
  });

  test("Kehrt jemand mitten in der Fahrt um, bremst die Seite sanft, dreht einmal um und steht genau am Halt davor", () => {
    const places = ride({ ...previousScene, von: START_PX + HALF_WINDOW_PX, tempo: RIDE_PX_PER_MS });
    const steps = places.slice(1).map((place, number) => place - places[number]);
    const turns = steps.slice(1).filter((step, number) => step * steps[number] < 0);
    const before = RIDE_PX_PER_MS * FRAME_MS;
    assert.ok(Math.abs(steps[0] - before) < before * TOLERATED_CHANGE_WHILE_BRAKING, `Vorher ${before.toFixed(1)} px je Bild, danach ${steps[0].toFixed(1)} px`);
    assert.equal(turns.length, 1, "So oft wechselt die Richtung");
    assert.equal(places.at(-1), START_PX);
  });

  test("Auch nach einem sehr schnellen Wisch fährt die Seite nie über den Halt hinaus", () => {
    const places = ride({ ...nextScene, tempo: HARD_FLICK_PX_PER_MS });
    assert.equal(Math.max(...places), NEXT_STOP_PX);
    assert.equal(places.at(-1), NEXT_STOP_PX);
  });

  test("Stockt der Rechner kurz, fährt die Seite danach dort weiter, statt das Versäumte in einem Satz nachzuholen", () => {
    const usual = Math.max(...stepsOf(ride(nextScene)));
    const fahrt = neueFahrt(nextScene);
    const before = Array.from({ length: FRAMES_BEFORE_STALL }, () => fahrt.weiter(FRAME_MS)).at(-1);
    const leap = fahrt.weiter(STALL_MS) - before;
    assert.ok(leap < usual * LARGEST_LEAP_IN_USUAL_STEPS, `Nach dem Stocken springt die Seite ${Math.round(leap)} px, sonst sind es höchstens ${Math.round(usual)} px je Bild`);
  });

  const DURATIONS = [
    { name: "Eine ganze Fensterhöhe bis zum Halt: 2,4 Sekunden", px: 900, ms: 2400 },
    { name: "Der Finger hat die Seite schon ein Stück gezogen: immer noch 2,4 Sekunden", px: 650, ms: 2400 },
    { name: "Ein Achtel des Fensters zurückrutschen: 1,2 Sekunden", px: 112.5, ms: 1200 },
    { name: "Nur ein Pixel daneben: eine Viertelsekunde", px: 1, ms: 250 },
  ];
  for (const { name, px, ms } of DURATIONS) {
    test(name, () => assert.equal(dauerFuerWeg({ ganz: SCENE_MS, weg: px, hoehe: WINDOW_PX }), ms));
  }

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
