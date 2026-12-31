import assert from "node:assert/strict";
import { test } from "node:test";

import { findActiveNumber, publicCall, upcomingCalendar } from "../../src/store/eingang.js";

const MANDANT = "tenant_a";
const FREMDER_MANDANT = "tenant_b";

test("publicCall aus der Fassade: interne Felder fallen weg, die Stimmenzahl bleibt sichtbar", () => {
  const faelle = [
    [{ streamToken: "x", id: "c1" }, { id: "c1" }],
    [
      { id: "c2", status: "done", actualCostMicroCents: 5, instanz: "i1" },
      { id: "c2", status: "done" },
    ],
    [
      { id: "c3", elDetectorCounts: { stimmenAnzahl: 2 } },
      { id: "c3", stimmenAnzahl: 2 },
    ],
    [{ id: "c4", elDetectorCounts: { stimmenAnzahl: "2" } }, { id: "c4" }],
  ];
  for (const [anruf, erwartet] of faelle) assert.deepEqual(publicCall(anruf), erwartet);
});

const AKTIVE_NUMMER = { id: "1", tenantId: MANDANT, e164: "+49300001", status: "active", provider: "telnyx" };
const GESCHEITERTE_NUMMER = { id: "0", tenantId: MANDANT, e164: "+49300000", status: "failed", provider: "telnyx" };

for (const [fall, mandant, anbieter, erwartet] of [
  ["ohne Anbieter die aktive Nummer, nicht die gescheiterte", MANDANT, undefined, AKTIVE_NUMMER],
  ["beim Anbieter dieser Nummer dieselbe Nummer", MANDANT, "telnyx", AKTIVE_NUMMER],
  ["bei einem anderen Anbieter keine Nummer", MANDANT, "elevenlabs", undefined],
  ["für einen anderen Mandanten keine Nummer", FREMDER_MANDANT, undefined, undefined],
]) {
  test(`findActiveNumber liefert ${fall}`, () => {
    const zustand = { numbers: [GESCHEITERTE_NUMMER, AKTIVE_NUMMER], tenants: [{ id: MANDANT }], provisioningJobs: [] };
    assert.deepEqual(findActiveNumber(zustand, mandant, anbieter), erwartet);
  });
}

test("upcomingCalendar aus der Fassade: vergangene Termine fallen weg", async () => {
  const termine = [{ end: "2000-01-01T00:00:00.000Z" }, { end: "9999-01-01T00:00:00.000Z" }];
  const speicher = { getCalendar: (mandant) => (mandant === MANDANT ? termine : []) };
  assert.deepEqual(await upcomingCalendar(speicher, MANDANT), [
    { end: "9999-01-01T00:00:00.000Z" },
  ]);
});
