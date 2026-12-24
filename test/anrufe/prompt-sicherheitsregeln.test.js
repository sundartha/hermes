import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCALES } from "../../src/i18n/locales.ts";

const BUCHUNGSGRENZE =
  "- You do NOT book appointments firmly. You take an appointment request down as a message with all details: day, time, and how long it's valid.";

test("Prompt en: die Buchungsgrenze ohne Spielraum steht wörtlich fest", () => {
  const { boundaries } = LOCALES.en.prompt;
  assert.equal(boundaries.noBooking, BUCHUNGSGRENZE);
});
