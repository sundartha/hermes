import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, findPlan, formatPlanPrice, talkTimeBars } from "../src/lib/plans.js";

const SUB_EURO_CENTS = 99;
const ROUND_EURO_CENTS = 100;
const STARTER_CENTS = 999;
const PLUS_CENTS = 1999;
const PRO_CENTS = 3699;
const STARTER_MINUTES = 25;
const PLUS_MINUTES = 60;
const PRO_MINUTES = 120;

test("formatPlanPrice: Ganzzahl-Cents -> EUR-Anzeige (Komma-Trenner, Symbol nachgestellt)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur"), "9,99 €");
  assert.equal(formatPlanPrice(PLUS_CENTS, "eur"), "19,99 €");
  assert.equal(formatPlanPrice(SUB_EURO_CENTS, "eur"), "0,99 €");
  assert.equal(formatPlanPrice(ROUND_EURO_CENTS, "eur"), "1,00 €");
  assert.equal(formatPlanPrice(STARTER_CENTS, "usd"), "$9.99");
});

test("formatPlanPrice: lang=en -> englische Notation (Punkt-Trenner, Symbol vorangestellt)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur", "en"), "€9.99");
  assert.equal(formatPlanPrice(PRO_CENTS, "eur", "en"), "€36.99");
  assert.equal(formatPlanPrice(SUB_EURO_CENTS, "eur", "en"), "€0.99");
  assert.equal(formatPlanPrice(ROUND_EURO_CENTS, "eur", "en"), "€1.00");
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur", "de"), "9,99 €");
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur"), "9,99 €");
});

test("formatPlanPrice: unbekannte Waehrung -> ohne Symbol (fail-soft, kein Muell-Glyph)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "xyz"), "9.99");
});

test("Die Website kennt drei Tarife in dieser Reihenfolge: Starter 9,99 € mit 25, Plus 19,99 € mit 60, Pro 36,99 € mit 120 Minuten", () => {
  assert.deepEqual(
    PLAN_CATALOG.map(({ slug, name, amountCents, currency, includedMinutes }) => [slug, name, amountCents, currency, includedMinutes]),
    [
      ["starter", "Starter", STARTER_CENTS, "eur", STARTER_MINUTES],
      ["plus", "Plus", PLUS_CENTS, "eur", PLUS_MINUTES],
      ["business", "Pro", PRO_CENTS, "eur", PRO_MINUTES],
    ],
  );
});

test("Formatter erzeugt Euro-, kein Dollar-Zeichen (Waehrungs-Vereinheitlichung)", () => {
  for (const plan of PLAN_CATALOG) {
    const price = formatPlanPrice(plan.amountCents, plan.currency);
    assert.ok(price.includes("€"), `${plan.slug}: Katalog-Preis ohne €`);
    assert.ok(!price.includes("$"), `${plan.slug}: Katalog-Preis noch mit $`);
  }
});

for (const { slug, bars } of [
  { slug: "starter", bars: 1 },
  { slug: "plus", bars: 2 },
  { slug: "business", bars: 5 },
]) {
  test(`Die Bezahlseite zeigt die Gesprächszeit von ${slug} mit ${bars} von 5 Balken`, () => {
    assert.equal(talkTimeBars(findPlan(slug)), bars);
  });
}
