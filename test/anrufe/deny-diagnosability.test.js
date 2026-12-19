import { test } from "node:test";
import assert from "node:assert/strict";
import { spendMonthEndDate } from "../../src/begriffe/abrechnung.ts";

test("spendMonthEndDate: letzter Tag des UTC-Kalendermonats, inkl. Dezember- und Schaltjahr-Grenzfall", () => {
  assert.equal(spendMonthEndDate(Date.UTC(2026, 6, 19)), "2026-07-31", "Juli -> 31 Tage");
  assert.equal(spendMonthEndDate(Date.UTC(2026, 11, 5)), "2026-12-31", "Dezember-Ueberlauf normalisiert sich selbst");
  assert.equal(spendMonthEndDate(Date.UTC(2024, 1, 10)), "2024-02-29", "Schaltjahr-Februar");
});
