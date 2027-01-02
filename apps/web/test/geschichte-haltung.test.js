import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { neueHaltung, neuesNicken } from "../src/scripts/geschichte/haltung.js";

const FRAME_MS = 16;
const NOD_MS = 1600;
const NOD = Object.freeze({ nick: -2, nickMs: NOD_MS });

const BEFORE_SENTENCE = 0.3;
const SENTENCE_STARTS = 0.4;
const DURING_SENTENCE = 0.5;

const RISE_MS = 1800;
const AWAKE = Object.freeze([SENTENCE_STARTS, 1]);

describe("Geschichte: Wie die Figuren nicken und aufstehen", () => {
  test("Wer weniger Bewegung eingestellt hat, sieht kein Nicken", () => {
    const nod = neuesNicken([SENTENCE_STARTS], NOD);
    nod.weiter(FRAME_MS, BEFORE_SENTENCE, true);
    nod.weiter(FRAME_MS, DURING_SENTENCE, true);
    assert.equal(nod.bewegtSich(), false);
  });

  test("Wer weniger Bewegung eingestellt hat, sieht die Figur sofort aufrecht", () => {
    const posture = neueHaltung(AWAKE, RISE_MS);
    posture.weiter(FRAME_MS, DURING_SENTENCE, true);
    assert.equal(posture.wert(), 1);
  });
});
