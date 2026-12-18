import { test } from "node:test";
import assert from "node:assert/strict";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

test("withConfigNamespaces lässt das übergebene Objekt unverändert", () => {
  const eingabe = Object.freeze({ paymentCurrency: "eur" });
  const konfiguration = withConfigNamespaces(eingabe);
  assert.notEqual(konfiguration, eingabe);
  assert.deepEqual(Object.getOwnPropertyNames(eingabe), ["paymentCurrency"]);
  assert.equal(konfiguration.billing.paymentCurrency, "eur");
});

test("zwei Aufrufe mit derselben Konstante liefern getrennte Konfigurationen", () => {
  const gemeinsam = { paymentCurrency: "eur" };
  const erste = withConfigNamespaces(gemeinsam);
  const zweite = withConfigNamespaces(gemeinsam);
  erste.billing.paymentCurrency = "usd";
  assert.equal(erste.paymentCurrency, "usd");
  assert.equal(zweite.billing.paymentCurrency, "eur");
  assert.equal(gemeinsam.paymentCurrency, "eur");
});

test("ein Spread nach withConfigNamespaces verliert die Namensräume", () => {
  const konfiguration = withConfigNamespaces({ paymentCurrency: "eur" });
  const kopie = { ...konfiguration };
  assert.equal(konfiguration.billing.paymentCurrency, "eur");
  assert.equal(kopie.paymentCurrency, "eur");
  assert.equal(kopie.billing, undefined);
});
