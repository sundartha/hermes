import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, findPlan, formatPlanPrice, formatTalkTimeRatio, talkTimeBars } from "../src/lib/plans.js";

const SUB_EURO_CENTS = 99;
const ROUND_EURO_CENTS = 100;
const STARTER_CENTS = 799;
const PLUS_CENTS = 1499;
const PRO_CENTS = 2799;
const STARTER_MINUTES = 20;
const PLUS_MINUTES = 50;
const PRO_MINUTES = 100;

test("formatPlanPrice: Ganzzahl-Cents -> EUR-Anzeige (Komma-Trenner, Symbol nachgestellt)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur"), "7,99 €");
  assert.equal(formatPlanPrice(PLUS_CENTS, "eur"), "14,99 €");
  assert.equal(formatPlanPrice(SUB_EURO_CENTS, "eur"), "0,99 €");
  assert.equal(formatPlanPrice(ROUND_EURO_CENTS, "eur"), "1,00 €");
  assert.equal(formatPlanPrice(STARTER_CENTS, "usd"), "$7.99");
});

test("formatPlanPrice: lang=en -> englische Notation (Punkt-Trenner, Symbol vorangestellt)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur", "en"), "€7.99");
  assert.equal(formatPlanPrice(PRO_CENTS, "eur", "en"), "€27.99");
  assert.equal(formatPlanPrice(SUB_EURO_CENTS, "eur", "en"), "€0.99");
  assert.equal(formatPlanPrice(ROUND_EURO_CENTS, "eur", "en"), "€1.00");
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur", "de"), "7,99 €");
  assert.equal(formatPlanPrice(STARTER_CENTS, "eur"), "7,99 €");
});

test("formatPlanPrice: unbekannte Waehrung -> ohne Symbol (fail-soft, kein Muell-Glyph)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "xyz"), "7.99");
});

test("Die Website kennt drei Tarife in dieser Reihenfolge: Starter 7,99 € mit 20, Plus 14,99 € mit 50, Pro 27,99 € mit 100 Minuten", () => {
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
  { slug: "starter", bars: 2 },
  { slug: "plus", bars: 5 },
  { slug: "business", bars: 10 },
]) {
  test(`Die Bezahlseite zeigt die Gesprächszeit von ${slug} mit ${bars} von 10 Balken`, () => {
    assert.equal(talkTimeBars(findPlan(slug)), bars);
  });
}

for (const { slug, lang, ratio } of [
  { slug: "starter", lang: "de", ratio: "1" },
  { slug: "starter", lang: "en", ratio: "1" },
  { slug: "plus", lang: "de", ratio: "2,5" },
  { slug: "plus", lang: "en", ratio: "2.5" },
  { slug: "business", lang: "de", ratio: "5" },
  { slug: "business", lang: "en", ratio: "5" },
]) {
  test(`${slug} hat im Monat ${ratio}-mal so viel Gesprächszeit wie Starter (${lang})`, () => {
    assert.equal(formatTalkTimeRatio(findPlan(slug), lang), ratio);
  });
}
