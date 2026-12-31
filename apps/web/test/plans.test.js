import { test } from "node:test";
import assert from "node:assert/strict";
import { findPlan, formatPlanPrice, formatTalkTimeRatio, talkTimeBars } from "../src/lib/plans.js";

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

for (const { lang, ratio } of [
  { lang: "de", ratio: "2" },
  { lang: "en", ratio: "2" },
]) {
  test(`business hat im Monat ${ratio}-mal so viel Gesprächszeit wie plus (${lang})`, () => {
    assert.equal(formatTalkTimeRatio(findPlan("business"), lang, findPlan("plus")), ratio);
  });
}
