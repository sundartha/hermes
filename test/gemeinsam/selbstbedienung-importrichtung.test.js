import assert from "node:assert/strict";
import { test } from "node:test";

import { timezoneForCountry } from "../../src/kundenkonto/geo/resolve.ts";

for (const [land, zone] of [
  ["DE", "Europe/Berlin"],
  ["AT", "Europe/Vienna"],
  ["CH", "Europe/Zurich"],
  ["FR", "Europe/Paris"],
  ["GB", "Europe/London"],
  ["IE", "Europe/Dublin"],
  ["US", "America/New_York"],
  ["CA", "America/Toronto"],
]) {
  test(`Zeitzone: ein Kunde aus ${land} bekommt ${zone}`, () => {
    assert.equal(timezoneForCountry(land), zone);
  });
}

test("Zeitzone: für ein Land ohne eigenen Eintrag wie JP gilt Europe/Berlin", () => {
  assert.equal(timezoneForCountry("JP"), "Europe/Berlin");
});
