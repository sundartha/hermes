import { test } from "node:test";
import assert from "node:assert/strict";
import { INCLUDED_MINUTES, PLAN_CATALOG, findPlan, formatPlanPrice, formatTalkTimeRatio, talkTimeBars } from "../src/lib/plans.js";

const SUB_EURO_CENTS = 99;
const ROUND_EURO_CENTS = 100;
const STARTER_CENTS = 799;
const PLUS_CENTS = 1499;
const PRO_CENTS = 2799;
const CREDIT_CENTS = -499;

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

for (const { lang, shown } of [
  { lang: "de", shown: "-4,99 €" },
  { lang: "en", shown: "-€4.99" },
]) {
  test(`Eine Gutschrift über 4,99 € steht mit Minus da (${lang}): „${shown}“`, () => {
    assert.equal(formatPlanPrice(CREDIT_CENTS, "eur", lang), shown);
  });
}

test("formatPlanPrice: unbekannte Waehrung -> ohne Symbol (fail-soft, kein Muell-Glyph)", () => {
  assert.equal(formatPlanPrice(STARTER_CENTS, "xyz"), "7.99");
});

test("Der Katalog der Website nennt je Tarif den Preis und die Gesprächszeit im Verhältnis zu Starter, aber keine Minuten", () => {
  assert.deepEqual(PLAN_CATALOG, [
    { slug: "starter", name: "Starter", amountCents: 799, currency: "eur", cadence: "month", talkTimeRatio: 1, numberCount: 1, featured: false },
    { slug: "plus", name: "Plus", amountCents: 1499, currency: "eur", cadence: "month", talkTimeRatio: 2.5, numberCount: 1, featured: true },
    { slug: "business", name: "Pro", amountCents: 2799, currency: "eur", cadence: "month", talkTimeRatio: 5, numberCount: 1, featured: false },
  ]);
});

for (const { slug, minutes } of [
  { slug: "starter", minutes: 20 },
  { slug: "plus", minutes: 50 },
  { slug: "business", minutes: 100 },
]) {
  test(`Die Startseite nennt für ${slug} ${minutes} Minuten im Monat`, () => {
    assert.equal(INCLUDED_MINUTES[slug], minutes);
  });
}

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
