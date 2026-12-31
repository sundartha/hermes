import assert from "node:assert/strict";
import test from "node:test";

import { calleeTimezone, callTimeContext } from "../../src/elevenlabs/time-context.ts";
import { DEFAULT_TIMEZONE } from "../../src/begriffe/sprache-zeit.ts";

const NANP_NUMBER = "+15125550143";
const FR_NUMBER = "+33612345678";
const FR_TIMEZONE = "Europe/Paris";
const OWNER_TZ = "Asia/Tokyo";
const KEINE_ZONE = "";
const jetzt = () => new Date("2026-07-01T12:00:00Z");

test("Zone des Angerufenen: fehlende oder unbrauchbare Nummer liefert ebenfalls nichts", () => {
  for (const eingabe of [null, undefined, "", "keine-nummer", "015123456"])
    assert.equal(calleeTimezone(eingabe), KEINE_ZONE, `Eingabe ${JSON.stringify(eingabe)}`);
});

test("Zeitkontext: Auftraggeber-Zone fail-safe, Angerufenen-Zone ohne Rueckfall", () => {
  const kontext = callTimeContext({ tenantTimezone: OWNER_TZ, callee: FR_NUMBER, jetzt });
  assert.equal(kontext.ownerZone, OWNER_TZ);
  assert.equal(kontext.calleeZone, FR_TIMEZONE);

  const ohne = callTimeContext({ tenantTimezone: "Nicht/EineZone", callee: NANP_NUMBER, jetzt });
  assert.equal(ohne.ownerZone, DEFAULT_TIMEZONE);
  assert.equal(ohne.calleeZone, KEINE_ZONE);
});

for (const tenantTimezone of [undefined, null, 123, ""]) {
  test(`Zeitkontext: Zeitzone des Auftraggebers ist ${JSON.stringify(tenantTimezone)} -> Berliner Zeit`, () => {
    const kontext = callTimeContext({ tenantTimezone, callee: FR_NUMBER, jetzt });
    assert.equal(kontext.ownerZone, "Europe/Berlin");
  });
}

test("Zone des Angerufenen: Land mit Zone, Land ohne Zone, ohne Land", () => {
  assert.equal(calleeTimezone("+4915123456789"), "Europe/Berlin");
  assert.equal(calleeTimezone("+447911123456"), "Europe/London");
  assert.equal(calleeTimezone("+819012345678"), KEINE_ZONE);
  assert.equal(calleeTimezone(null), KEINE_ZONE);
});
