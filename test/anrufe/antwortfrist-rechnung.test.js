import assert from "node:assert/strict";
import { test } from "node:test";

import { nachschlagenBisMs, restfristMs } from "../../src/begriffe/turn-budget.ts";

test("Hermes schlägt für einen eingehenden Anruf höchstens bis 13,5 Sekunden nach dessen Eintreffen nach, 1,5 Sekunden bevor Telnyx aufgibt", () => {
  assert.equal(nachschlagenBisMs(0), 13_500);
  assert.equal(nachschlagenBisMs(1_000_000), 1_013_500);
});

for (const { fall, endeMs, jetztMs, erwartet } of [
  { fall: "nach 3 Sekunden bleiben 10,5 Sekunden", endeMs: 13_500, jetztMs: 3_000, erwartet: 10_500 },
  { fall: "eine Millisekunde vor dem Ende bleibt eine Millisekunde", endeMs: 13_500, jetztMs: 13_499, erwartet: 1 },
  { fall: "ein Bruchteil einer Millisekunde reicht für keine Abfrage mehr", endeMs: 13_500, jetztMs: 13_499.5, erwartet: null },
  { fall: "genau am Ende beginnt keine Abfrage mehr", endeMs: 13_500, jetztMs: 13_500, erwartet: null },
  { fall: "nach dem Ende beginnt keine Abfrage mehr", endeMs: 13_500, jetztMs: 14_000, erwartet: null },
]) {
  test(`Restzeit für eine Datenbankabfrage: ${fall}`, () => {
    assert.equal(restfristMs({ endeMs, jetztMs }), erwartet);
  });
}
