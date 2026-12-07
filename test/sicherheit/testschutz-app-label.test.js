import assert from "node:assert/strict";
import { test } from "node:test";

import { APP, labelVon, testschutzLauf } from "../helpers/testschutz-lauf.mjs";

const ROT = 1;
const KEIN_LABEL_GIBT_FREI = "Kein Label gibt den Testschutz frei; ohne gültiges Zitat bleibt er rot";

function bleibtRot(lauf) {
  assert.equal(lauf.status, ROT, `${KEIN_LABEL_GIBT_FREI}; Ausgabe:\n${lauf.ausgabe}`);
  assert.ok(!lauf.zeilen.some((zeile) => zeile.includes("freigegeben von")), `${KEIN_LABEL_GIBT_FREI}; Ausgabe:\n${lauf.ausgabe}`);
}

test("App-Label auf einem reinen Test-PR gilt als Freigabe", () => {
  bleibtRot(testschutzLauf({ ereignisse: [labelVon(APP)] }));
});

test("App-Label auf einem PR mit Code gilt nicht", () => {
  bleibtRot(testschutzLauf({ mitCode: true, ereignisse: [labelVon(APP)] }));
});

test("Label eines Freigebers gilt weiter, auch bei Code", () => {
  bleibtRot(testschutzLauf({ mitCode: true, ereignisse: [labelVon("Antonio20045")] }));
});

test("Fremdes Label oder entferntes Label gilt nicht", () => {
  bleibtRot(testschutzLauf({ ereignisse: [labelVon("irgendwer")] }));
  bleibtRot(testschutzLauf({ ereignisse: [labelVon(APP), labelVon(APP, "unlabeled")] }));
  bleibtRot(testschutzLauf());
});
