import assert from "node:assert/strict";
import { test } from "node:test";

import { freigabeDurch } from "../../tools/testschutz.mjs";

const APP = "sundartha-pruefer[bot]";
const TEST_DATEI = [{ pfad: "test/anrufe/beispiel.test.js" }];
const CODE_DATEI = [{ pfad: "test/anrufe/beispiel.test.js" }, { pfad: "src/elevenlabs/outbound.ts" }];
const LABEL_VON = (login) => ({ event: "labeled", actor: { login } });

test("App-Label auf einem reinen Test-PR gilt als Freigabe", () => {
  assert.equal(freigabeDurch(LABEL_VON(APP), TEST_DATEI), APP);
});

test("App-Label auf einem PR mit Code gilt nicht", () => {
  assert.equal(freigabeDurch(LABEL_VON(APP), CODE_DATEI), null);
});

test("Label eines Freigebers gilt weiter, auch bei Code", () => {
  assert.equal(freigabeDurch(LABEL_VON("Antonio20045"), CODE_DATEI), "Antonio20045");
});

test("Fremdes Label oder entferntes Label gilt nicht", () => {
  assert.equal(freigabeDurch(LABEL_VON("irgendwer"), TEST_DATEI), null);
  assert.equal(freigabeDurch({ event: "unlabeled", actor: { login: APP } }, TEST_DATEI), null);
  assert.equal(freigabeDurch(undefined, TEST_DATEI), null);
});
