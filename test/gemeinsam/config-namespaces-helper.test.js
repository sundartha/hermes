import { test } from "node:test";
import assert from "node:assert/strict";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

test("withConfigNamespaces lässt das übergebene Objekt unverändert", () => {
  const eingabe = Object.freeze({ budgetMonthEnabled: true });
  const konfiguration = withConfigNamespaces(eingabe);
  assert.notEqual(konfiguration, eingabe);
  assert.deepEqual(Object.getOwnPropertyNames(eingabe), ["budgetMonthEnabled"]);
  assert.equal(konfiguration.billing.budgetMonthEnabled, true);
});

test("zwei Aufrufe mit derselben Konstante liefern getrennte Konfigurationen", () => {
  const gemeinsam = { budgetMonthEnabled: true };
  const erste = withConfigNamespaces(gemeinsam);
  const zweite = withConfigNamespaces(gemeinsam);
  erste.billing.budgetMonthEnabled = false;
  assert.equal(erste.budgetMonthEnabled, false);
  assert.equal(zweite.billing.budgetMonthEnabled, true);
  assert.equal(gemeinsam.budgetMonthEnabled, true);
});

test("ein Spread nach withConfigNamespaces verliert die Namensräume", () => {
  const konfiguration = withConfigNamespaces({ budgetMonthEnabled: true });
  const kopie = { ...konfiguration };
  assert.equal(konfiguration.billing.budgetMonthEnabled, true);
  assert.equal(kopie.budgetMonthEnabled, true);
  assert.equal(kopie.billing, undefined);
});
