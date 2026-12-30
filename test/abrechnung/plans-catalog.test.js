import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, OEFFENTLICHER_TARIFKATALOG, CATALOG_SLUGS, EINRICHTUNG_RUFNUMMER } from "../../src/begriffe/plans.ts";
import { PLAN_SLUGS, priceIdForPlan } from "../../src/billing/eingang.ts";
import * as website from "../../apps/web/src/lib/plans.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const EXPECTED_SLUGS = ["starter", "plus", "business"];

test("Katalog hat genau die drei Spec-Tiers in Reihenfolge", () => {
  assert.equal(PLAN_CATALOG.length, 3);
  assert.deepEqual([...CATALOG_SLUGS], EXPECTED_SLUGS);
});

test("jeder Plan: Ganzzahl-Cents > 0, eur, ganzzahlige Mengen > 0", () => {
  for (const plan of PLAN_CATALOG) {
    assert.ok(
      Number.isInteger(plan.amountCents) && plan.amountCents > 0,
      `${plan.slug}: amountCents keine positive Ganzzahl`,
    );
    assert.equal(plan.currency, "eur", `${plan.slug}: currency != eur`);
    assert.ok(
      Number.isInteger(plan.includedMinutes) && plan.includedMinutes > 0,
      `${plan.slug}: includedMinutes keine positive Ganzzahl`,
    );
    assert.ok(
      Number.isInteger(plan.numberCount) && plan.numberCount > 0,
      `${plan.slug}: numberCount keine positive Ganzzahl`,
    );
  }
});

test("subscribe.js teilt referenziell DIESELBE Slug-Quelle (eine Quelle, G5/S2)", () => {
  assert.equal(PLAN_SLUGS, CATALOG_SLUGS);
  assert.deepEqual([...PLAN_SLUGS], EXPECTED_SLUGS);
});

test("jeder Katalog-Slug hat einen aufloesbaren Stripe-Price-Config-Key", () => {
  const config = withConfigNamespaces({ stripeStarterPriceId: "price_s", stripePlusPriceId: "price_p", stripeBusinessPriceId: "price_b" });
  for (const slug of CATALOG_SLUGS) {
    assert.ok(priceIdForPlan(slug, config), `${slug}: kein Stripe-Price-Config-Key`);
  }
});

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
