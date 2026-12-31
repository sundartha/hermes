import assert from "node:assert/strict";
import { test } from "node:test";

import { monthStart } from "../../src/utils/month.ts";

test("MONATSANFANG: monthStart liefert den 1. des UTC-Monats um 00:00:00 UTC", () => {
  const tabelle = [
    ["2026-03-31T23:59:59.999Z", "2026-03-01T00:00:00.000Z"],
    ["2026-04-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z"],
    ["2026-12-15T12:30:00.000Z", "2026-12-01T00:00:00.000Z"],
    ["2027-01-31T23:00:00.000Z", "2027-01-01T00:00:00.000Z"],
  ];
  const erhalten = tabelle.map(([eingabe]) => monthStart(new Date(eingabe)).toISOString());
  assert.deepEqual(erhalten, tabelle.map(([, erwartet]) => erwartet));
});
