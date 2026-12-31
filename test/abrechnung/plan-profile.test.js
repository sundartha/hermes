import test from "node:test";
import assert from "node:assert/strict";
import { planProfileFor } from "../../src/begriffe/plans.ts";

const PROFIL_OHNE_FREIBRIEF = {
  allowedNumbers: [],
  allowedCountryCodes: [],
  unrestricted: false,
  allowCalendar: false,
  allowConsult: true,
  allowBooking: false,
  maxCallsPerHour: null,
};

for (const { tarif, profil } of [
  { tarif: "starter", profil: PROFIL_OHNE_FREIBRIEF },
  { tarif: "plus", profil: PROFIL_OHNE_FREIBRIEF },
  { tarif: "business", profil: PROFIL_OHNE_FREIBRIEF },
]) {
  test(`Tarif ${tarif}: der Agent darf rückfragen, aber weder Kalender noch Buchung nutzen, und keine Nummer und kein Land ist von den Sperren ausgenommen`, () => {
    assert.deepEqual(planProfileFor(tarif), profil);
  });
}

test("Lookup fail-closed: unbekannter/leerer/fehlender Slug -> null", () => {
  assert.equal(planProfileFor("nope"), null);
  assert.equal(planProfileFor(""), null);
  assert.equal(planProfileFor(undefined), null);
  assert.equal(planProfileFor(null), null);
});
