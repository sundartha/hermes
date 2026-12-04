import assert from "node:assert/strict";
import { test } from "node:test";

import { darfLabelSetzen } from "../../tools/testschutz.mjs";

const nurTests = [{ pfad: "test/abrechnung/a.test.js" }, { pfad: "test/gemeinsam/b.mjs" }];
const mitCode = [{ pfad: "test/abrechnung/a.test.js" }, { pfad: "src/billing/meter.js" }];

test("Prüfer-App darf das Label bei reinen Testdatei-PRs setzen", () => {
  assert.equal(darfLabelSetzen("sundartha-pruefer[bot]", nurTests), true);
});

test("Prüfer-App darf das Label nicht setzen, wenn der PR Code ändert", () => {
  assert.equal(darfLabelSetzen("sundartha-pruefer[bot]", mitCode), false);
});

test("Antonio darf das Label auch bei Code-PRs setzen", () => {
  assert.equal(darfLabelSetzen("Antonio20045", mitCode), true);
});

test("Fremde Konten dürfen das Label nicht setzen", () => {
  assert.equal(darfLabelSetzen("irgendwer", nurTests), false);
});
