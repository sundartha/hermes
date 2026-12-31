import { test } from "node:test";
import assert from "node:assert/strict";

import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN, landNamen, mehrverbrauch, ordnungszahl, paysTodaysPrice, quotaUsedPercent, talkTimeSentence } from "../src/lib/subscribe.js";
import { findPlan } from "../src/lib/plans.js";
import { withLang } from "./lang-helper.js";

test("quotaUsedPercent: verbrauchter Anteil in Prozent, gerundet", () => {
  assert.equal(quotaUsedPercent({ remainingMinutes: 93, includedMinutes: 120 }), 23);
  assert.equal(quotaUsedPercent({ remainingMinutes: 120, includedMinutes: 120 }), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: 0, includedMinutes: 120 }), 100);
});

test("quotaUsedPercent: kein Kontingent -> 0 (der Aufrufer rendert den Balken ohnehin nicht)", () => {
  assert.equal(quotaUsedPercent(null), 0);
  assert.equal(quotaUsedPercent(undefined), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: 0, includedMinutes: 0 }), 0);
});

test("quotaUsedPercent: geklemmt auf [0,100] gegen inkonsistente Server-Werte", () => {
  assert.equal(quotaUsedPercent({ remainingMinutes: 150, includedMinutes: 120 }), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: -10, includedMinutes: 120 }), 100);
});

test("§ 312k: Der Kündigungsknopf trägt auf Deutsch und Englisch genau seinen Wortlaut", () => {
  assert.equal(CANCEL_BUTTON_LABEL, "Verträge hier kündigen");
  assert.equal(CANCEL_BUTTON_LABEL_EN, "Cancel contracts here");
});

for (const { lang, talkedMinutes, usedMinutes, sentence } of [
  { lang: "de", talkedMinutes: 4, usedMinutes: 12, sentence: "4 Minuten gesprochen, 12 Minuten verbraucht" },
  { lang: "de", talkedMinutes: 1, usedMinutes: 3, sentence: "1 Minute gesprochen, 3 Minuten verbraucht" },
  { lang: "de", talkedMinutes: 4, usedMinutes: 4, sentence: "" },
  { lang: "de", talkedMinutes: 0, usedMinutes: 0, sentence: "" },
  { lang: "en", talkedMinutes: 4, usedMinutes: 12, sentence: "4 minutes talked, 12 minutes used" },
  { lang: "en", talkedMinutes: 1, usedMinutes: 3, sentence: "1 minute talked, 3 minutes used" },
  { lang: "en", talkedMinutes: 4, usedMinutes: 4, sentence: "" },
  { lang: "en", talkedMinutes: 0, usedMinutes: 0, sentence: "" },
]) {
  test(`${lang}: Bei ${talkedMinutes} gesprochenen und ${usedMinutes} verbrauchten Minuten ist der Satz zum Mehrverbrauch „${sentence}“`, () => {
    withLang(lang, () => assert.equal(mehrverbrauch({ talkedMinutes, usedMinutes }), sentence));
  });
}

for (const { lang, slug, sentence } of [
  { lang: "de", slug: "starter", sentence: "Gesprächszeit für jeden Monat" },
  { lang: "de", slug: "plus", sentence: "2,5-mal so viel Gesprächszeit wie Starter, jeden Monat" },
  { lang: "de", slug: "business", sentence: "5-mal so viel Gesprächszeit wie Starter, jeden Monat" },
  { lang: "en", slug: "starter", sentence: "Talk time for every month" },
  { lang: "en", slug: "plus", sentence: "2.5 times as much talk time as Starter, every month" },
  { lang: "en", slug: "business", sentence: "5 times as much talk time as Starter, every month" },
]) {
  test(`${lang}: Wer den Tarif ${slug} bestellt, liest über seine Gesprächszeit „${sentence}“`, () => {
    withLang(lang, () => assert.equal(talkTimeSentence(findPlan(slug)), sentence));
  });
}

const TODAYS_PRICES = Object.freeze([
  { slug: "starter", amountCents: 799 },
  { slug: "plus", amountCents: 1499 },
  { slug: "business", amountCents: 2799 },
]);

for (const { customer, planSlug, priceCents, expected } of [
  { customer: "Starter zu 7,99 €", planSlug: "starter", priceCents: 799, expected: true },
  { customer: "Starter zu früher 4,99 €", planSlug: "starter", priceCents: 499, expected: false },
  { customer: "Starter zu früher 9,99 €", planSlug: "starter", priceCents: 999, expected: false },
  { customer: "Plus zu 14,99 €", planSlug: "plus", priceCents: 1499, expected: true },
  { customer: "Plus zu früher 19,99 €", planSlug: "plus", priceCents: 1999, expected: false },
  { customer: "Plus zu 7,99 €, dem heutigen Preis von Starter", planSlug: "plus", priceCents: 799, expected: false },
  { customer: "Starter ohne bekannten Preis", planSlug: "starter", priceCents: null, expected: false },
]) {
  test(`${customer}: Der Kunde zahlt ${expected ? "den heutigen Preis seines Tarifs, der Vergleich mit Starter stimmt für ihn" : "nicht den heutigen Preis seines Tarifs, der Vergleich mit Starter kann für ihn falsch sein"}`, () => {
    assert.equal(paysTodaysPrice({ planSlug, priceCents }, TODAYS_PRICES), expected);
  });
}

for (const { lang, codes, sentence } of [
  { lang: "de", codes: ["US", "CA"], sentence: "USA und Kanada" },
  { lang: "de", codes: ["US", "CA", "GB"], sentence: "USA, Kanada und UK" },
  { lang: "en", codes: ["US", "CA"], sentence: "US and Canada" },
  { lang: "en", codes: ["US", "CA", "GB"], sentence: "US, Canada, and UK" },
]) {
  test(`${lang}: Gibt es eigene Landesnummern für ${codes.join(", ")}, liest der Käufer „${sentence}“`, () => {
    withLang(lang, () => assert.equal(landNamen(codes), sentence));
  });
}

for (const { lang, number, text } of [
  { lang: "de", number: 2, text: "2." },
  { lang: "de", number: 4, text: "4." },
  { lang: "de", number: 13, text: "13." },
  { lang: "en", number: 2, text: "2nd" },
  { lang: "en", number: 3, text: "3rd" },
  { lang: "en", number: 4, text: "4th" },
  { lang: "en", number: 11, text: "11th" },
  { lang: "en", number: 12, text: "12th" },
  { lang: "en", number: 13, text: "13th" },
  { lang: "en", number: 21, text: "21st" },
  { lang: "en", number: 22, text: "22nd" },
]) {
  test(`${lang}: Gilt ab Monat ${number} ein anderer Preis, liest der Käufer die Ordnungszahl „${text}“`, () => {
    withLang(lang, () => assert.equal(ordnungszahl(number), text));
  });
}
