import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const GRACE_MS = 200;
const ZEITGRENZE_MS = 120_000;
const OFFENE_RESERVEN_SQL = "SELECT count(*)::int AS anzahl FROM budget_reservierung";

async function keineReserveOffen(srv) {
  const { rows } = await srv.sql(OFFENE_RESERVEN_SQL);
  return rows[0].anzahl === 0;
}

test("OUT-05 F2: Reserve-Release-Backstop gibt die Reserve OHNE Provider-Callback frei", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: {
      MAX_BUDGET_EUR: "10",
      VOICE_TARIFF_DOMESTIC_CENTS: "300",
      RESERVE_RELEASE_GRACE_MS: String(GRACE_MS),
      ALLOWED_COUNTRY_CODES: "*",
      FAKE_ORIGINATE: "true",
    },
  });
  try {
    const post = (to) =>
      abrufMitFrist(`${srv.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
      });
    assert.equal((await post("+4915112340001")).status, 200);
    assert.equal((await post("+4915112340002")).status, 402);
    await srv.warteBis(t, () => keineReserveOffen(srv));
    assert.equal(
      (await post("+4915112340002")).status,
      200,
      "Backstop-Timer hat die Reserve freigegeben",
    );
  } finally {
    await srv.stop();
  }
});
