import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, OEFFENTLICHER_TARIFKATALOG, EINRICHTUNG_RUFNUMMER } from "../../src/begriffe/plans.ts";
import * as website from "../../apps/web/src/lib/plans.js";

test("Die Website nennt dieselben Tarife wie der Server, und ihr Verhältnis der Gesprächszeit passt zu seinen Minuten", () => {
  assert.deepEqual(website.PLAN_CATALOG, OEFFENTLICHER_TARIFKATALOG);
});

test("Die Startseite nennt je Tarif dieselben Minuten, die der Server im Monat gibt", () => {
  assert.deepEqual(website.INCLUDED_MINUTES, Object.fromEntries(PLAN_CATALOG.map((plan) => [plan.slug, plan.includedMinutes])));
});

test("Die Website nennt dieselbe einmalige Setup-Gebühr, die der Server berechnet", () => {
  assert.equal(website.SETUP_FEE_CENTS, EINRICHTUNG_RUFNUMMER.amountCents);
});

test("Hervorgehoben ist nur der mittlere Tarif Plus", () => {
  assert.deepEqual(PLAN_CATALOG.filter((p) => p.featured).map((p) => p.name), ["Plus"]);
});
