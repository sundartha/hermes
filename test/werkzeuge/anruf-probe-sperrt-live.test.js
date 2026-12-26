import assert from "node:assert/strict";
import { test } from "node:test";

import { workflow } from "../helpers/workflow-ausdruck.js";

const { steps: schritte, ...job } = workflow("staging.yml").jobs.staging;
const probe = schritte.filter(({ run }) => run === "node scripts/anruf-probe/probe.mjs");

test("der Job staging führt die Anrufprobe als Schritt aus", () => {
  assert.equal(probe.length, 1);
});

test("der Schritt der Anrufprobe trägt kein continue-on-error", () => {
  assert.equal(probe[0]["continue-on-error"], undefined);
  assert.equal(job["continue-on-error"], undefined);
});
