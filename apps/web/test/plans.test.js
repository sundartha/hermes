import { test } from "node:test";
import assert from "node:assert/strict";
import { findPlan, formatPlanPrice, formatTalkTimeRatio, talkTimeBars } from "../src/lib/plans.js";

const STARTER_CENTS = 799;

for (const { cents, currency, lang, shown } of [
  { cents: 799, currency: "eur", lang: "de", shown: "7,99\u00a0€" },
  { cents: 1499, currency: "eur", lang: "de", shown: "14,99\u00a0€" },
  { cents: 2799, currency: "eur", lang: "de", shown: "27,99\u00a0€" },
  { cents: 99, currency: "eur", lang: "de", shown: "0,99\u00a0€" },
  { cents: 100, currency: "eur", lang: "de", shown: "1,00\u00a0€" },
  { cents: -499, currency: "eur", lang: "de", shown: "-4,99\u00a0€" },
  { cents: 799, currency: "eur", lang: undefined, shown: "7,99\u00a0€" },
  { cents: 799, currency: "eur", lang: "en", shown: "€7.99" },
  { cents: 2799, currency: "eur", lang: "en", shown: "€27.99" },
  { cents: 99, currency: "eur", lang: "en", shown: "€0.99" },
  { cents: 100, currency: "eur", lang: "en", shown: "€1.00" },
  { cents: -499, currency: "eur", lang: "en", shown: "-€4.99" },
  { cents: 799, currency: "usd", lang: undefined, shown: "$7.99" },
]) {
  test(`${cents} Cent (${currency}, Sprache ${lang ?? "nicht angegeben"}) stehen als „${shown}“ da, ohne möglichen Umbruch zwischen Betrag und Währungszeichen`, () => {
    assert.equal(formatPlanPrice(cents, currency, lang), shown, "Vor einem nachgestellten „€“ gehört ein geschütztes Leerzeichen (U+00A0)");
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
