import assert from "node:assert/strict";
import { test } from "node:test";

import { makePostgresBudgetReserve } from "../../src/store.js";
import { makePgTestStore } from "../pg-helpers.js";

const FRISTEN_SQL = "SELECT name, setting FROM pg_settings WHERE name IN ('lock_timeout', 'statement_timeout')";
const GESPERRT = /pg_advisory_xact_lock|budget_reservierung/;

function mitschnitt(runner) {
  const staende = [];
  const withClient = (arbeit) =>
    runner.withClient((client) =>
      arbeit({
        query: async (text, parameter) => {
          if (typeof text === "string" && GESPERRT.test(text)) {
            const { rows } = await client.query(FRISTEN_SQL);
            staende.push({ text, fristen: Object.fromEntries(rows.map((zeile) => [zeile.name, zeile.setting])) });
          }
          return client.query(text, parameter);
        },
      }),
    );
  return { staende, runner: { ...runner, withClient } };
}

test("SG-32 Reservierung setzt lock_timeout und statement_timeout auf 5000 ms vor Sperre und Tabellenzugriff", async () => {
  const { runner } = await makePgTestStore();
  const { staende, runner: beobachtet } = mitschnitt(runner);
  const reserve = await makePostgresBudgetReserve(beobachtet);
  const ergebnis = await reserve.reservieren({
    callId: "call_wartegrenze",
    tenantId: "owner",
    cents: 60,
    capCents: 100,
    ablaufS: 60,
    cfg: { budgetMonthEnabled: false },
  });
  assert.equal(ergebnis.reserviert, true);
  assert.ok(staende.some((stand) => stand.text.includes("pg_advisory_xact_lock")));
  assert.ok(staende.some((stand) => /INSERT INTO budget_reservierung/i.test(stand.text)));
  for (const stand of staende) {
    assert.deepEqual(stand.fristen, { lock_timeout: "5000", statement_timeout: "5000" }, stand.text);
  }
});
