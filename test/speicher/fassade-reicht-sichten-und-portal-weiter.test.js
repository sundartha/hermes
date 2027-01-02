import assert from "node:assert/strict";
import { test } from "node:test";

import { upcomingCalendar } from "../../src/kundendaten/eingang.ts";
import { publicCall } from "../../src/store/eingang.js";

const MANDANT = "tenant_a";

test("publicCall aus der Fassade: interne Felder fallen weg, die Stimmenzahl bleibt sichtbar", () => {
  const faelle = [
    [{ streamToken: "x", id: "c1" }, { id: "c1" }],
    [
      { id: "c2", status: "done", instanz: "i1" },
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

test("upcomingCalendar aus den Kundendaten: vergangene Termine fallen weg", async () => {
  const termine = [{ end: "2000-01-01T00:00:00.000Z" }, { end: "9999-01-01T00:00:00.000Z" }];
  const speicher = { getCalendar: (mandant) => (mandant === MANDANT ? termine : []) };
  assert.deepEqual(await upcomingCalendar(speicher, MANDANT), [
    { end: "9999-01-01T00:00:00.000Z" },
  ]);
});
