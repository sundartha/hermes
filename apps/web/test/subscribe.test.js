import { test } from "node:test";
import assert from "node:assert/strict";

import { dueTime, landNamen, mehrverbrauch, ordnungszahl, paysTodaysPrice, quotaLeftPercent, talkTimeSentence } from "../src/lib/subscribe.js";
import { findPlan } from "../src/lib/plans.js";
import { withLang } from "./lang-helper.js";

for (const { remainingMinutes, percent } of [
  { remainingMinutes: 150, percent: 100 },
  { remainingMinutes: -10, percent: 0 },
]) {
  test(`Meldet der Server ${remainingMinutes} von 120 Minuten als übrig, liest der Kunde ${percent} % und keinen unmöglichen Wert`, () => {
    assert.equal(quotaLeftPercent({ remainingMinutes, includedMinutes: 120 }), percent);
  });
}

const TODAY = new Date(2027, 0, 10, 15);

for (const { lang, until, text } of [
  { lang: "de", until: "2027-01-14", text: "14. Januar" },
  { lang: "de", until: "2027-01-11T10:30", text: "11. Januar, 10:30 Uhr" },
  { lang: "de", until: "2028-01-14", text: "14. Januar 2028" },
  { lang: "de", until: "2028-01-14T10:30", text: "14. Januar 2028, 10:30 Uhr" },
  { lang: "de", until: "2026-12-20", text: "20. Dezember 2026" },
  { lang: "de", until: "2026-12-20T10:00", text: "20. Dezember 2026, 10:00 Uhr" },
  { lang: "de", until: null, text: "" },
  { lang: "en", until: "2027-01-14", text: "January 14" },
  { lang: "en", until: "2027-01-11T10:30", text: "January 11, 10:30 AM" },
  { lang: "en", until: "2028-01-14", text: "January 14, 2028" },
  { lang: "en", until: "2028-01-14T10:30", text: "January 14, 2028, 10:30 AM" },
]) {
  test(`${lang}: Am 10. Januar 2027 liest der Kunde die Frist ${until ?? "eines Schritts ohne Frist"} als „${text}“`, ({ mock }) => {
    mock.timers.enable({ apis: ["Date"], now: TODAY });
    withLang(lang, () => assert.equal(dueTime(until).replace(/\s/g, " "), text));
  });
}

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
