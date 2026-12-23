import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_GREETING } from "../../src/store.js";
import { ALL_GREETING_TEMPLATES } from "../../src/i18n/greeting-catalog.ts";

test("P1b-5 gesprochene Begruessungs-Vorlagen versprechen keine Terminbuchung mehr", () => {
  const NO_BOOKING_PROMISE = /Termin|appointment|rendez-vous/i;
  for (const greeting of [DEFAULT_GREETING, ...ALL_GREETING_TEMPLATES]) {
    assert.ok(!NO_BOOKING_PROMISE.test(greeting), `Terminversprechen in Vorlage: ${greeting}`);
  }
});
