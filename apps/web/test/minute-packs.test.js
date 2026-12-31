import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nextPlan, packOffers } from "../src/lib/minute-packs.js";

const PACKS = [
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
];

describe("Was der Kunde je Minutenpaket zum Vergleichen sieht", () => {
  for (const { slug, centsPerMinute, savedPercent } of [
    { slug: "small", centsPerMinute: 60, savedPercent: 0 },
    { slug: "medium", centsPerMinute: 43, savedPercent: 27 },
    { slug: "large", centsPerMinute: 38, savedPercent: 36 },
  ]) {
    test(`Paket ${slug} kostet ${centsPerMinute} Cent je Minute und ist je Minute ${savedPercent} % günstiger als das kleinste`, () => {
      const offer = packOffers(PACKS).find((one) => one.slug === slug);
      assert.deepEqual({ centsPerMinute: offer.centsPerMinute, savedPercent: offer.savedPercent }, { centsPerMinute, savedPercent });
    });
  }

  test("Kostet das größere Paket je Minute mehr, verspricht es keine Ersparnis", () => {
    const [, larger] = packOffers([PACKS[0], { ...PACKS[1], amountCents: 2100 }]);
    assert.equal(larger.savedPercent, 0);
  });
});

describe("Welcher Tarif neben den Paketen empfohlen wird", () => {
  for (const { name, slug, recommended } of [
    { name: "Wer Starter hat, sieht Plus", slug: "starter", recommended: "plus" },
    { name: "Wer Plus hat, sieht Pro", slug: "plus", recommended: "business" },
    { name: "Wer mit Pro den größten Tarif hat, sieht keinen", slug: "business", recommended: null },
    { name: "Bei einem unbekannten Tarif erscheint keiner", slug: "gibt-es-nicht", recommended: null },
  ]) {
    test(name, () => assert.equal(nextPlan(slug)?.slug ?? null, recommended));
  }
});
