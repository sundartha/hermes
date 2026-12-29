import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { neueHaltung, neuesNicken } from "../src/scripts/geschichte/haltung.js";

const FRAME_MS = 16;
const NOD_MS = 1600;
const NOD = Object.freeze({ nick: -2, nickMs: NOD_MS });
const AFTER_NOD_MS = 2000;
const CALM_STEP_DEG = 0.08;
const HUNDREDTHS = 2;
const TENTHS = 10;

const BEFORE_SENTENCE = 0.3;
const SENTENCE_STARTS = 0.4;
const DURING_SENTENCE = 0.5;

const RISE_MS = 1800;
const HALF_OF_RISE_MS = 900;
const TENTH_OF_RISE_MS = 180;
const AWAKE = Object.freeze([SENTENCE_STARTS, 1]);
const PERCENT = 100;
const RISEN_PERCENT = Object.entries({ [TENTH_OF_RISE_MS]: "3 %", [HALF_OF_RISE_MS]: "50 %", [RISE_MS]: "100 %" });

function anglesWhile(nod, durationMs, stand) {
  const frames = [...Array(Math.ceil(durationMs / FRAME_MS)).keys()];
  return frames.map(() => {
    nod.weiter(FRAME_MS, stand);
    return Math.abs(nod.winkel());
  });
}

const largestStep = (angles) => Math.max(...angles.slice(1).map((angle, frame) => Math.abs(angle - angles[frame])));

describe("Geschichte: Wie die Figuren nicken und aufstehen", () => {
  test("Beginnt der Satz einer Figur, nickt sie einmal sanft und steht danach wieder gerade", () => {
    const nod = neuesNicken([SENTENCE_STARTS], NOD);
    nod.weiter(FRAME_MS, BEFORE_SENTENCE);
    const angles = anglesWhile(nod, AFTER_NOD_MS, DURING_SENTENCE);
    assert.equal(Math.round(Math.max(...angles) * TENTHS) / TENTHS, Math.abs(NOD.nick));
    assert.equal(Math.round(angles.at(-1) * TENTHS), 0);
    assert.ok(largestStep(angles) <= CALM_STEP_DEG, `Die Figur dreht sich um bis zu ${largestStep(angles).toFixed(HUNDREDTHS)}° je Bild, ruhig sind höchstens ${CALM_STEP_DEG}°`);
  });

  test("Beginnt das Gespräch beim Zurückgehen von vorn, bleibt die Figur still", () => {
    const nod = neuesNicken([SENTENCE_STARTS], NOD);
    nod.weiter(FRAME_MS, DURING_SENTENCE);
    assert.equal(Math.round(Math.max(...anglesWhile(nod, AFTER_NOD_MS, BEFORE_SENTENCE)) * TENTHS), 0);
  });

  test("Wer weniger Bewegung eingestellt hat, sieht kein Nicken", () => {
    const nod = neuesNicken([SENTENCE_STARTS], NOD);
    nod.weiter(FRAME_MS, BEFORE_SENTENCE, true);
    nod.weiter(FRAME_MS, DURING_SENTENCE, true);
    assert.equal(nod.bewegtSich(), false);
  });

  for (const [passedMs, expected] of RISEN_PERCENT) {
    test(`Springt die Geschichte auf einmal weiter, ist die Figur nach ${passedMs} von ${RISE_MS} ms erst zu ${expected} aufgestanden`, () => {
      const posture = neueHaltung(AWAKE, RISE_MS);
      posture.weiter(Number(passedMs), DURING_SENTENCE);
      assert.equal(`${Math.round(posture.wert() * PERCENT)} %`, expected);
    });
  }

  test("Wer weniger Bewegung eingestellt hat, sieht die Figur sofort aufrecht", () => {
    const posture = neueHaltung(AWAKE, RISE_MS);
    posture.weiter(FRAME_MS, DURING_SENTENCE, true);
    assert.equal(posture.wert(), 1);
  });
});
